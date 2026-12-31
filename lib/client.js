// session-delete — UI half (loaded by the DeepSeek Harness UI, desktop window).
//
// Adds a "删除会话 / Delete session" entry to the sidebar session context menu.
// Choosing it asks the host for the cleanup plan (scripts this session created
// inside its workspace), shows an in-page dialog listing those files, and after
// confirmation posts the chosen files plus the session to /session-delete/delete.
//
// Hand-written in the lazy-CJS module protocol (window.__ModuleLoader__.load
// with a factory returning cordis-plugin exports), no build step, no imports
// from @deepseek-ai client packages.

window.__ModuleLoader__.load({
  id: '@local/dsh-session-delete',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    var ROUTE_PLAN = '/session-delete/plan'
    var ROUTE_DELETE = '/session-delete/delete'
    var ROUTE_PREVIEW = '/session-delete/preview'
    var ROUTE_REVEAL = '/session-delete/reveal'
    var ROUTE_LOCK = '/session-delete/lock'
    var ROUTE_LOCKS = '/session-delete/locks'

    // sessionId -> true for every locked session (locks block deletion).
    var lockCache = {}

    function syncLocks(data) {
      if (!data || data.ok !== true || !Array.isArray(data.ids)) return
      var next = {}
      data.ids.forEach(function (id) { next[String(id)] = true })
      lockCache = next
      schedulePaint()
    }

    function refreshLocks() {
      return postJson(ROUTE_LOCKS, {}).then(function (result) { syncLocks(result.data) }).catch(function () {})
    }

    // ---------------------------------------------------------------------------
    // Sidebar paint: red padlock next to the name of every locked session, and a
    // blue label on the "解锁会话（已锁定）" menu row (contextMenus items have no
    // colour field, so this is done from the DOM).
    // ---------------------------------------------------------------------------
    var UNLOCK_COLOR = '#2563eb'
    var BADGE_COLOR = '#dc2626'
    var BADGE_CLASS = 'sd-lock-badge'
    var UNLOCK_LABELS = ['解锁会话（已锁定）', 'Unlock session (locked)']
    var PADLOCK_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2.5"></rect><path d="M8 11V8a4 4 0 0 1 8 0v3"></path></svg>'
    var paintTimer = null
    var paintObserver = null
    var paintHeartbeat = null
    var painting = false
    var lastPaint = 0

    function badgeLabel() {
      return wantsChinese() ? '已锁定（禁止删除）' : 'Locked (deletion blocked)'
    }

    function makeBadge() {
      var badge = document.createElement('span')
      badge.className = BADGE_CLASS
      badge.setAttribute('role', 'img')
      badge.setAttribute('aria-label', badgeLabel())
      badge.title = badgeLabel()
      badge.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:14px;height:14px;margin:0 3px 0 4px;color:' + BADGE_COLOR + ';pointer-events:none;'
      badge.innerHTML = PADLOCK_SVG
      return badge
    }

    /** The row title element: `<hash>_title` (its class prefix changes between builds). */
    function findRowTitle(row) {
      var spans = row.querySelectorAll('span')
      for (var i = 0; i < spans.length; i++) {
        var cls = spans[i].getAttribute('class') || ''
        if (/(^|\s)[A-Za-z0-9_-]+_title(\s|$)/.test(cls)) return spans[i]
      }
      return null
    }

    function paintLockBadges() {
      if (typeof document === 'undefined' || !document.body) return
      var rows = document.querySelectorAll('[data-row-key^="session:"]')
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i]
        var key = row.getAttribute('data-row-key') || ''
        var id = key.slice('session:'.length)
        var locked = id !== '' && lockCache[id] === true
        var existing = row.querySelector('.' + BADGE_CLASS)
        if (!locked) {
          if (existing && existing.parentNode) existing.parentNode.removeChild(existing)
          continue
        }
        if (existing) {
          if (existing.title !== badgeLabel()) {
            existing.title = badgeLabel()
            existing.setAttribute('aria-label', badgeLabel())
          }
          continue
        }
        var badge = makeBadge()
        var title = findRowTitle(row)
        if (title && title.parentNode) title.parentNode.insertBefore(badge, title)
        else row.insertBefore(badge, row.firstChild)
      }
    }

    function paintUnlockLabel() {
      if (typeof document === 'undefined') return
      var items = document.querySelectorAll('[role="menuitem"]')
      for (var i = 0; i < items.length; i++) {
        var item = items[i]
        var text = (item.textContent || '').trim()
        if (text === '' || UNLOCK_LABELS.indexOf(text) < 0) continue
        var label = item
        var spans = item.querySelectorAll('span')
        for (var k = 0; k < spans.length; k++) {
          if (spans[k].children.length === 0 && (spans[k].textContent || '').trim() === text) { label = spans[k]; break }
        }
        if (label.getAttribute('data-sd-blue') !== '1') {
          label.style.setProperty('color', UNLOCK_COLOR, 'important')
          label.setAttribute('data-sd-blue', '1')
        }
        if (item.getAttribute('data-sd-blue') !== '1') {
          item.style.setProperty('color', UNLOCK_COLOR, 'important')
          item.setAttribute('data-sd-blue', '1')
        }
      }
    }

    function paintAll() {
      painting = true
      try { paintUnlockLabel() } catch (error) {}
      try { paintLockBadges() } catch (error) {}
      painting = false
    }

    function schedulePaint() {
      if (paintTimer || typeof setTimeout !== 'function') return
      var wait = Math.max(20, 400 - (Date.now() - lastPaint))
      paintTimer = setTimeout(function () {
        paintTimer = null
        lastPaint = Date.now()
        paintAll()
      }, wait)
    }

    function startPainters() {
      if (typeof document === 'undefined' || typeof MutationObserver !== 'function') return
      if (paintObserver) return
      try {
        paintObserver = new MutationObserver(function () { if (!painting) schedulePaint() })
        paintObserver.observe(document.body || document.documentElement, { childList: true, subtree: true })
      } catch (error) { paintObserver = null }
      schedulePaint()
      if (!paintHeartbeat) paintHeartbeat = setInterval(function () { refreshLocks() }, 5000)
    }

    function wantsChinese() {
      try {
        var lang = document.documentElement && document.documentElement.lang
        if (!lang) lang = navigator.language || ''
        return String(lang).toLowerCase().indexOf('zh') === 0
      } catch (error) {
        return false
      }
    }

    function menuLabel() {
      return wantsChinese() ? '删除会话' : 'Delete session'
    }

    function humanSize(bytes) {
      var n = Number(bytes) || 0
      if (n < 1024) return n + ' B'
      if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB'
      return (n / 1024 / 1024).toFixed(1) + ' MB'
    }

    function failureMessage(payload, status) {
      var code = payload && payload.error
      var localized = {
        'unknown-session': ['会话不存在或已被删除', 'session not found'],
        'subagent-with-creator': ['该会话是仍在使用的子代理会话，不能单独删除', 'this subagent still has a live creator'],
        'session-in-use': ['该会话正被本次运行占用，请先关闭窗口或重启后再删', 'this session is in use by the running app'],
        'session-owned-elsewhere': ['该会话正被另一个进程占用，请先关闭它', 'another process still owns this session'],
        'release-timeout': ['会话仍未结束，稍后再试', 'the session did not stop in time, try again'],
        'deletion-unsupported': ['当前存储后端不支持删除会话', 'this storage backend cannot delete sessions'],
        'session-locked': ['该会话已锁定（禁止删除），请先解锁', 'this session is locked (deletion blocked), unlock it first'],
        'delete-failed': ['删除失败，详情看 ~/.dsh/logs', 'deletion failed, see ~/.dsh/logs'],
      }
      var hit = code && Object.prototype.hasOwnProperty.call(localized, code) ? localized[code] : null
      if (hit) return wantsChinese() ? hit[0] : hit[1]
      return (payload && (payload.message || payload.error)) || ('HTTP ' + status)
    }

    // ---- tiny DOM helpers (inline styles, no stylesheet needed) -------------

    var S = {
      overlay: 'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.32);display:flex;align-items:center;justify-content:center;padding:24px;',
      panel: 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(580px,92vw);max-height:84vh;display:flex;flex-direction:column;background:#fff;color:#1f2329;border-radius:12px;box-shadow:0 18px 48px rgba(0,0,0,.28);font-size:13px;line-height:1.6;overflow:hidden;z-index:2147483640;',
      card: 'width:min(560px,92vw);max-height:82vh;display:flex;flex-direction:column;background:#fff;color:#1f2329;border-radius:12px;box-shadow:0 18px 48px rgba(0,0,0,.28);font-size:13px;line-height:1.6;overflow:hidden;',
      head: 'padding:16px 18px 8px 18px;font-size:15px;font-weight:600;',
      sub: 'padding:0 18px 10px 18px;color:#5c6470;word-break:break-all;',
      body: 'padding:0 18px;overflow:auto;',
      note: 'margin:8px 0;padding:8px 10px;border-radius:8px;background:#fff7e6;color:#8a5a00;',
      list: 'margin:8px 0 4px 0;padding:0;list-style:none;max-height:38vh;overflow:auto;border:1px solid #e6e8eb;border-radius:8px;',
      row: 'display:flex;gap:8px;align-items:flex-start;padding:6px 10px;border-bottom:1px solid #f0f1f3;',
      path: 'flex:1;word-break:break-all;font-family:Consolas,Menlo,monospace;font-size:12px;',
      size: 'color:#8a9099;font-size:12px;white-space:nowrap;',
      foot: 'display:flex;gap:8px;justify-content:flex-end;padding:12px 18px 16px 18px;',
      btn: 'padding:7px 14px;border-radius:8px;border:1px solid #d5d8dd;background:#fff;color:#1f2329;cursor:pointer;font-size:13px;',
      btnDanger: 'border-color:#d9483b;background:#d9483b;color:#fff;',
      btnPrimary: 'border-color:#2f6fed;background:#2f6fed;color:#fff;',
      toast: 'position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:2147483647;max-width:min(520px,80vw);padding:10px 16px;border-radius:10px;font-size:13px;line-height:1.5;box-shadow:0 8px 28px rgba(0,0,0,.18);background:#1f2329;color:#fff;pointer-events:none;transition:opacity .25s ease;opacity:1;',
    }

    function make(tag, style, text) {
      var node = document.createElement(tag)
      if (style) node.style.cssText = style
      if (text !== undefined) node.textContent = text
      return node
    }

    function toast(text) {
      try {
        var node = make('div', S.toast, text)
        node.setAttribute('role', 'status')
        document.body.appendChild(node)
        setTimeout(function () { node.style.opacity = '0' }, 4200)
        setTimeout(function () { try { node.remove() } catch (error) {} }, 4700)
      } catch (error) {}
    }

    function button(label, style, onClick) {
      var b = make('button', S.btn + (style || ''))
      b.type = 'button'
      b.textContent = label
      b.addEventListener('click', onClick)
      return b
    }

    /**
     * Show the cleanup dialog for one session.
     * at returns Promise<{ choice: 'cancel' } | { choice: 'session' } | { choice: 'files', files: string[] }>
     */
    function askCleanup(plan, displayTitle) {
      return new Promise(function (resolveChoice) {
        var zh = wantsChinese()
        var candidates = Array.isArray(plan.candidates) ? plan.candidates : []
        var delivered = Array.isArray(plan.delivered) ? plan.delivered : []
        var checked = candidates.map(function (c) { return c.preselect !== false })
        var checkedDelivered = delivered.map(function () { return false })
        var settled = false
        var cleanButton = null
        var boxes = []
        var imgs = []
        function finish(result) {
          if (settled) return
          settled = true
          try { panel.remove() } catch (error) {}
          try { document.removeEventListener('keydown', onKey) } catch (error) {}
          resolveChoice(result)
        }
        function extOf(rel) { var i = rel.lastIndexOf('.'); return i < 0 ? '(no ext)' : rel.slice(i).toLowerCase() }
        var panel = make('div', S.panel)
        var head = make('div', S.head, (zh ? '删除会话' : 'Delete session'))
        panel.appendChild(head)
        panel.appendChild(make('div', S.sub, (displayTitle || plan.sessionId || '') + '  ·  ' + (plan.cwd || '')))
        var body = make('div', S.body)
        var locked = plan.locked === true
        if (locked) head.textContent = (zh ? '删除会话' : 'Delete session') + (zh ? '（已锁定）' : ' (locked)')
        if (locked) body.appendChild(make('div', S.note, zh ? '该会话已锁定（禁止删除），先解锁才能删除。' : 'This session is locked (deletion blocked). Unlock it before deleting.'))
        panel.appendChild(body)
        function selectedCount() { var n = 0; for (var i = 0; i < checked.length; i++) if (checked[i]) n++; for (var j = 0; j < checkedDelivered.length; j++) if (checkedDelivered[j]) n++; return n }
        function updateCount() {
          if (!cleanButton) return
          cleanButton.textContent = zh ? ('删除会话并清理选中文件（' + selectedCount() + '）') : ('Delete session and checked files (' + selectedCount() + ')')
        }
        function revealButton(path) {
          var b = button(zh ? '定位' : 'Locate', '', function () {
            fetch(ROUTE_REVEAL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: plan.sessionId, path: path }) }).catch(function () {})
          })
          b.style.marginTop = '0'; b.style.padding = '2px 8px'; b.style.fontSize = '12px'
          return b
        }
        function previewButton(path, row, slots) {
          var pv = button(zh ? '预览' : 'Preview', '', function () {
            if (slots[path]) { slots[path].style.display = slots[path].style.display === 'none' ? '' : 'none'; return }
            pv.textContent = '…'
            fetch(ROUTE_PREVIEW, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: plan.sessionId, path: path }) })
              .then(function (r) { return r.json() })
              .then(function (data) {
                if (data && data.ok && data.dataUrl) {
                  var img = document.createElement('img')
                  img.src = data.dataUrl
                  img.style.maxWidth = '110px'; img.style.maxHeight = '80px'; img.style.borderRadius = '6px'; img.style.border = '1px solid #e6e8eb'
                  slots[path] = img
                  row.appendChild(img)
                } else { pv.textContent = zh ? '无法预览' : 'no preview' }
              })
              .catch(function () { pv.textContent = zh ? '无法预览' : 'no preview' })
          })
          pv.style.marginTop = '0'; pv.style.padding = '2px 8px'; pv.style.fontSize = '12px'
          return pv
        }
        if (plan.live === true) body.appendChild(make('div', S.note, zh ? '该会话正在本次运行中使用：会话本身会在下次启动应用时自动删除，选中的文件现在就移入回收站。' : 'This session is live: the session itself is deleted at the next launch; checked files go to the Recycle Bin now.'))
        if (candidates.length === 0 && delivered.length === 0) {
          body.appendChild(make('div', '', zh ? '没有发现该会话在工作区里新建的文件。' : 'No files created by this session were found in its workspace.'))
        } else {
          if (candidates.length > 0) {
            body.appendChild(make('div', '', zh
              ? '交付文件列在最上方（默认不勾、勾表头框可全选，勾上即一起删）；下方是本次会话产出或涉及 ' + candidates.length + ' 个文件，按扩展名分组勾选，默认全选：'
              : 'Delivered files are listed at the top (unticked by default; tick the header box to select all — ticked ones get deleted too). Below: ' + candidates.length + ' file(s) produced or touched by this session, ticked by extension group, all ticked by default:'))
          } else {
            body.appendChild(make('div', '', zh ? '没有需要清理的候选文件；交付文件列在最上方（默认不勾，勾上会一起删）：' : 'No junk candidates; delivered files are listed at the top (unticked by default; ticked ones get deleted too):'))
          }
          var list = make('ul', S.list)
          if (delivered.length > 0) {
            var dh = make('li', S.row); dh.style.background = 'rgba(127,127,127,.08)'; dh.style.fontWeight = '600'
            var dall = document.createElement('input'); dall.type = 'checkbox'
            var dboxes = []
            var syncDelivered = function () {
              var on = 0
              for (var q = 0; q < checkedDelivered.length; q++) if (checkedDelivered[q]) on++
              dall.checked = delivered.length > 0 && on === delivered.length
              dall.indeterminate = on > 0 && on < delivered.length
            }
            dall.addEventListener('change', function () {
              for (var q = 0; q < delivered.length; q++) {
                checkedDelivered[q] = dall.checked === true
                if (dboxes[q]) dboxes[q].checked = dall.checked === true
              }
              syncDelivered(); updateCount()
            })
            syncDelivered()
            dh.appendChild(dall)
            dh.appendChild(make('span', S.path, zh ? '交付文件（默认不勾选；点这个框=全选，勾上就会一起删）' : 'Delivered files (unticked by default; tick this box to select all — ticked files get deleted too)'))
            list.appendChild(dh)
            var dimgs = {}
            delivered.forEach(function (d, didx) {
              var row = make('li', S.row); row.style.paddingLeft = '26px'
              var dbox = document.createElement('input')
              dbox.type = 'checkbox'; dbox.checked = false
              dbox.addEventListener('change', function () { checkedDelivered[didx] = dbox.checked === true; syncDelivered(); updateCount() })
              dboxes[didx] = dbox
              row.appendChild(dbox)
              row.appendChild(make('span', S.path, d.rel))
              row.appendChild(make('span', S.size, humanSize(d.size)))
              var why = d.via === 'present' ? (zh ? '交付文件' : 'presented') : d.via === 'embedded' ? (zh ? '嵌在交付文档里' : 'embedded in deliverable') : (zh ? '对话回复提及' : 'mentioned in reply')
              var w = d.where && (d.where.index || d.where.time) ? ' · ' + (d.where.index ? (zh ? '第 ' + d.where.index + ' 条消息' : 'msg #' + d.where.index) : '') + (d.where.time ? ' ' + String(d.where.time).slice(0, 16).replace('T', ' ') : '') : ''
              var tag = make('span', S.size, '[' + why + w + ']'); tag.style.color = '#d9483b'; row.appendChild(tag)
              row.appendChild(revealButton(d.path))
              if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(String(d.rel).toLowerCase())) row.appendChild(previewButton(d.path, row, dimgs))
              list.appendChild(row)
            })
          }
          var groupMap = {}
          var order = []
          candidates.forEach(function (c, i) { var e = extOf(c.rel); if (!groupMap[e]) { groupMap[e] = []; order.push(e) } groupMap[e].push(i) })
          order.sort()
          var groupEls = {}
          order.forEach(function (ext) {
            var members = groupMap[ext]
            var hrow = make('li', S.row)
            hrow.style.background = 'rgba(127,127,127,.08)'; hrow.style.fontWeight = '600'
            var gbox = document.createElement('input')
            gbox.type = 'checkbox'
            var total = 0
            for (var k = 0; k < members.length; k++) total += Number(candidates[members[k]].size) || 0
            var sync = function () {
              var on = 0
              for (var k2 = 0; k2 < members.length; k2++) if (checked[members[k2]]) on++
              gbox.checked = on === members.length
              gbox.indeterminate = on > 0 && on < members.length
            }
            gbox.addEventListener('change', function () {
              for (var k2 = 0; k2 < members.length; k2++) { checked[members[k2]] = gbox.checked === true; if (boxes[members[k2]]) boxes[members[k2]].checked = gbox.checked === true }
              sync(); updateCount()
            })
            sync(); groupEls[ext] = { box: gbox, sync: sync, members: members }
            hrow.appendChild(gbox)
            hrow.appendChild(make('span', S.path, ext + '  × ' + members.length + '  ·  ' + humanSize(total)))
            list.appendChild(hrow)
            members.forEach(function (index) {
              var candidate = candidates[index]
              var row = make('li', S.row); row.style.paddingLeft = '26px'
              var box = document.createElement('input')
              box.type = 'checkbox'; box.checked = checked[index]
              box.addEventListener('change', function () { checked[index] = box.checked === true; groupEls[ext].sync(); updateCount() })
              boxes[index] = box
              row.appendChild(box)
              row.appendChild(make('span', S.path, candidate.rel))
              row.appendChild(make('span', S.size, humanSize(candidate.size)))
              row.appendChild(revealButton(candidate.path))
              if (/\.(png|jpe?g|gif|webp|bmp|svg)$/.test(candidate.rel.toLowerCase())) row.appendChild(previewButton(candidate.path, row, imgs))
              list.appendChild(row)
            })
          })
          body.appendChild(list)
          var notes = Array.isArray(plan.notes) ? plan.notes.filter(function (n) { return /skipped|ignored|stopped|mentioned|kept/.test(String(n)) }) : []
          if (notes.length > 0) body.appendChild(make('div', 'color:#8a9099;font-size:12px;margin:4px 0;', notes.join(' · ')))
        }
        var foot = make('div', S.foot)
        foot.appendChild(button(zh ? '取消' : 'Cancel', '', function () { finish({ choice: 'cancel' }) }))
        if (locked) {
          foot.appendChild(button(zh ? '解锁此会话' : 'Unlock this session', S.btnPrimary, function () { finish({ choice: 'unlock' }) }))
        } else {
          foot.appendChild(button(zh ? '仅删除会话' : 'Delete session only', S.btnDanger, function () { finish({ choice: 'session' }) }))
        }
        if (!locked && candidates.length + delivered.length > 0) {
          cleanButton = button(zh ? '删除会话并清理选中文件' : 'Delete session and checked files', S.btnPrimary, function () {
            var files = []
            candidates.forEach(function (candidate, index) { if (checked[index]) files.push(candidate.path) })
            delivered.forEach(function (d, didx) { if (checkedDelivered[didx]) files.push(d.path) })
            finish({ choice: 'files', files: files })
          })
          foot.appendChild(cleanButton)
          updateCount()
        }
        panel.appendChild(foot)
        function onKey(event) { if (event.key === 'Escape' && !settled) finish({ choice: 'cancel' }) }
        try { document.addEventListener('keydown', onKey) } catch (error) {}
        document.body.appendChild(panel)
      })
    }

    async function postJson(url, payload) {
      var response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload),
      })
      var data = null
      try { data = await response.json() } catch (error) { data = null }
      return { response: response, data: data }
    }

    async function deleteSession(target) {
      var zh = wantsChinese()
      var sessionId = target && typeof target.sessionId === 'string' ? target.sessionId : ''
      if (sessionId === '') throw new Error(wantsChinese() ? '未能识别要删除的会话' : 'could not identify the session')
      var displayTitle = target.displayTitle || sessionId

      var planned = await postJson(ROUTE_PLAN, { sessionId: sessionId })
      if (!planned.response.ok || !planned.data || planned.data.ok !== true) {
        throw new Error(failureMessage(planned.data, planned.response.status))
      }
      if (planned.data.locked === true) lockCache[sessionId] = true
      else delete lockCache[sessionId]
      schedulePaint()
      var choice = await askCleanup(planned.data, displayTitle)
      if (choice.choice === 'cancel') return
      if (choice.choice === 'unlock') { await toggleLock({ sessionId: sessionId, displayTitle: displayTitle }, false); return }

      var files = choice.choice === 'files' ? choice.files : []
      var result = await postJson(ROUTE_DELETE, { sessionId: sessionId, title: displayTitle, files: files })
      var data = result.data
      var status = result.response.status
      if (!result.response.ok || !data || data.ok !== true) {
        throw new Error(failureMessage(data, status))
      }
      delete lockCache[sessionId]
      schedulePaint()
      var removed = Array.isArray(data.filesRemoved) ? data.filesRemoved.length : 0
      var failed = Array.isArray(data.filesFailed) ? data.filesFailed.length : 0
      if (data.scheduled === true) {
        toast(zh
          ? '会话将在下次启动应用时删除' + (removed > 0 ? '；已清理 ' + removed + ' 个文件' : '') + (failed > 0 ? '，' + failed + ' 个文件删除失败' : '')
          : 'Session will be deleted at the next launch' + (removed > 0 ? '; ' + removed + ' file(s) removed' : '') + (failed > 0 ? ', ' + failed + ' failed' : ''))
        return
      }
      if (removed > 0 || failed > 0) {
        toast(zh
          ? '已删除会话' + (removed > 0 ? '，清理 ' + removed + ' 个文件' : '') + (failed > 0 ? '，' + failed + ' 个文件删除失败' : '')
          : 'Session deleted' + (removed > 0 ? ', ' + removed + ' file(s) removed' : '') + (failed > 0 ? ', ' + failed + ' failed' : ''))
      }
    }

    async function toggleLock(target, forceLocked) {
      var zh = wantsChinese()
      var sessionId = target && typeof target.sessionId === 'string' ? target.sessionId : ''
      if (sessionId === '') throw new Error(zh ? '未能识别要锁定的会话' : 'could not identify the session')
      var payload = { sessionId: sessionId, title: target.displayTitle || sessionId }
      if (typeof forceLocked === 'boolean') payload.locked = forceLocked
      var result = await postJson(ROUTE_LOCK, payload)
      var data = result.data
      if (!result.response.ok || !data || data.ok !== true) {
        throw new Error(failureMessage(data, result.response.status))
      }
      syncLocks(data)
      toast(data.locked === true
        ? (zh ? '已锁定该会话（禁止删除）' : 'Session locked (deletion blocked)')
        : (zh ? '已解锁该会话' : 'Session unlocked'))
      return data
    }

    function apply(ctx) {
      if (typeof ctx.inject !== 'function') return
      startPainters()
      ctx.inject(['contextMenus'], function (scope) {
        refreshLocks()
        var register = function () {
          return scope.contextMenus.register({
            id: 'session.delete',
            target: 'session',
            order: 700,
            resolve: function (target) {
              var sid = target && typeof target.sessionId === 'string' ? target.sessionId : ''
              var locked = sid !== '' && lockCache[sid] === true
              var zh = wantsChinese()
              return [{
                id: 'lock',
                label: locked
                  ? (zh ? '解锁会话（已锁定）' : 'Unlock session (locked)')
                  : (zh ? '锁定会话（禁止删除）' : 'Lock session (block deletion)'),
                separatorBefore: true,
                failureLabel: zh ? '切换会话锁定失败' : 'Lock toggle failed',
                run: function () {
                  return toggleLock(target)
                },
              }, {
                id: 'delete',
                label: menuLabel(),
                icon: { key: 'workspace.delete' },
                danger: true,
                separatorBefore: true,
                failureLabel: wantsChinese() ? '删除会话失败' : 'Delete failed',
                run: function () {
                  return deleteSession(target)
                },
              }]
            },
          })
        }
        if (typeof scope.effect === 'function') scope.effect(register, 'session-delete: session menu action')
        else register()
      })
    }

    exports.apply = apply
    exports.inject = []
    return module.exports
  },
})
