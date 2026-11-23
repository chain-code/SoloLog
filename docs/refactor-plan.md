# 重构方案

> 执行计划，不是功能清单。功能以 [features.md](features.md) 为准，做法以 [architecture.md](architecture.md) 为准；本文件记为什么重构、定了什么、按什么顺序做、做到哪了。
> 现状的数字取自 2026-11-23 的仓库：提交 `97eee49`，加上工作区里还没提交的 Marko 接入改动。

## 0 目标

把 SoloLog 从「Hugo 博客的写作发布工具」重构成「写作发布平台 + 个人知识库」：

1. 现有功能一个不少：features.md 里没有标记的、标〔改〕的条目。
2. 架构能持续加功能：加一个功能就是加一个 core 模块和一个界面功能目录，不用再改几个大文件。
3. 加上知识库和 AI 能力：标〔新〕的条目。
4. 支持 Windows、macOS。

做完的标志：M3 之后日常写作、上传、发布都在新版上，旧代码删除；M6 之后 features.md 全部条目核对通过。

## 1 现状

### 1.1 代码

| 项 | 数 |
|---|---|
| 源码（不含锁文件、图标） | 约 1.1 万行 |
| `src/pages/home/HomePage.vue` | 4299 行：模板 1253、脚本 1767、样式 1277；70 个 ref、31 个 computed、84 个函数 |
| `src-tauri/src/server.rs` | 3283 行：本地 HTTP 服务和全部后端逻辑 |
| `vite.config.ts` | 1492 行，其中约 1430 行是给 `npm run dev` 用的另一份后端（TS） |
| 这三个文件合计 | 约占源码的 82% |
| 测试 | 前端 0 个；Rust 5 个（在未提交的改动里） |
| 提交 | 4 个 |

### 1.2 要解决的问题

| 编号 | 问题 | 依据 |
|---|---|---|
| Q1 | 后端有两份，行为已经不一致 | `vite.config.ts` 里的 TS 版没有发布接口，开发模式下「一键发布」会 404；它的 Typora 成功消息是乱码（`vite.config.ts:428`）。目录树和 front matter 的解析在 `scripts/generate-content.mjs` 和 `server.rs` 里也各有一份 |
| Q2 | 页面是单体 | `HomePage.vue` 一个文件里有工具栏、目录树容器、正文、大纲、6 个弹窗、三套任务轮询；加一个按钮要同时改模板、脚本、样式三处 |
| Q3 | 三套任务流程复制了三遍 | 上传、发布、备份：`server.rs` 里各 7 个函数（创建、执行、登记日志、更新、清理、转响应等），`services/modules/` 里三个几乎一样的文件（86、86、87 行），页面里每套约 10 个状态、5 个函数、一个约 100 行的弹窗；每 700ms 轮询一次 |
| Q4 | 本地服务不校验来源 | Rust 服务监听 `127.0.0.1` 的随机端口，不查 Origin、Host；`POST /api/editor/publish` 不需要请求体。本机浏览器里的任意网页扫到端口，就能触发对内容仓库的 `git push` |
| Q5 | 安装包夹带文章 | `npm run build` 把内容仓库拷进 `public/content`，再进 `dist` 和安装包；桌面版运行时直接读仓库，用不到这份拷贝 |
| Q6 | 换台电脑构建不了 | `marko-editor` 依赖 `file:../Marko`，要求同级目录有 Marko；配套的 `.npmrc` 没提交 |
| Q7 | 本机路径进了 git | `.sololog-paths.json` 被跟踪，现在的改动里它指向一个临时目录 |
| Q8 | 工程化 | 7 个文件带 BOM、5 个文件换行符混用，没有 `.editorconfig`、`.gitattributes`；`tauri:dev` 每次先完整构建，没有热更新；死代码：登录页、`auth.ts`、`http.ts`、`store/user.ts`、`utils/storage.ts`、`types/api.ts`、`AppLayout.vue`，依赖 `axios`、`turndown` 没有用到 |
| Q9 | 没有知识库能力 | 只能按目录翻、按标题过滤；没有全文搜索、标签、私有、AI |

### 1.3 顺带发现的

