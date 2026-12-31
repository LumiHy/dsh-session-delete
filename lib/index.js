/**
 * @local/dsh-session-delete — host half.
 *
 * Routes (local Web server, loopback + same-origin fence):
 *   POST /session-delete/plan    { sessionId }            -> what would be cleaned
 *   POST /session-delete/delete  { sessionId, files? }    -> delete selected candidates, then the session
 *   POST /session-delete/preview { sessionId, path }      -> image dataURL for a listed candidate
 *   POST /session-delete/reveal  { sessionId, path }      -> select the file in Explorer
 *   POST /session-delete/lock    { sessionId, locked? }   -> lock/unlock a session (locked => delete refused)
 *   POST /session-delete/locks   {}                       -> list locked session ids
 *
 * Locked sessions live in locked-sessions.json. While a session is locked the
 * delete route answers 409 session-locked and the startup drain skips it, so a
 * locked task cannot be removed by accident (cleanup files included).
 *
 * Session deletion uses `ctx.workspaceRegistry.deleteSession`, the host's own
 * permanent path (stops work, takes the write lock, removes history and every
 * registry reference). Sessions that are live in this process hold their write
 * handle for the whole run (this build exposes no per-Agent release), so those
 * are queued in pending-deletions.json and drained at the next host start.
 *
 * Cleanup is conversation-scoped, never a workspace scan. Candidates come only
 * from this session's own records (fork-inherited prefix ignored):
 *   - file paths written by tool calls (`Write`, `apply_patch` "Add File", ...);
 *   - path tokens found in tool arguments that resolve to existing files;
 *   - files born inside this session's activity bursts (tool actions <=30 min
 *     apart, with 60 s before / 120 s after grace), which catches files a shell
 *     command created without naming them in its arguments.
 * A candidate is dropped unless it: resolves inside the session's working
 * directory, still exists as a regular file, is not a symlink, was born after
 * the session started, is not hidden (dot path), is not listed in protectNames,
 * is not tracked by git (no git => nothing is listed), and is not a delivered
 * file. Delivered files are detected three ways: a present/deliverables event,
 * a content hash matching a resource embedded in a delivered office document,
 * or the file name being mentioned in the assistant's reply. The list is capped
 * at maxCandidates. Extensions are not filtered: scripts, logs, temp files and
 * unreferenced .md/.pdf are all candidates, and each one is ticked by default;
 * delivered files render in their own top block and stay unticked.
 * The UI shows the list and the user confirms the exact files.
 */

import { appendFileSync, existsSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { computeCandidates, loadPolicy as loadScanPolicy, resolveInside } from './plan.js'

export const name = 'session-delete'
export const inject = []

const ROUTE_PLAN = '/session-delete/plan'
const ROUTE_DELETE = '/session-delete/delete'
const ROUTE_PREVIEW = '/session-delete/preview'
const ROUTE_REVEAL = '/session-delete/reveal'
const ROUTE_LOCK = '/session-delete/lock'
const ROUTE_LOCKS = '/session-delete/locks'
const MAX_BODY_BYTES = 65536
const SESSION_ID = /^[A-Za-z0-9._:~-]{1,200}$/
const LOG_FILE = new URL('../delete.log', import.meta.url)
const PENDING_FILE = new URL('../pending-deletions.json', import.meta.url)
const LOCK_FILE = new URL('../locked-sessions.json', import.meta.url)
const NEW_FILE_SLACK_MS = 60_000
const CONFIG_FILE = new URL('../config.json', import.meta.url)
const DEFAULT_POLICY = {
  deleteExtensions: [
    '.py', '.pyw', '.ps1', '.psm1', '.bat', '.cmd', '.sh', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
    '.rb', '.pl', '.lua', '.vbs', '.ahk',
    '.txt', '.log', '.tmp', '.temp', '.bak', '.old', '.orig', '.out', '.err',
    '.csv', '.tsv', '.json', '.jsonl', '.html', '.htm', '.xml', '.yaml', '.yml', '.ini', '.cfg', '.conf',
    '.png', '.jpg', '.jpeg', '.svg', '.gif', '.bmp', '.webp',
  ],
  protectExtensions: ['.pptx', '.ppt', '.docx', '.doc', '.xlsx', '.xls', '.pdf', '.md', '.markdown', '.rtf', '.epub'],
  protectNames: [
    'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'tsconfig.json', 'pyproject.toml',
    'requirements.txt', 'Cargo.toml', 'go.mod', 'AGENTS.md', 'CLAUDE.md',
  ],
  maxCandidates: 200,
}

function lowerSet(list, fallback) {
  if (!Array.isArray(list)) return new Set(fallback)
  return new Set(list.filter(x => typeof x === 'string' && x !== '').map(x => x.toLowerCase()))
}

/** Extension policy from config.json beside the package, merged over the defaults; read fresh each plan. */
function loadPolicy() {
  let raw = {}
  try {
    if (existsSync(CONFIG_FILE)) raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) || {}
  } catch {
    raw = {}
  }
  return {
    deleteExtensions: lowerSet(raw.deleteExtensions, DEFAULT_POLICY.deleteExtensions),
    protectExtensions: lowerSet(raw.protectExtensions, DEFAULT_POLICY.protectExtensions),
    protectNames: lowerSet(raw.protectNames, DEFAULT_POLICY.protectNames),
    maxCandidates: Number.isFinite(raw.maxCandidates) && raw.maxCandidates > 0 ? Math.floor(raw.maxCandidates) : DEFAULT_POLICY.maxCandidates,
  }
}

