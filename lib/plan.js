/**
 * Conversation-scoped planner for the dsh session-delete plugin.
 * Candidates come only from this conversation's own tool arguments (path-like
 * tokens) — the workspace is never scanned, so other tasks are untouched.
 * Delivered files (`present` / deliverables) and workspace files whose content
 * hash matches a resource embedded in a delivered office document are excluded.
 * Everything else inside the workspace, existing, born at/after the session
 * started and not git-tracked is listed with preselect: true.
 */
import { existsSync, lstatSync, readFileSync, rmSync, statSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'

export const NEW_FILE_SLACK_MS = 90_000
export const IMAGE_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml' }

export const DEFAULT_POLICY = {
  protectNames: [
    'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'tsconfig.json', 'pyproject.toml',
    'requirements.txt', 'Cargo.toml', 'go.mod', 'AGENTS.md', 'CLAUDE.md',
  ],
  officeArchives: ['.pptx', '.docx', '.xlsx', '.epub', '.odt', '.ods', '.odp'],
  maxCandidates: 300,
}

function lowerSet(list, fallback) {
  if (!Array.isArray(list)) return new Set((fallback || []).map(x => String(x).toLowerCase()))
  return new Set(list.filter(x => typeof x === 'string' && x !== '').map(x => x.toLowerCase()))
}

export function loadPolicy(configFile) {
  let raw = {}
  try { if (existsSync(configFile)) raw = JSON.parse(readFileSync(configFile, 'utf8')) || {} } catch { raw = {} }
  const num = (v, d) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : d)
  return {
    protectNames: lowerSet(raw.protectNames, DEFAULT_POLICY.protectNames),
    officeArchives: lowerSet(raw.officeArchives, DEFAULT_POLICY.officeArchives),
    maxCandidates: num(raw.maxCandidates, DEFAULT_POLICY.maxCandidates),
  }
}