- 内容仓库里一个图片文件都没有。正文里 887 处外链图片，其中 819 处在阿里云 OSS（`blockchaincode.oss-cn-hangzhou.aliyuncs.com`）。
- 19 处图片引用写的是别的电脑上的本地路径，博客上显示不出来：`后端与架构/微服务/微服务.md` 7 处（`C:\Users\honglian\…\typora-user-images`），`数据库/NoSQL/2022-03-21-Redis集群搭建.md` 11 处（Office 的临时目录），`运维与部署/Docker/docker基础.md` 1 处。
- 部署仓库根目录至少有 10 个 `en.search-data.min.<哈希>.json`。Hugo 构建时不删旧文件，每一份旧的搜索数据里都是当时全部文章的内容。这件事影响私有功能：以前发布过、后来改成私有的文章，旧页面和旧搜索数据还会留在站点上。所以私有检查（P-5）要能找出并删掉它们。

## 2 已定的事（2026-11-23）

1. **定位**：Hugo 博客（https://chain-code.github.io/ ，Book 主题）的写作发布平台，同时是个人知识库。
2. **平台**：Windows、macOS。不做 iOS：iOS 上不能运行 git 和 hugo，文件访问受沙盒限制，编辑器要为触屏重做，还要 Mac 构建和开发者账号签名；手机上看博客就够了。
3. **技术栈**：Electron + TypeScript，不用 Rust。比较过 Tauri + Rust、Wails + Go。选 Electron 的理由：
   - 它是这类应用的业内常用做法（VS Code、Obsidian、Typora）；
   - 全部一种语言，前后端类型直接共用；
   - AI 相关的官方 SDK 最全，Anthropic 没有官方的 Rust SDK；
   - 现有的 TS 后端可以直接迁移。
   代价是安装包从 3.8MB 变成约 100MB，内存占用也更高。
4. **数据**：内容仓库（`Document`，私有仓库）是唯一数据源，结构保持 Hugo Book 的约定。
5. **私有**：按文章区分，front matter 写 `draft: true`；Hugo 默认不构建草稿。
6. **AI**：四类都要——问答与语义搜索、写作辅助与整理、外部工具读写、对话沉淀为笔记；内容可以发给云端模型。默认模型 Claude Opus 5.5；向量用 Voyage AI（Anthropic 没有自己的向量模型，官方文档推荐 Voyage）。
7. **Hugo**：按最新版设计，不阻塞开发；在 Mac 上测试时由你适配。待验证的列在第 6 节。
8. **编辑器**：继续用 Marko。
9. **重构方式**：架构层面彻底重构。在新分支上搭新结构，旧代码迁移完就删除。
10. **默认做法**：第 3 节的 10 条全部同意。
11. **M0**：试验用的 `.tmp-marko-browser-fixture/` 删除。

## 3 默认做法（已确认）

下面这些是文档里定的默认值，有的和旧版不同，有的旧版没有。2026-11-23 你确认全部同意。

| # | 默认做法 | 功能 | 说明 |
|---|---|---|---|
| 1 | 删除文章、目录时移到系统回收站 | L-10、L-11 | 旧版直接删除，不可恢复 |
| 2 | 首页和目录页可以在应用里编辑、保存 | E-12 | 旧版 README 写着「`_index.md` 在编辑模式下不允许直接保存（保持当前策略）」。如果当时有特别的原因，告诉我 |
| 3 | 空目录也显示 | L-6 | 不然新建的目录看不到 |
| 4 | 图片默认「存入仓库」（文章所在目录的 `assets/`） | E-10、C-3 | 你现有的图片都在 OSS 上。如果是用 Typora + PicGo 上传的，建议把策略设成「上传命令」，用 Typora 里同一个命令。存入仓库的图片在博客上能不能显示，要在 Mac 上验证（第 6 节第 5 条） |
| 5 | 收集箱是 `docs/收集箱/`，目录页私有 | C-5、S-6 | 快速记录和 AI 对话默认存到这里 |
| 6 | 标签用 Hugo 原生的 `tags` 字段 | E-9 | 博客上会多出标签页，不想要可以在 Hugo 配置里关掉 |
| 7 | Marko 改为把打好的包放进本仓库 `vendor/` | 架构 11.4 节 | 换电脑不需要同级目录；更新 Marko 时跑一个脚本 |
| 8 | 「AI 不读取私有文章」默认关闭 | A-9 | 你说过不介意内容发给云端 |
| 9 | 快捷键 | U-6 | `Ctrl+N` 快速记录、`Ctrl+E` 切换模式、`Ctrl+P` 快速打开等 |
| 10 | 私有检查发现旧页面时停下，由你点「删除这些旧文件后重新发布」 | P-5 | 不自动删。部署仓库是公开的，git 历史里的旧内容删不掉 |

## 4 做法