function log(line) {
  try {
    appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    /* logging must never break the route */
  }
}

function readPending() {
  try {
    if (!existsSync(PENDING_FILE)) return {}
    const parsed = JSON.parse(readFileSync(PENDING_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writePending(map) {
  try {
    writeFileSync(PENDING_FILE, JSON.stringify(map, undefined, 2) + '\n', 'utf8')
  } catch (error) {
    log(`pending write failed: ${String(error)}`)
  }
}

/** Locked sessions: a lock makes every delete path refuse that session. */
function readLocks() {
  try {
    if (!existsSync(LOCK_FILE)) return {}
    const parsed = JSON.parse(readFileSync(LOCK_FILE, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function writeLocks(map) {
  try {
    writeFileSync(LOCK_FILE, JSON.stringify(map, undefined, 2) + '\n', 'utf8')
  } catch (error) {
    log(`lock write failed: ${String(error)}`)
  }
}

function isLocked(sessionId) {
  return Object.prototype.hasOwnProperty.call(readLocks(), sessionId)
}

function realOrResolved(p) {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

function normalizeForCompare(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p
}

function insideDirectory(cwd, abs) {
  const base = normalizeForCompare(cwd)
  const target = normalizeForCompare(abs)
  if (target === base) return false
  const prefix = base.endsWith(sep) ? base : base + sep
  return target.startsWith(prefix)
}

/** Tracked paths (lowercased absolute) of the git repo holding `cwd`, null when there is no repo, 'unavailable' when git failed. */
function gitTrackedPaths(cwd) {
  let dir = realOrResolved(cwd)
  for (;;) {
    const dotGit = resolve(dir, '.git')
    if (existsSync(dotGit)) break
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  try {
    const out = execFileSync('git', ['-C', cwd, 'ls-files', '-z'], {
      timeout: 8000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const tracked = new Set()
    for (const rel of String(out).split('\0')) {
      if (rel === '') continue
      tracked.add(normalizeForCompare(resolve(cwd, rel)))
    }
    return tracked
  } catch (error) {
    log(`git check unavailable for ${cwd}: ${String(error && error.message ? error.message : error)}`)
    return 'unavailable'
  }
}

function parseArgs(raw) {
  if (raw !== null && typeof raw === 'object') return raw
  if (typeof raw !== 'string') return null
  try {
    const parsed = JSON.parse(raw)
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Derive the conservative cleanup plan for one session from its own log.
 * at returns { cwd, createdAt, candidates: [{ path, rel, size, mtimeMs, via }], notes }
 */
async function computePlan(sessionQuery, sessionId) {
  const policy = loadScanPolicy(CONFIG_FILE)
  const notes = []
  const snapshot = await sessionQuery.readSession(sessionId)
  const header = snapshot.session ?? {}
  const cwdRaw = typeof header.cwd === 'string' ? header.cwd : undefined
  const createdAt = Number(header.createdAt) || 0
  const inherited = Math.max(0, Number(snapshot.inheritedEventCount) || 0)
  const events = Array.isArray(snapshot.events) ? snapshot.events.slice(inherited) : []
  if (inherited > 0) notes.push(`ignored ${inherited} fork-inherited events`)
  if (cwdRaw === undefined) {
    notes.push('session has no working directory')
    return { cwd: null, createdAt, candidates: [], notes }
  }
  const presented = new Set()
  const argTexts = []
  const replies = []
  const collectArgs = (value, depth) => {
    if (value === null || value === undefined || depth > 8) return
    if (typeof value === 'string') { argTexts.push(value); return }
    if (Array.isArray(value)) { for (const item of value) collectArgs(item, depth + 1); return }
    if (typeof value === 'object') { for (const item of Object.values(value)) collectArgs(item, depth + 1) }
  }
  const collectAssistant = (value, depth, sink) => {
    if (value === null || value === undefined || depth > 6) return
    if (typeof value === 'string') { sink.push(value); return }
    if (Array.isArray(value)) { for (const item of value) collectAssistant(item, depth + 1, sink); return }
    if (typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) if (/^(text|content|markdown)$/i.test(key)) collectAssistant(item, depth + 1, sink)
    }
  }
  for (const event of events) {
    if (!event || typeof event !== 'object') continue
    const data = event.data
    if (event.type === 'tool/call' && data !== null && typeof data === 'object') {
      const args = parseArgs(data.arguments)
      if (args !== null) {
        if (data.name === 'present' && Array.isArray(args.files)) {
          for (const file of args.files) if (file && typeof file.path === 'string') presented.add(file.path)
        }
        collectArgs(args, 0)
      }
    } else if (event.type === 'deliverables/presented' && data !== null && typeof data === 'object') {
      if (Array.isArray(data.files)) {
        for (const file of data.files) if (file && typeof file.path === 'string') presented.add(file.path)
      }
    } else if (event.type === 'assistant/message') {
      const sink = []
      collectAssistant(data, 0, sink)
      const text = sink.join('\n')
      if (text) replies.push({ index: Number(event.seq) || replies.length + 1, time: typeof event.time === 'number' ? new Date(event.time).toISOString() : null, text })
    }
  }
  let argText = argTexts.join('\n')
  if (argText.length > 16 * 1024 * 1024) argText = argText.slice(0, 16 * 1024 * 1024)
  const IDLE_GAP_MS = 30 * 60 * 1000
  const stamps = []
  if (createdAt > 0) stamps.push(createdAt)
  for (const event of events) {
    const stamp = Number(event && event.time) || 0
    if (stamp > 0) stamps.push(stamp)
  }
  stamps.sort((a, b) => a - b)
  const windows = []
  for (const stamp of stamps) {
    const last = windows[windows.length - 1]
    if (last && stamp - last[1] <= IDLE_GAP_MS) last[1] = stamp
    else windows.push([stamp, stamp])
  }
  for (const w of windows) { w[0] -= 60_000; w[1] += 120_000 }
  const scanned = computeCandidates({ cwd: cwdRaw, createdAt, presented, argText, policy, windows, replies })
  for (const note of scanned.notes) notes.push(note)
  return { cwd: realOrResolved(cwdRaw), createdAt, candidates: scanned.candidates, delivered: scanned.delivered || [], notes }
}

/** Delete the requested subset of the computed plan; never anything outside it. */
async function removeChosenFiles(sessionQuery, sessionId, requested) {
  const plan = await computePlan(sessionQuery, sessionId)
  const allowed = new Map([...plan.candidates, ...(plan.delivered || [])].map(candidate => [normalizeForCompare(candidate.path), candidate]))
  let targets
  if (Array.isArray(requested)) {
    targets = []
    for (const p of requested) {
      if (typeof p !== 'string' || p === '') continue
      const candidate = allowed.get(normalizeForCompare(resolve(p)))
      if (candidate && !targets.includes(candidate)) targets.push(candidate)
    }
  } else {
    targets = [...allowed.values()]
  }
  const removed = []
  const failed = []
  for (const candidate of targets) {
    // Re-validate right before unlink: the path must still resolve to the same
    // regular file inside the workspace with no symbolic link or junction on the
    // way. Anything else is skipped instead of being deleted.
    const safe = plan.cwd ? resolveInside(plan.cwd, candidate.path) : { ok: false, reason: 'no-cwd' }
    if (!safe.ok || normalizeForCompare(resolve(safe.real)) !== normalizeForCompare(resolve(candidate.path))) {
      log(`delete: skipped unsafe path ${String(candidate.path)} (${safe.ok ? 'resolves elsewhere' : safe.reason})`)
      failed.push({ rel: candidate.rel, error: 'skipped: unsafe path' })
      continue
    }
    try {
      unlinkSync(safe.real)
      removed.push(candidate.rel)
    } catch (error) {
      failed.push({ rel: candidate.rel, error: String(error && error.message ? error.message : error) })
    }
  }
  return { plan, removed, failed }
}

/** Drain queued deletions; runs at host start before any Agent is promoted. */
async function drainPending(registry, sessionQuery) {
  const pending = readPending()
  const ids = Object.keys(pending)
  if (ids.length === 0) return
  log(`startup drain: ${ids.length} pending deletion(s)`)
  for (const id of ids) {
    const entry = pending[id] && typeof pending[id] === 'object' ? pending[id] : {}
    if (isLocked(id)) {
      log(`startup drain: ${id} skipped because it is locked; dropped from the queue`)
      delete pending[id]
      writePending(pending)
      continue
    }
    if (Array.isArray(entry.files) && entry.files.length > 0 && sessionQuery !== undefined) {
      try {
        const cleaned = await removeChosenFiles(sessionQuery, id, entry.files)
        log(`startup drain: ${id} files removed=${cleaned.removed.length} failed=${cleaned.failed.length}`)
      } catch (error) {
        log(`startup drain: ${id} file cleanup failed: ${String(error && error.message ? error.message : error)}`)
      }
    }
    try {
      const deleted = await registry.deleteSession(id)
      log(`startup drain: deleted ${id} (${Array.isArray(deleted) ? deleted.join(',') : id})`)
      delete pending[id]
      writePending(pending)
    } catch (error) {
      const failureName = error && typeof error === 'object' ? error.name : ''
      log(`startup drain: ${id} failed name=${failureName} message=${String(error && error.message ? error.message : error)}`)
      if (failureName === 'WorkspaceUnknownSessionError') {
        delete pending[id]
        writePending(pending)
      }
    }
  }
}

function isLoopbackHostname(hostname) {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

/** Loopback Host header + same-origin fences. Returns '' when trusted. */
function fenceReason(req) {
  const host = req.headers && req.headers.host
  if (typeof host !== 'string' || host === '') return 'no-host'
  let hostUrl
  try {
    hostUrl = new URL('http://' + host)
  } catch {
    return 'bad-host'
  }
  if (!isLoopbackHostname(hostUrl.hostname)) return 'non-loopback-host'
  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'site:' + String(site)
  const origin = req.headers.origin
  if (origin !== undefined) {
    try {
      if (new URL(origin).host !== hostUrl.host) return 'origin-mismatch'
    } catch {
      return 'bad-origin'
    }
  }
  return ''
}

async function readJson(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) throw new Error('body-too-large')
    chunks.push(chunk)
  }
  if (total === 0) throw new Error('empty-body')
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad-shape')
  return parsed
}

function describeFailure(error) {
  const failureName = error && typeof error === 'object' ? error.name : ''
  switch (failureName) {
    case 'WorkspaceUnknownSessionError':
      return [404, 'unknown-session']
    case 'WorkspaceSessionDeleteOriginError':
      return [409, 'subagent-with-creator']
    case 'WorkspaceSessionDeleteUnsupportedError':
      return [501, 'deletion-unsupported']
    case 'WorkspaceSessionReleaseTimeoutError':
      return [504, 'release-timeout']
    case 'SessionAlreadyOwnedError':
      return [423, 'session-in-use']
    case 'WorkspaceSessionDeleteFailedError':
      return [500, 'delete-failed']
    default:
      return [500, 'internal-error']
  }
}

export function apply(ctx) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['webServer', 'workspaceRegistry', 'sessionQuery'], (scope) => {
    const registry = scope.workspaceRegistry
    const sessionQuery = scope.sessionQuery

    drainPending(registry, sessionQuery).catch((error) => {
      log(`startup drain crashed: ${String(error && error.message ? error.message : error)}`)
    })

    const registerRoute = (routePath, handler) => scope.webServer.register({
      kind: 'exact',
      path: routePath,
      // Callable from the bundled UI without a Peer session; safety comes from
      // the loopback + same-origin fences plus the closed candidate plan.
      auth: 'anonymous',
      handler,
    })

    const makeHandler = (routeName, body) => async (req, res) => {
      const reply = (status, payload) => {
        log(`${routeName} REPLY ${status} ${JSON.stringify(payload).slice(0, 600)}`)
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      }
      log(`${routeName} HIT ${req.method} ${req.url} host=${req.headers.host} origin=${req.headers.origin} site=${req.headers['sec-fetch-site']}`)
      if (req.method !== 'POST') {
        reply(405, { ok: false, error: 'method-not-allowed' })
        return
      }
      const fence = fenceReason(req)
      if (fence !== '') {
        reply(403, { ok: false, error: 'forbidden', message: 'fence:' + fence })
        return
      }
      let payload
      try {
        payload = await readJson(req)
      } catch (error) {
        reply(400, { ok: false, error: 'bad-request', message: String(error && error.message ? error.message : error) })
        return
      }
      const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId.trim() : ''
      if (!SESSION_ID.test(sessionId)) {
        reply(400, { ok: false, error: 'bad-session-id' })
        return
      }
      try {
        await body(payload, sessionId, reply)
      } catch (error) {
        log(`${routeName} crashed: ${String(error && error.message ? error.message : error)}`)
        reply(500, { ok: false, error: 'internal-error', message: String(error && error.message ? error.message : error) })
      }
    }

    const liveOf = (sessionId) => {
      try {
        const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
        return agents && typeof agents.get === 'function' ? agents.get(sessionId) !== undefined : false
      } catch {
        return false
      }
    }

    const registerPlan = () => registerRoute(ROUTE_PLAN, makeHandler('plan', async (payload, sessionId, reply) => {
      let plan
      try {
        plan = await computePlan(sessionQuery, sessionId)
      } catch (error) {
        const [status, code] = describeFailure(error)
        if (status === 500) {
          reply(404, { ok: false, error: 'unknown-session', message: String(error && error.message ? error.message : error) })
          return
        }
        reply(status, { ok: false, error: code, message: String(error && error.message ? error.message : error) })
        return
      }
      reply(200, { ok: true, sessionId, live: liveOf(sessionId), locked: isLocked(sessionId), ...plan })
    }))

    const registerDelete = () => registerRoute(ROUTE_DELETE, makeHandler('delete', async (payload, sessionId, reply) => {
      if (isLocked(sessionId)) {
        log(`DELETE refused because the session is locked session=${sessionId}`)
        reply(409, { ok: false, error: 'session-locked', locked: true, message: 'this session is locked; unlock it before deleting' })
        return
      }
      const displayTitle = typeof payload.title === 'string' ? payload.title.slice(0, 200) : ''
      const requested = Array.isArray(payload.files) ? payload.files.filter(p => typeof p === 'string') : []
      let removed = []
      let failedFiles = []
      if (requested.length > 0) {
        try {
          const cleaned = await removeChosenFiles(sessionQuery, sessionId, requested)
          removed = cleaned.removed
          failedFiles = cleaned.failed
          log(`delete files session=${sessionId} removed=${removed.length} failed=${failedFiles.length}`)
        } catch (error) {
          log(`delete files session=${sessionId} plan failed: ${String(error && error.message ? error.message : error)}`)
        }
      }
      try {
        const deleted = await registry.deleteSession(sessionId)
        const ids = Array.isArray(deleted) ? deleted : [sessionId]
        log(`DELETE ok ids=${ids.join(',')} files=${removed.length}`)
        for (const id of ids) {
          try {
            ctx.emit('api-session/removed', id)
          } catch (error) {
            log(`announce failed for ${id}: ${String(error && error.message ? error.message : error)}`)
          }
        }
        reply(200, { ok: true, deleted: ids, filesRemoved: removed, filesFailed: failedFiles })
      } catch (error) {
        const failureName = error && typeof error === 'object' ? error.name : ''
        if (failureName === 'SessionAlreadyOwnedError') {
          const pending = readPending()
          pending[sessionId] = {
            title: displayTitle,
            queuedAt: new Date().toISOString(),
            files: removed.length > 0 ? requested : [],
          }
          writePending(pending)
          log(`DELETE queued for next start session=${sessionId} filesRemoved=${removed.length}`)
          reply(202, {
            ok: true,
            scheduled: true,
            deleted: [],
            filesRemoved: removed,
            filesFailed: failedFiles,
            message: 'session is live in this process; queued for deletion at the next launch',
          })
          return
        }
        const [status, code] = describeFailure(error)
        log(`DELETE refused code=${code} name=${failureName} message=${String(error && error.message ? error.message : error)}`)
        reply(status, {
          ok: false,
          error: code,
          message: String(error && error.message ? error.message : error),
          filesRemoved: removed,
          filesFailed: failedFiles,
        })
      }
    }))

    const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }
    const registerPreview = () => registerRoute(ROUTE_PREVIEW, makeHandler('preview', async (payload, sessionId, reply) => {
      if (typeof payload.path !== 'string' || payload.path === '') { reply(400, { ok: false, error: 'bad-path' }); return }
      const wanted = resolve(payload.path)
      const plan = await computePlan(sessionQuery, sessionId)
      const hit = plan.candidates.find(candidate => normalizeForCompare(candidate.path) === normalizeForCompare(wanted)) || (plan.delivered || []).find(candidate => normalizeForCompare(candidate.path) === normalizeForCompare(wanted))
      if (!hit) { reply(404, { ok: false, error: 'not-in-plan' }); return }
      const mime = IMAGE_MIME[extname(hit.path).toLowerCase()]
      if (!mime) { reply(415, { ok: false, error: 'not-image' }); return }
      const stat = lstatSync(hit.path)
      if (stat.size > 8 * 1024 * 1024) { reply(413, { ok: false, error: 'too-large' }); return }
      reply(200, { ok: true, mime, size: stat.size, dataUrl: 'data:' + mime + ';base64,' + readFileSync(hit.path).toString('base64') })
    }))
    const revealFile = (abs) => {
      if (process.platform === 'win32') {
        spawn('explorer.exe', ['/select,', abs], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
      } else {
        const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open'
        const args = process.platform === 'darwin' ? ['-R', abs] : [resolve(abs, '..')]
        spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref()
      }
    }
    const registerReveal = () => registerRoute(ROUTE_REVEAL, makeHandler('reveal', async (payload, sessionId, reply) => {
      if (typeof payload.path !== 'string' || payload.path === '') { reply(400, { ok: false, error: 'bad-path' }); return }
      const wanted = resolve(payload.path)
      const plan = await computePlan(sessionQuery, sessionId)
      const hit = plan.candidates.find(candidate => normalizeForCompare(candidate.path) === normalizeForCompare(wanted)) || (plan.delivered || []).find(candidate => normalizeForCompare(candidate.path) === normalizeForCompare(wanted))
      if (!hit) { reply(404, { ok: false, error: 'not-in-plan' }); return }
      if (!existsSync(hit.path)) { reply(404, { ok: false, error: 'missing' }); return }
      revealFile(hit.path)
      reply(200, { ok: true })
    }))
    const registerLock = () => registerRoute(ROUTE_LOCK, makeHandler('lock', async (payload, sessionId, reply) => {
      const locks = readLocks()
      const has = Object.prototype.hasOwnProperty.call(locks, sessionId)
      const wanted = typeof payload.locked === 'boolean' ? payload.locked : !has
      if (wanted) {
        locks[sessionId] = {
          lockedAt: new Date().toISOString(),
          title: typeof payload.title === 'string' ? payload.title.slice(0, 200) : (has && locks[sessionId] && locks[sessionId].title) || '',
        }
      } else {
        delete locks[sessionId]
      }
      writeLocks(locks)
      log(`LOCK session=${sessionId} locked=${wanted} total=${Object.keys(locks).length}`)
      reply(200, { ok: true, sessionId, locked: wanted, ids: Object.keys(locks) })
    }))

    const registerLocks = () => registerRoute(ROUTE_LOCKS, async (req, res) => {
      const reply = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      if (req.method !== 'POST') { reply(405, { ok: false, error: 'method-not-allowed' }); return }
      const fence = fenceReason(req)
      if (fence !== '') { reply(403, { ok: false, error: 'forbidden', message: 'fence:' + fence }); return }
      try {
        await readJson(req)
      } catch {
        reply(400, { ok: false, error: 'bad-request' }); return
      }
      const locks = readLocks()
      log(`LOCKS list total=${Object.keys(locks).length}`)
      reply(200, { ok: true, ids: Object.keys(locks), locks })
    })

    if (typeof scope.effect === 'function') {
      scope.effect(registerPlan, 'session-delete: plan route')
      scope.effect(registerDelete, 'session-delete: delete route')
      scope.effect(registerPreview, 'session-delete: preview route')
      scope.effect(registerReveal, 'session-delete: reveal route')
      scope.effect(registerLock, 'session-delete: lock route')
      scope.effect(registerLocks, 'session-delete: locks route')
    } else {
      registerPlan()
      registerDelete()
      registerPreview()
      registerReveal()
      registerLock()
      registerLocks()
    }
  })
}

export default { name, inject, apply }