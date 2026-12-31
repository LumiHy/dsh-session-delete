# DSH-session delete

删除侧栏里的一个会话，并**顺手删掉这次对话在工作区里制造出来的垃圾文件**（脚本、临时输出、导出、`.md` / 图片等），同时保护这次对话交付给你的成果文件。还能**锁定会话**，防止误删。

> 版本 1.0.2 · Windows · 宿主端插件（`lib/index.js`）+ 界面端插件（`lib/client.js`）
> 插件页显示名取自 `locale/*.json` 的 `meta.title`（`DSH-session delete`）；包 id 仍为 `@local/dsh-session-delete`（npm 包名不能有空格/大写）。

---

## 一、它具体做什么

右键侧栏里的一个会话，菜单会多出三项：

| 菜单项 | 作用 |
| --- | --- |
| **删除会话并清理脚本…** | 先弹出确认对话框（列出本次对话产生的文件），确认后把选中的文件删掉，再把会话本身删掉 |
| **锁定会话（禁止删除）** / **解锁会话（已锁定）** | 切换锁定；锁定后宿主端直接拒绝删除该会话 |
| 原有菜单项 | 不受影响 |

![侧栏会话右键菜单：解锁会话（已锁定） / 删除会话](docs/menu.png)

### 删什么：本次对话自己的产出

候选文件**只来自这个会话自己的记录**，工作区里的其它文件一概不看：

- 对话里写文件 / 打补丁时给出的路径（`Write`、`apply_patch` 的 `Add File` 等）；
- 对话工具参数里出现的路径（命令、脚本内容里的路径 token），解析后确实存在、且在工作区里；
- **活动突发窗口**：按会话时间线把间隔 ≤30 分钟的连续操作合成一段"突发"（前后各留 60 秒 / 120 秒容差），窗口内**新建**在工作区里的文件也算候选——这样脚本在 shell 里生成的临时文件也能被找出来。

每个候选还要过一遍硬性检查（见下节"永不删除"），全部满足才会出现在列表里。

**不限制扩展名**：脚本（`.py` `.ps1` `.js` `.sh` …）、临时/中间产物（`.log` `.tmp` `.csv` `.json` `.html` …）、图片，以及没有被交付的 `.md` / `.pdf` 等，只要满足"会话开始后新建 + 在工作区内 + 未交付 + 未受保护"，都会列出来、**默认勾选**。

### 不删什么：交付文件默认保留

三种途径认定"交付文件"，命中任意一种都不会删：

1. 会话里的交付事件（`present` / `deliverables/presented`）；
2. 交付的 Office 文档里**内嵌的资源**：解包 `pptx/docx/xlsx/epub` 算哈希，工作区里内容哈希一致的文件算交付；
3. **助手回复文本里提到了该文件名**：视为已经交付给你。

交付文件在对话框里**置顶显示**、**默认不勾选**；想删也可以，它们的表头有独立全选复选框，勾上后按钮计数会同步变化，确认后同样会被删（宿主端白名单 = 候选 ∪ 交付）。

### 永不删除（硬保护）

| 保护 | 说明 |
| --- | --- |
| git 跟踪的文件 | 在 git 仓库里被跟踪的文件不列出；**git 不可用时宁可不列**（该仓库内全部不出现在列表里） |
| 隐藏路径 | 以 `.` 开头的文件或目录 |
| `protectNames` | `package.json`、`package-lock.json`、`pnpm-lock.yaml`、`tsconfig.json`、`pyproject.toml`、`requirements.txt`、`Cargo.toml`、`go.mod`、`AGENTS.md`、`CLAUDE.md`（可在 `config.json` 改） |
| 符号链接 / 目录联接 | 不跟随、不删除：候选必须是工作区内的真实文件，路径上任何一层是符号链接或 junction 都跳过；删除前再按真实路径校验一次 |
| 工作区之外 | 解析后不在该会话工作目录内的路径 |
| 比会话更早 | 创建时间早于会话开始（留 90 秒宽限） |
| 交付文件 | 见上节 |
| fork 继承的事件 | fork 出来的会话里继承自父会话的记录会被忽略，只算本会话真正产生的事件 |
| 数量上限 | 最多列出 300 个候选（`maxCandidates`），超出会停止并在备注里说明 |

### 对话框

![删除会话确认对话框：交付文件置顶、扩展名分组、逐项勾选](docs/dialog.png)