- 旧版在 `main` 上打标签 `v0.1.0-tauri`，随时可以从这里打包使用。在 M3 验收、你切换到新版之前，日常照常用旧版。
- 新架构在分支 `refactor` 上做。开始时把旧代码整体移到 `legacy/`，只作迁移时的对照，不再构建；M3 删除。
- 一个里程碑一个里程碑做。每个里程碑：
  1. 对照 features.md、architecture.md，有要改的先改文档给你看；
  2. 写代码和测试，`npm run check`、`npm test` 通过；
  3. 按 features.md 的要点逐条核对，列出核对结果和需要你人工看的地方；
  4. 你确认后进下一个。
- 开发、试验用内容仓库的副本（`.local/dev-vault/`，从 `Document` 复制，不进 git）；开发模式的数据目录是 `SoloLog-dev`，和安装版分开。不在真实仓库上试。
- 重构期间不加 features.md 以外的功能。发现文档和代码对不上，停下来说明，先改文档。
- 发布在这台 Windows 上只能用假的 hugo 测；真实的发布在 Mac 上验证（第 6 节）。

## 5 里程碑

| 里程碑 | 内容 | 规模 |
|---|---|---|
| M0 | 基线 | 小 |
| M1 | 骨架与只读浏览 | 大 |
| M2 | 写作与内容管理 | 大 |
| M3 | 任务、发布、打包，切换到新版 | 大 |
| M4 | 知识库基础 | 中 |
| M5 | 外部工具（MCP） | 小 |
| M6 | 应用内 AI | 大 |

M5 排在 M6 前面：它工作量小，做完你就能用现有的 AI 工具（Claude Code）操作知识库。

### M0 基线

做什么：

1. 把工作区里 Marko 接入的改动单独提交：`package.json`、`package-lock.json`、`vite.config.ts`、`src-tauri/src/server.rs`、`src/pages/home/HomePage.vue`、`.npmrc`。
2. `.sololog-paths.json` 恢复成提交里的空路径（现在指向 `.tmp-marko-browser-fixture/`）。`.tmp-marko-browser-fixture/` 是试验用的示例仓库，不提交。
3. 打标签 `v0.1.0-tauri`，建分支 `refactor`。

完成标准：`main` 上没有未提交的改动；从标签上能照旧打出 Tauri 版的安装包。

要你做的：同意提交这 6 个文件；说一下 `.tmp-marko-browser-fixture/` 是删掉还是留着。（已定：提交；删掉。）

### M1 骨架与只读浏览

做什么：

- 旧代码移到 `legacy/`。建 workspaces、三个包、TS 配置、ESLint、dependency-cruiser、Vitest、`.editorconfig`、`.gitattributes`；Marko 换成 `vendor/` 里的包。
- app：主进程（单实例、数据目录、窗口、菜单、`app://` 协议、IPC 框架、日志）、预加载、界面外壳（布局、顶栏、侧栏页签、消息、对话框、命令登记）。
- core：settings（含导入旧版设置）、vault 的读取部分（路径、读 front matter、目录树、读文章、读资源）。
- 界面：首次使用、文库（只读）、阅读。
- 打出 Windows 安装包。
- GitHub Actions：在 Windows、macOS 上跑 check 和测试。

功能：K-1、K-2、K-4、K-5、L-1～L-6、L-13、R-1～R-10、C-6、C-7、U-1～U-5、D-1～D-5、X-3、X-4。

完成标准：

- 新应用能浏览仓库里全部 295 个文件：外链图片、代码高亮、公式、图表和放大、大纲、锚点、文内跳转、阅读进度都正常。
- `npm run dev` 下改界面热更新，改主进程自动重启。
- 改写的 5 个旧路径测试通过。Windows 安装包装上能用，第一次启动自动带过来旧版的路径。
- 架构文档里标〔待验证：M1〕的三处（开发模式的资源转接、CSP、Marko 在 Electron 里的表现）按结果改写。

要你做的：在 Windows 上用安装包浏览一遍；有空的话在 Mac 上 `npm run dev` 跑一次。

### M2 写作与内容管理

做什么：

- core：front matter 改写；保存（版本号、原子写、冲突）；文章的新建、重命名、移动、删除；目录管理；图片的三种策略；文章模板；文件监听。
- 界面：编辑模式、保存、重置、冲突窗口、属性页签（含私有、标签）、插入图片、Typora、右键菜单、目录属性。

功能：K-3、L-7～L-12、E-1～E-12、C-1（路径设置界面）、C-2、C-3、U-6（编辑相关的快捷键）、X-1、X-2。

完成标准：

- features.md 第 1～5 章全部要点核对通过。
- front matter 往返测试：真实仓库副本的 295 个文件，不改字段时读出再写回逐字节不变；只改一个字段时差异只在那一处。
- 在 Typora 里改正在看的文章、在终端里 `git pull` 之后，应用自动跟上（K-3）。

