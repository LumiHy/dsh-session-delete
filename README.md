# DSH-session delete

Display title comes from `locale/*.json` (`meta.title` in both en and zh is
`DSH-session delete`); the package id (`package.json` `name`, the profile link
and `cordis.patch.yml` `name`) stays `@local/dsh-session-delete`, because npm
names cannot contain spaces or uppercase letters.

Right-click a session in the DeepSeek Harness sidebar → **删除会话**: deletes the
session and the files that **this conversation** produced or touched, keeping
only what it delivered.

## Candidate rule (conversation-scoped, no workspace scan)

Candidates come ONLY from this conversation's own tool-call records:
`Write` / `apply_patch Add File` paths, plus path-like tokens found in its tool
arguments (commands, script contents) that resolve to existing files inside the
session workspace born at/after the session started. Other tasks' files in the
workspace are never listed.

Never listed / never deleted: files the session **delivered** (`present` /
`deliverables/presented`) and workspace files whose content hash matches a
resource embedded in a delivered office document (pptx/docx/xlsx/epub);
git-tracked files (git unavailable in a repo → nothing listed); hidden dot paths,
`protectNames` (`package.json`, lockfiles, `AGENTS.md`, …), symlinks, files
outside the workspace, files older than the session.

Every remaining candidate is **ticked by default** (all formats: scripts, temp,
images, md, pdf …). Files whose name appears in the assistant's text get a
“对话提及” badge as a hint only.

## Dialog

The delivered-files block is rendered **above** the junk groups and carries its own
header checkbox: ticking it selects (or clears) every delivered file in one click.
Grouped by extension (`.py × 16 · 12 KB`) with a group master checkbox and
全选/全不选; per-file checkboxes; image **预览** (`POST /session-delete/preview`,
plan candidates only, ≤ 8 MB); buttons `取消` / `仅删除会话` /
`删除会话并清理选中文件（N）`. The host recomputes the plan on delete and only
removes plan ∩ confirmed files.

## Session deletion

`workspaceRegistry.deleteSession` (stops work, write lock, removes JSONL history,
drops registry references). Live sessions in this process are queued in
`pending-deletions.json` and deleted at the next app start. The plugin emits
`api-session/removed` so sidebars drop the row without a reload.

## Lock

Right-click a session → `锁定会话（禁止删除）` / `解锁会话（已锁定）` (toggle).
Locks live in `locked-sessions.json` and are enforced by the host: `POST /session-delete/delete`
replies `409 session-locked` without touching the store, the plan route reports `locked: true`,
and the startup drain skips (and drops) locked ids. A locked dialog only offers `取消` and
`解锁此会话`. Routes: `POST /session-delete/lock` (`{sessionId, locked?, title?}`, omitted
`locked` toggles, reply carries the full `ids` list) and `POST /session-delete/locks`.

## Layout / apply

`lib/index.js` routes (`plan`, `delete`, `lock`, `locks`, `preview`), `lib/plan.js` planner,
`lib/client.js` dialog, `config.json` (`protectNames`, `officeArchives`,
`maxCandidates`), `tools/apply.ps1` (restart app + probe routes).