- 顶部是**交付文件**区（默认不勾，表头全选可一键勾上）；下方按扩展名分组（`.py × 16 · 12 KB`），每组有表头复选框和「全选 / 全不选」；
- **每个文件行都有两个按钮**：**定位** 在资源管理器里选中该文件（`/session-delete/reveal`），图片还有 **预览** 直接在对话框里看缩略图（`/session-delete/preview`，仅限当前计划内的候选、≤ 8 MB）；
- 底部三个按钮：`取消` / `仅删除会话` / `删除会话并清理选中文件（N）`；
- 删除时宿主端**重新计算一遍计划**，只删除「确认文件 ∩ 当前计划」的交集，绝不会删除列表之外的东西；
- 列表下方一行灰色小字是**跳过原因统计**（kept 10 delivered file(s)、skipped 38 (outsideWorkspace)、skipped 8 (hidden)、skipped 210 (missing)、skipped 1 (notNew)、skipped 25 (duplicate)），说明每个被排除的文件为什么没列出来；
- 锁定状态下对话框只保留 `取消` 和 `解锁此会话`，并显示红色提示；
- 会话如果在当前进程里正在运行，删除会**排队到下次启动**完成（`pending-deletions.json`），文件清理当场生效；删除成功后插件发出 `api-session/removed`，侧栏立即消失该行，无需刷新。

### 锁定会话

- 状态持久化在插件目录的 `locked-sessions.json`；
- 宿主端强制：删除接口直接回 `409 session-locked`（连文件都不碰），启动时的待删队列也会跳过并丢弃已锁定的会话 id，计划接口会返回 `locked: true`；
- 界面端：右键菜单标签随状态变化（**解锁会话（已锁定）** 一项显示为蓝色），已锁定的会话在侧栏会话名旁带一个**红色锁图标**，对话框与面板显示锁定提示。

---

## 二、安装

### 方式 A：下载 Release 里的压缩包（推荐）

1. 到 [Releases](../../releases) 下载最新一版的 `session-delete-plugin-1.0.2.zip`；
2. 解压到任意目录，例如 `%USERPROFILE%\dsh-plugins\session-delete`（压缩包里顶层目录就叫 `session-delete`）；
3. 在桌面版客户端的 profile 里登记这个 bundle。编辑 `%USERPROFILE%\.dsh\profiles\desktop\package.json`：
   - `dependencies` 加一行：
     ```json
     "@local/dsh-session-delete": "link:C:/Users/<你>/dsh-plugins/session-delete"
     ```
   - `agent.profile.bundles` 数组里加一项：
     ```json
     "@local/dsh-session-delete"
     ```