要你做的：在副本上用新版写几篇、改几篇，试试粘贴图片和 Typora。

### M3 任务、发布、打包，切换到新版

做什么：

- core：任务运行器、拉起命令、上传（含未上传的改动）、发布（含私有检查）、备份。
- 界面：统一的任务面板、任务状态、设置窗口的其余部分。
- 打包：Windows（这台电脑上打）、macOS（你在 Mac 上打）。
- 删除 `legacy/`，重写 README。

功能：J-1～J-6、P-1～P-7、C-1、C-4。

完成标准：

- 上传（含冲突）、备份先在副本上、再在真实仓库上试通过；发布在 Windows 上用假 hugo 测试通过。
- 你在 Mac 上真实发布成功，第 6 节第 1～4、9 条验证完。
- features.md 第 1～8、11～14 章全部要点核对通过。
- 两台电脑都切到新版，卸载旧版。

要你做的：在 Mac 上打包、发布、适配 Hugo；切换到新版。

### M4 知识库基础

做什么：片段、切词、全文索引（worker、缓存）、标签、链接、快速打开、命令面板、快速记录与收集箱。

功能：S-1～S-6、C-5、X-7、X-8。

完成标准：

- 用你的文章挑 20 个常用查询，结果符合预期（检验中文切词）。
- 在 3000 篇的副本上，X-8 的三项时间都达标。

要你做的：提供或确认那 20 个查询。

### M5 外部工具（MCP）

做什么：mcp 包、六个工具、只读模式、打进安装包、设置里的登记命令。

功能：M-1～M-5、C-8。

完成标准：在 Claude Code 里登记后能搜索、读取、新建、修改；版本号对不上时被拒绝；应用开着时，外部工具的改动自动刷新，并出现在「未上传的改动」里。

要你做的：在 Claude Code 里登记试用。

### M6 应用内 AI

做什么：模型与密钥、问答与引用、写作辅助与差异、整理建议、对话记录与存为文章、向量生成与语义搜索。

功能：A-1～A-11、S-7、X-5、X-6。

完成标准：

- 自动测试全部用假客户端。用真接口的冒烟测试（问几个问题、润色一段、生成一次向量）先问你再跑。
- 四类 AI 需求都能用。

要你做的：填 Anthropic 和 Voyage 的密钥；试用后反馈提示词和检索的效果。

## 6 要你在 Mac 上验证的

| # | 项 | 怎么看 | 不通过时 |
|---|---|---|---|
| 1 | 构建产物直接写进部署仓库（Hugo 的 `publishDir` 就是部署仓库） | 看 Hugo 配置 | 告诉我产物是怎么到部署仓库的，我改发布流程 |
| 2 | `hugo list drafts` 能列出私有文章，输出里有 `path`、`permalink` 两列 | 在 Hugo 工程目录跑一次 | 换别的办法取私有文章的页面地址 |
| 3 | `draft: true` 的文章不进产物：页面、菜单、搜索数据里都没有 | 把一篇文章在副本里设成私有，构建后看 | 查 Hugo 配置里的 `buildDrafts` |
| 4 | 已发布过的文章改成私有后，私有检查能找出旧页面和旧搜索数据，删掉后重新发布正常 | 拿一篇已发布的试 | 按实际的文件位置改私有检查 |
| 5 | 存进仓库的图片在博客上能显示 | 在一篇副本里粘贴一张图，发布后看 | Book 主题把 `a.md` 输出成 `a/`，比文件多一层目录，相对路径直接用会差一层，路径还可能被转成小写；可能要开 Hugo 自带的图片渲染钩子，或者 Book 主题的 portable links。都不行就把默认策略改成「上传命令」 |
| 6 | 收集箱（目录页私有）不出现在博客菜单里，也不影响别的目录 | 构建后看菜单 | 按 Book 主题的规则调整收集箱的做法 |
| 7 | 最新版 Book 主题的 front matter 字段和文章模板对得上 | 对照主题文档 | 改模板（C-2，设置里就能改） |
| 8 | 用了 `tags` 后博客上的表现 | 构建后看 | 在 Hugo 配置里关掉标签页（taxonomies） |
| 9 | macOS 安装包能打出来，装上能打开；从访达启动时能找到 git、hugo | `npm run pack:mac` | 按报错调签名、PATH |
| 10 | MCP 用安装包里的命令登记到 Claude Code 能用 | M5 时 | — |
| 11 | 应用升级后 AI 密钥还能读（不签名的应用可能会被再次询问钥匙串权限） | M6 时 | 重新填密钥；必要时考虑签名 |

