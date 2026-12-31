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

### 方式 A：解压 Release 压缩包 → 把文件夹绝对路径填进「添加插件」（推荐，离线可用）

1. 到 [Releases](../../releases) 下载最新一版的 `session-delete-plugin-1.0.2.zip`；
2. 解压到任意一个**固定位置**，例如 `D:\AI-Plugins\`，得到文件夹 `D:\AI-Plugins\session-delete`。压缩包顶层目录就叫 `session-delete`，打开它应直接看到 `package.json`、`lib\`、`cordis.patch.yml`、`tools\`——不要多套一层目录；
3. 复制这个文件夹的完整路径（例如 `D:\AI-Plugins\session-delete`）；
4. 客户端 **插件 → 添加插件**，把路径粘贴进输入框（安装源保持默认即可，本地路径不经过安装源），点 **安装**；
5. 装完点 **立即启用**；客户端要求重启时照做；
6. 验证：插件页列表里出现 **dsh-session delete**，侧栏会话右键菜单多出「删除会话并清理脚本…」与「锁定会话（禁止删除）」。

> 解压出来的文件夹**就是**插件的安装位置（客户端用链接指向它）：装好后不要删除、移动或改名，否则插件会失效。
> 升级：退出客户端 → 下载新 zip 解压覆盖到**同一个**文件夹 → 重新启动；或在插件页卸载后按上面步骤重新安装。

### 方式 B：添加插件里填 GitHub 仓库地址

本机能访问 GitHub（或已配代理）时可用：

1. **插件 → 添加插件**，输入 `https://github.com/LumiHy/dsh-session-delete`（也接受 `github:LumiHy/dsh-session-delete`、`git+https://github.com/LumiHy/dsh-session-delete.git`、`git@github.com:LumiHy/dsh-session-delete.git`）；
2. **安装** → **立即启用** → 需要时重启。

> GitHub 地址和压缩包直链**不经过安装源**：「中国大陆镜像源」只代理 npm 注册表，帮不上忙；连不上 GitHub 时对话框会显示「无法访问 GitHub」或「连接 GitHub 超时」，此时改用方式 A。
> 本插件**没有发布 npm 包**，所以在输入框里填包名（例如 `dsh-session-delete`）会提示查不到，别用这个方式。

### 方式 C：手动登记 profile（兜底 / 排查用）

对话框装不了（例如完全离线）时，先按方式 A 第 1、2 步解压到 `D:\AI-Plugins\session-delete`，然后：

1. 编辑 `%USERPROFILE%\.dsh\profiles\desktop\package.json`：
   - `dependencies` 里加一行（路径用正斜杠）：
     ```json
     "@local/dsh-session-delete": "link:D:/AI-Plugins/session-delete"
     ```
   - `dsh.profile.bundles` 数组里加一项：
     ```json
     "@local/dsh-session-delete"
     ```
2. 在 profile 的 `node_modules\@local\` 下建目录联接（junction，指向解压目录）：
   ```powershell
   New-Item -ItemType Junction `
     -Path "$env:USERPROFILE\.dsh\profiles\desktop\node_modules\@local\dsh-session-delete" `
     -Target "D:\AI-Plugins\session-delete"
   ```
3. 完全退出再启动客户端；插件页应出现 **dsh-session delete**；
4. 验证路由已生效：对客户端监听的本地端口 POST `/session-delete/plan`（随便传一个不存在的 `sessionId`）应返回 `404 unknown-session`；返回 `405` 说明插件没被加载。

> `tools/apply.ps1` 是作者本机的「重启 + 探测路由」脚本，里面的 `$appDir` / `$exe` 需按你的安装位置修改。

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

The client's **Plugins → Add plugin** box accepts an npm package name, a Git/GitHub address, an
archive link, or the absolute path of a local folder. This plugin is **not published to npm**, so
enter a folder path or the repository address:

- **A (recommended, works offline):** download the zip from [Releases](../../releases), extract it
  to a fixed folder such as `D:\AI-Plugins\session-delete` (the zip's top-level folder is already
  `session-delete`, holding `package.json`, `lib\`, `cordis.patch.yml` — don't nest it one level
  deeper), paste that folder's full absolute path into **Add plugin** (leave the install source as
  it is; local paths don't go through it), click **Install**, then **Enable now** and restart when
  asked. The plugin page should list it as **dsh-session delete**. Keep the folder where it is —
  the client links to it. To upgrade, exit the client, extract the new zip over the same folder,
  and start again (or uninstall from the plugin page and reinstall).
- **B (GitHub):** enter `https://github.com/LumiHy/dsh-session-delete` (also accepted:
  `github:LumiHy/dsh-session-delete`, `git+https://github.com/LumiHy/dsh-session-delete.git`,
  `git@github.com:LumiHy/dsh-session-delete.git`). GitHub addresses and archive links bypass the
  install source — the mainland mirror only covers the npm registry — so use A when GitHub is
  unreachable.
- **C (manual profile, fallback):** extract as in A, then in
  `%USERPROFILE%\.dsh\profiles\desktop\package.json` add
  `"@local/dsh-session-delete": "link:D:/AI-Plugins/session-delete"` to `dependencies` and
  `"@local/dsh-session-delete"` to `dsh.profile.bundles`, create the junction
  `%USERPROFILE%\.dsh\profiles\desktop\node_modules\@local\dsh-session-delete` pointing at the
  extracted folder, then restart the client. `POST /session-delete/plan` on the local port answers
  `404 unknown-session` when the routes are live (`405` means the plugin was not loaded). The
  bundled `tools/apply.ps1` is the author's restart-and-probe helper — edit its `$appDir` / `$exe`.

### Layout

`lib/index.js` host routes (`plan`, `delete`, `preview`, `reveal`, `lock`, `locks`),
`lib/plan.js` planner, `lib/client.js` dialog, `locale/*.json` display title/description,
`config.json` policy, `docs/*.png` screenshots, `tools/apply.ps1` restart + probe helper.