4. 在 profile 的 `node_modules` 里建目录联接（junction，指向解压目录）：
   ```powershell
   New-Item -ItemType Junction `
     -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@local\dsh-session-delete" `
     -Target "$env:USERPROFILE\dsh-plugins\session-delete"
   ```
5. 重启客户端应用（完全退出再启动）。可在客户端「插件」页确认标题显示为 **DSH-session delete**；
6. 验证路由已生效：对应用监听的本地端口 POST `/session-delete/plan`（随便传一个不存在的 `sessionId`）应返回 `404 unknown-session`；返回 `405` 说明插件没被加载。

> `tools/apply.ps1` 会自动重启应用并探测路由，但里面的应用目录/可执行文件名是作者本机的路径，**用之前请按你的安装位置修改 `$appDir` 和 `$exe`**。

### 方式 B：直接克隆仓库

```powershell
git clone https://github.com/LumiHy/dsh-session-delete.git "$env:USERPROFILE\dsh-plugins\session-delete"
```

然后照上面第 3–5 步登记即可。

### 配置

`config.json` 每次计算计划时重新读取：

| 键 | 作用 |
| --- | --- |
| `protectNames` | 永不列出的文件名（小写比较） |
| `officeArchives` | 参与内嵌资源哈希比对的 Office 容器扩展名 |
| `maxCandidates` | 单次列出的候选上限（默认 300） |

> `deleteExtensions` / `protectExtensions` / `scanMaxDepth` / `scanMaxFiles` 是早期版本留下的键，当前版本不再使用（候选不再按扩展名过滤）。

---

## 三、路由（本地回环，POST，JSON）

| 路由 | 请求 | 说明 |
| --- | --- | --- |
| `/session-delete/plan` | `{ sessionId }` | 返回候选、交付、备注与 `locked` |
| `/session-delete/delete` | `{ sessionId, files? }` | 删除所选文件后删除会话；`files` 省略表示当前计划全部；锁定会话返回 `409 session-locked` |
| `/session-delete/preview` | `{ sessionId, path }` | 返回图片 dataURL（仅计划内的候选，≤ 8 MB） |
| `/session-delete/reveal` | `{ sessionId, path }` | 在资源管理器中定位文件 |
| `/session-delete/lock` | `{ sessionId, locked?, title? }` | 锁定/解锁；省略 `locked` 表示切换；返回完整 `ids` |
| `/session-delete/locks` | `{}` | 列出所有已锁定的会话 id |

## 四、数据文件

| 文件 | 位置 | 说明 |
| --- | --- | --- |
| `delete.log` | 插件目录 | 操作日志（删除、排队、锁定、跳过等） |
| `pending-deletions.json` | 插件目录 | 运行中会话的待删队列，应用下次启动时执行 |
| `locked-sessions.json` | 插件目录 | 已锁定会话（`{ lockedAt, title }`） |

## 五、已知限制

- **工作区文件是永久删除**（`unlink`，不进回收站）；会话删除同样不可恢复。
- 删除文件时只清掉本次会话自己的记录能追溯到的文件；如果该会话从未在日志里出现过某文件（例如纯在外部编辑器里生成的），它就列不出来。
- 锁定只保护**该会话本身及其清理运行**；别的会话的计划里理论上仍可能把它的产物文件列为候选（没有跨会话的归属记录）。
- 只处理该会话工作区（`cwd`）之内的文件，工作区目录本身不会被删。
- git 不可用（例如未安装或仓库损坏）时，该仓库内不会列出任何候选，只会提供"仅删除会话"。
- 界面与探测依赖 Windows 上的 `explorer.exe`、`tar.exe` 以及资源管理器；其他平台未适配。

---

## English overview

**DSH-session delete** adds two items to the desktop client's sidebar session context menu:
*Delete session and clean scripts…* and *Lock session (block deletion)*.

- Deleting a session also removes the junk **that conversation** produced in its workspace
  (scripts, temp/output files, images, unreferenced `.md` / `.pdf`, …). Candidates come only
  from that session's own records: written/patch paths, path tokens in tool arguments, and
  files created inside its **activity bursts** (actions ≤30 min apart, ±60 s / +120 s grace).
  The workspace is never scanned for other tasks' files.
- Every row in the dialog has **Reveal** (select the file in Explorer) and image rows also have **Preview** (thumbnail inside the dialog); a grey line under the list reports why files were skipped.
- **Delivered files are kept by default**: anything presented via `present` /
  `deliverables/presented`, files whose content hash matches a resource embedded in a
  delivered Office document, and files whose name is mentioned in the assistant's reply.
  They are shown in a separate block at the top with their own master checkbox.
- **Hard protections**: git-tracked files (nothing is listed when git is unavailable), hidden
  dot paths, `protectNames`, symlinks and NTFS junctions (a candidate must resolve to a real
  file inside the workspace, no path segment below it may be a link, and the real path is
  re-checked right before the file is deleted), files outside the workspace, files older than
  the session, fork-inherited events, and a 300-candidate cap.
- The host recomputes the plan on delete and removes only `confirmed ∩ plan` (the whitelist is
  candidates ∪ delivered). Live sessions are queued in `pending-deletions.json` and removed at
  the next start; an `api-session/removed` event drops the sidebar row immediately.
- **Locking** is enforced by the host: `delete` answers `409 session-locked`, the startup
  drain skips locked ids, and the dialog only offers cancel / unlock. Locked sessions show a
  red padlock next to their name in the sidebar, and the *Unlock session (locked)* menu item is blue.

### Install

Download the zip from [Releases](../../releases), extract it to
`%USERPROFILE%\dsh-plugins\session-delete`, register `@local/dsh-session-delete` in
`%USERPROFILE%\.dsh\profiles\desktop\package.json` (a `link:` dependency **and** an entry in
`agent.profile.bundles`), create the junction under the profile's `node_modules\@local`, then
restart the app. The plugin page should list it as **DSH-session delete**.

### Layout

`lib/index.js` host routes (`plan`, `delete`, `preview`, `reveal`, `lock`, `locks`),
`lib/plan.js` planner, `lib/client.js` dialog, `locale/*.json` display title/description,
`config.json` policy, `docs/*.png` screenshots, `tools/apply.ps1` restart + probe helper.