## 7 旧代码的去向

| 旧 | 去向 |
|---|---|
| `src/pages/home/HomePage.vue` | 拆进 `renderer/shell/` 和 `features/*`；样式按组件拆开，颜色变量沿用 |
| `src/components/content/ContentTree.vue` | `features/library/` 的目录树，拖拽的做法沿用 |
| `src/services/modules/{content,editor,settings}.ts` | `renderer/api/`，改成调 IPC |
| `src/services/modules/{publish,deploy,backup}.ts` | 合并成 `renderer/api/` 里的一个任务接口 |
| `src/assets/styles/` | `renderer/styles/` |
| `public/logo.png`、`public/svg/` | 界面的静态资源 |
| `vite.config.ts` 的后端插件 | 设置、文章增删改、上传、备份、Typora 的逻辑改写进 core 对应的模块（这份是迁移的起点） |
| `src-tauri/src/server.rs` | 发布、资源类型白名单和真实路径检查、macOS 的 PATH 补全、5 个测试改写进 core；其余 TS 版已经有了 |
| `src-tauri/icons/` | `packages/app/build/` |
| `src-tauri/` 其余、`scripts/run-tauri.mjs`、`scripts/pack-mac.mjs` | 删除，由 electron-builder 代替 |
| `scripts/generate-content.mjs` | 删除：运行时直接读仓库 |
| 登录页、`auth.ts`、`http.ts`、`store/user.ts`、`utils/storage.ts`、`types/api.ts`、`AppLayout.vue`、`NotFoundPage.vue`、`.env.example` | 删除（见 features.md「已删除」） |
| `.sololog-paths.json` | 删除：设置改存在数据目录，第一次启动时导入旧版的 |
| `README.md` | M3 重写 |

## 8 风险与代价

| 项 | 说明 | 怎么应对 |
|---|---|---|
| 体积和内存 | 安装包约 100MB，内存比 Tauri 版高 | 接受 |
| Marko 在 Electron 里 | 图片地址、CSP、快捷键冲突 | M1 先验证；要改 Marko 的话，单独列给你 |
| front matter 被改写格式 | `yaml` 库写回时可能动到没改的地方 | M2 用全仓库往返测试兜底，做不到的写法改为按行修改 |
| 发布只能在 Mac 上验证 | 这台电脑上没有 Hugo 工程 | Windows 上用假 hugo 测流程，第 6 节由你在 Mac 上验证 |
| 公开部署仓库的历史 | 以前发布过的文章留在部署仓库的 git 历史里，删不掉 | 文档和界面里写明；真要删需要改写历史，不在这次的范围里 |
| AI 费用 | 问答、写作辅助按调用计费；第一次生成向量是一次性的开销 | 自动测试不花额度；用真接口先问你 |
| 新旧版并存 | 两个都叫 SoloLog，开始菜单里会有两个 | M3 切换后卸载旧版；两版的数据目录不同，互不影响 |
| macOS 不签名 | 第一次打开要确认；钥匙串可能再次询问 | 第 6 节第 9、11 条 |

## 9 不做的

- iOS 和其他移动端。
- 运行时插件系统；多人协作、账号。
- 应用内会自己多步行动的 AI（agent）：多步的工作交给外部工具，经 MCP 来做。
- 自动更新、签名公证、Linux。
- 同时打开多个内容仓库：数据目录已经按仓库分开，以后要做不用改结构。
- `[[双链]]` 语法：只用标准 Markdown 链接，保证 Hugo 能渲染。
- 发布时整个同步部署仓库：会删掉你手动放进去的文件。只删私有文章的旧文件。
- 修复 1.3 节的 19 处失效图片：可以单独做，不在重构范围里。

## 10 进度

| 项 | 状态 |
|---|---|
| 文档 | features.md、architecture.md、refactor-plan.md（2026-11-23）；第 3 节已确认 |
| M0 | 已完成（2026-11-23）：Marko 接入的改动提交为 `9de0f16`，打标签 `v0.1.0-tauri`，建分支 `refactor`；`.sololog-paths.json` 恢复成空路径，`.tmp-marko-browser-fixture/` 已删除。验证：`cargo test` 5 个通过；`vue-tsc`、`vite build` 通过；NSIS 安装包能打出来（7.0MB）。打包时旧版正从 `src-tauri/target/…/release/sololog-desktop.exe` 运行，文件被占用，所以改在临时目录里构建。`main` 和标签都还没推送到 GitHub |
| M1～M6 | 未开始 |