const TOKEN_RE = /[^\s"'`()\[\]{},;:|<>]+?\.[A-Za-z][A-Za-z0-9]{0,7}/g
export function tokensOf(text) {
  const set = new Set()
  if (typeof text !== 'string' || text === '') return set
  let match
  TOKEN_RE.lastIndex = 0
  while ((match = TOKEN_RE.exec(text)) !== null) {
    const token = match[0].replace(/[),.;:'"`]+$/, '')
    if (token.length > 3 && token.length < 400) set.add(token)
  }
  return set
}

function cmp(p) { return process.platform === 'win32' ? p.toLowerCase() : p }
function realOrResolved(p) { try { return realpathSync(p) } catch { return resolve(p) } }
function insideDirectory(cwd, abs) {
  const base = cmp(cwd); const target = cmp(abs)
  if (target === base) return false
  const prefix = base.endsWith(sep) ? base : base + sep
  return target.startsWith(prefix)
}
/**
 * True when any segment of `abs` below `cwd` is a symbolic link or a Windows
 * junction. Such a path only *looks* like it lives inside the workspace.
 */
function hasLinkedSegment(cwd, abs) {
  let current = abs
  for (let hop = 0; hop < 512; hop++) {
    if (cmp(current) === cmp(cwd)) return false
    let stat
    try { stat = lstatSync(current) } catch { return true }
    if (stat.isSymbolicLink()) return true
    const parent = dirname(current)
    if (parent === current) return true
    current = parent
  }
  return true
}
/**
 * Validate a path against the workspace and return its real location.
 * ok:false reasons — 'outsideWorkspace': not lexically inside cwd, reachable
 * only through a link/junction, or its real path escapes cwd; 'missing': gone
 * or not a regular file. Callers must act on `real`, never on the raw path.
 */
export function resolveInside(cwd, input) {
  const abs = isAbsolute(input) ? resolve(input) : resolve(cwd, input)
  if (!insideDirectory(cwd, abs)) return { ok: false, reason: 'outsideWorkspace', abs }
  if (hasLinkedSegment(cwd, abs)) return { ok: false, reason: 'outsideWorkspace', abs }
  let real
  try { real = realpathSync(abs) } catch { return { ok: false, reason: 'missing', abs } }
  if (!insideDirectory(cwd, real)) return { ok: false, reason: 'outsideWorkspace', abs }
  let stat
  try { stat = lstatSync(real) } catch { return { ok: false, reason: 'missing', abs } }
  if (stat.isSymbolicLink() || !stat.isFile()) return { ok: false, reason: 'missing', abs }
  return { ok: true, abs, real, stat }
}
function sha256File(file) {
  try { return createHash('sha256').update(readFileSync(file)).digest('hex') } catch { return null }
}
function gitTrackedPaths(cwd) {
  let dir = realOrResolved(cwd)
  for (;;) {
    if (existsSync(join(dir, '.git'))) break
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
  try {
    const out = execFileSync('git', ['-C', cwd, 'ls-files', '-z'], { timeout: 8000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    const tracked = new Set()
    for (const rel of String(out).split('\0')) { if (rel !== '') tracked.add(cmp(resolve(cwd, rel))) }
    return tracked
  } catch { return 'unavailable' }
}
function archiveMemberHashes(archive) {
  const out = new Set()
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-embed-'))
  try {
    execFileSync('tar.exe', ['-xf', archive, '-C', tmp], { timeout: 30000, stdio: 'ignore', windowsHide: true })
    let budget = 200 * 1024 * 1024
    const walk = (dir) => {
      for (const entry of readFileSyncDir(dir)) {
        const full = join(dir, entry.name)
        let stat; try { stat = statSync(full) } catch { continue }
        if (stat.isDirectory()) { walk(full); continue }
        if (!stat.isFile()) continue
        if (stat.size <= 0 || stat.size > 80 * 1024 * 1024 || stat.size > budget) continue
        budget -= stat.size
        const digest = sha256File(full)
        if (digest) out.add(digest)
      }
    }
    walk(tmp)
  } catch { /* unreadable archive */ } finally { try { rmSync(tmp, { recursive: true, force: true }) } catch {} }
  return out
}
import { readdirSync } from 'node:fs'
function readFileSyncDir(dir) { return readdirSync(dir, { withFileTypes: true }) }

/**
 * @param {{ cwd: string, createdAt: number, presented: Iterable<string>, argText: string, policy: object }} input
 */
export function computeCandidates(input) {
  const policy = input.policy
  const notes = []
  const cwd = realOrResolved(input.cwd)
  const createdAt = Number(input.createdAt) || 0
  const presented = Array.from(input.presented || [])
  const replies = Array.isArray(input.replies) ? input.replies : []
  const deliveredMap = new Map()
  const addDelivered = (abs, via, where) => {
    const key = cmp(abs)
    const existing = deliveredMap.get(key)
    if (existing) {
      if (via === 'present') existing.via = 'present'
      if (where && !existing.where) existing.where = where
      return
    }
    let size = 0
    try { size = statSync(abs).size } catch {}
    deliveredMap.set(key, { path: abs, rel: relative(cwd, abs), size, via, ...(where ? { where } : {}) })
  }
  for (const p of presented) {
    const safe = resolveInside(cwd, p)
    if (safe.ok) addDelivered(safe.real, 'present')
  }
  const embeddedHashes = new Set()
  for (const raw of presented) {
    const safe = resolveInside(cwd, raw)
    if (!safe.ok) continue
    if (!policy.officeArchives.has(extname(safe.real).toLowerCase())) continue
    for (const h of archiveMemberHashes(safe.real)) embeddedHashes.add(h)
  }
  const gitTracked = gitTrackedPaths(cwd)
  const rejected = { outsideWorkspace: 0, hidden: 0, protectedName: 0, missing: 0, notNew: 0, gitTracked: 0, gitUnknown: 0, duplicate: 0 }
  const seen = new Set()
  const candidates = []
  let stopped = false
  const consider = (rawPath, via) => {
    if (stopped) return
    const cleaned = String(rawPath).replace(/\\/g, '/')
    const abs = isAbsolute(cleaned) ? resolve(cleaned) : resolve(cwd, cleaned)
    const key = cmp(abs)
    if (seen.has(key)) { rejected.duplicate++; return }
    seen.add(key)
    if (!insideDirectory(cwd, abs)) { rejected.outsideWorkspace++; return }
    const rel = relative(cwd, abs)
    if (rel.split(sep).slice(0, -1).some(s => s.startsWith('.'))) { rejected.hidden++; return }
    const fileName = basename(abs)
    if (fileName.startsWith('.')) { rejected.hidden++; return }
    if (policy.protectNames.has(fileName.toLowerCase())) { rejected.protectedName++; return }
    if (deliveredMap.has(key)) return
    // Everything below works on the verified real path: a link or junction between
    // cwd and the file (or a link leaf) must never be read, listed or deleted.
    const safe = resolveInside(cwd, abs)
    if (!safe.ok) { rejected[safe.reason]++; return }
    const real = safe.real
    const realKey = cmp(real)
    if (realKey !== key) {
      if (seen.has(realKey)) { rejected.duplicate++; return }
      seen.add(realKey)
    }
    const realRel = relative(cwd, real)
    const realName = basename(real)
    if (realRel.split(sep).slice(0, -1).some(s => s.startsWith('.')) || realName.startsWith('.')) { rejected.hidden++; return }
    if (policy.protectNames.has(realName.toLowerCase())) { rejected.protectedName++; return }
    if (deliveredMap.has(realKey)) return
    const stat = safe.stat
    const born = Number(stat.birthtimeMs) || 0
    if (!(born > 0) || (createdAt > 0 && born + NEW_FILE_SLACK_MS < createdAt)) { rejected.notNew++; return }
    if (embeddedHashes.size > 0 && stat.size <= 80 * 1024 * 1024) {
      const digest = sha256File(real)
      if (digest && embeddedHashes.has(digest)) { addDelivered(real, 'embedded'); return }
    }
    if (gitTracked === 'unavailable') { rejected.gitUnknown++; return }
    if (gitTracked !== null && gitTracked.has(realKey)) { rejected.gitTracked++; return }
    candidates.push({ path: real, rel: realRel, size: stat.size, mtimeMs: Math.round(stat.mtimeMs), via, preselect: true })
    if (candidates.length >= policy.maxCandidates) { notes.push(`stopped after ${policy.maxCandidates} candidates`); stopped = true }
  }
  for (const token of tokensOf(typeof input.argText === 'string' ? input.argText : '')) consider(token, 'arg')
  const windows = Array.isArray(input.windows) && input.windows.length > 0
    ? input.windows
    : (Number(input.windowEnd) > 0 ? [[createdAt - 60000, Number(input.windowEnd)]] : [])
  const inWindow = (born) => windows.some(w => born >= w[0] && born <= w[1])
  if (windows.length > 0 && candidates.length < policy.maxCandidates) {
    let walked = 0
    const walkTree = (dir, depth) => {
      if (candidates.length >= policy.maxCandidates || walked > 20000) return
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const entry of entries) {
        if (candidates.length >= policy.maxCandidates || walked > 20000) return
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        const full = join(dir, entry.name)
        let stat
        try { stat = lstatSync(full) } catch { continue }
        if (stat.isSymbolicLink()) continue
        if (stat.isDirectory()) { if (depth < 8) walkTree(full, depth + 1); continue }
        if (!stat.isFile()) continue
        walked++
        const born = Number(stat.birthtimeMs) || 0
        if (!inWindow(born)) continue
        consider(full, 'window')
      }
    }
    walkTree(cwd, 0)
  }
  for (const c of candidates.slice()) {
    const base = basename(c.path)
    const reply = replies.find(r => typeof r.text === 'string' && r.text.includes(base))
    if (!reply) continue
    const at = candidates.indexOf(c)
    if (at >= 0) candidates.splice(at, 1)
    addDelivered(c.path, 'mentioned', { index: reply.index, time: reply.time })
  }
  if (deliveredMap.size > 0) notes.push(`kept ${deliveredMap.size} delivered file(s)`)
  for (const [reason, count] of Object.entries(rejected)) if (count > 0) notes.push(`skipped ${count} (${reason})`)
  candidates.sort((a, b) => a.rel.localeCompare(b.rel))
  const delivered = Array.from(deliveredMap.values()).sort((a, b) => a.rel.localeCompare(b.rel))
  return { candidates, delivered, notes }
}
