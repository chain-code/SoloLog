# 架构

本文件定义 SoloLog **怎么做**：技术栈、进程与分层、数据归属、接口、目录、测试。**做什么**以 [features.md](features.md) 为准（功能编号如 `E-3` 都指它）；重构的顺序和进度见 [refactor-plan.md](refactor-plan.md)。

使用规则：

1. 改动分层、数据归属、接口、目录时，**先改本文件**再改代码；代码和本文件不一致时以本文件为准。
2. 新功能先在 features.md 编号，再在本文件第 10 节落位到模块，然后才写代码。
3. 只写现在的做法，不记历史。重构期间旧版的做法只写在 refactor-plan.md 里。
4. 标「〔待验证：Mx〕」的是还没在代码里证实的做法：到那个里程碑实际做一遍，按结果改写这里，去掉标记。

---

## 0 技术栈与总则

### 0.1 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 外壳 | Electron（开工时的最新稳定版，锁定版本） | 一个窗口；主进程、界面进程、索引 worker |
| 语言 | TypeScript，ESM | 全仓库 `"type": "module"`。`core`、`mcp` 的代码要能直接被 Node 运行：相对导入写全 `.ts` 后缀，只用可剥离的语法（开 `erasableSyntaxOnly`，不用 `enum`、`namespace`、参数属性） |
| Node | 开发用 Node 24 LTS；安装后的应用用 Electron 自带的 Node | 安装版不需要另装 Node，MCP 也一样（第 8 节） |
| 仓库 | npm workspaces | `packages/core`、`app`、`mcp` 三个包，包名 `@sololog/core` 等；依赖版本锁定（`package-lock.json`） |
| 构建 | electron-vite（主进程、预加载、界面）；esbuild（MCP） | 开发模式下界面热更新、主进程改动自动重启（D-4） |
| 打包 | electron-builder | Windows NSIS；macOS dmg（arm64） |
| 界面 | Vue 3 + Vite + Pinia + Vue Router（hash 模式）+ Element Plus（组件库和图标）+ VueUse | 控件一律用 Element Plus，不自己画；把它的主题变量换成旧版的配色（1.7 节） |
| 编辑器 | Marko 2.0（`marko-editor`，里面是 Tiptap 3 / ProseMirror） | 打好的包放在本仓库 `vendor/`，固定版本（11.4 节） |
| 接口 | tRPC + electron-trpc | 主进程定义路由，界面按路由的类型调用；走 IPC，不开端口（第 4 节） |
| 校验 | zod | 命令的参数、设置文件、AI 的结构化输出 |
| front matter | `yaml`（Document 模型） | 改字段时保留注释、顺序、引号风格（3.2 节） |
| 全文索引 | MiniSearch + `Intl.Segmenter` | 纯 JS，不用原生模块（6.2 节） |
| AI | `@anthropic-ai/sdk`（官方 TS SDK）；向量服务用 Voyage 的官方 TS SDK `voyageai` | 只在主进程里调用，由应用注入 core（第 7 节） |
| MCP | `@modelcontextprotocol/server`（官方 TS SDK 的 v2；v1 的 `@modelcontextprotocol/sdk` 已经是维护线），标准输入输出 | 第 8 节 |
| 测试 | Vitest；端到端用 Playwright 的 Electron 支持 | 第 12 节 |
| 检查 | `vue-tsc`、ESLint（flat config）、dependency-cruiser | `npm run check` |
| 外部程序 | 本机的 `git`、Hugo、Typora、图片上传命令 | 都由主进程拉起（第 5 节） |

不用 SQLite：它是原生模块，要按 Electron 和 Node 各编一份（应用和 MCP 跑在不同的运行时里）。现在的规模（约 300 篇）纯 JS 足够；索引藏在接口后面（6.2 节），以后要换存储不影响上层。

### 0.2 总则

1. **文件是唯一的事实**（X-1）。文章、目录、私有标记、标签只存在内容仓库里；应用数据目录里的都是设置，或者可以重建的衍生数据。
2. **业务逻辑都在 `core`**。应用的主进程和 `mcp` 只是 `core` 的两个入口：负责装配、转接口、提供平台能力。`core` 里不出现 `electron`。
3. **界面碰不到 Node**。界面进程开沙箱和上下文隔离，只能通过预加载暴露的类型化接口调用主进程（第 4 节）；参数在主进程里用 zod 校验。
4. **依赖只朝一个方向**（1.6 节），用 dependency-cruiser 检查，循环依赖是错误。
5. **不开端口**。界面和内容资源都走自定义协议（3.6 节）。
6. **耗时的事都是任务**（5.1 节）。进度和日志由主进程推给界面，界面不轮询。
7. **写内容仓库只经 `core/vault`**。备份、发布写的是别的目录；这样文件监听才能认出哪些是自己的写入（3.5 节）。
8. **一个功能一个模块**。features.md 的每个编号都能在第 10 节找到归属模块；找不到的，要么补文档，要么别写代码。
9. **不自己造轮子**（0.3 节）。

### 0.3 用现成的库

通用的能力先找维护中的成熟库，有就直接用，不自己实现。只有业务规则和找不到合适库的才自己写，并在下面写明原因。新加一项能力前，先在这张表里找；表里没有的，先查有没有现成的库，再补进表里。

| 能力 | 用的库 | 在哪里 | 里程碑 |
|---|---|---|---|
| 界面控件：树、对话框、确认框、抽屉、表单、输入框、按钮、分段控件、提示、消息、骨架屏、进度条、空状态、下拉、标签输入、加载中 | Element Plus | renderer | M1 起 |
| 图标 | lucide（`lucide-vue-next`，和 Marko 同一个版本） | renderer | M1 起 |
| 组合式工具：媒体查询、窗口滚动、元素尺寸、深色、记住边栏状态 | VueUse | renderer | M1 起 |
| 快捷键 | tinykeys | `renderer/shell/commands.ts` | M1 |
| 界面和主进程之间的类型化调用、订阅 | tRPC + electron-trpc | `main/router.ts`、`main/ipc.ts`、`preload`、`renderer/api` | M1 |
| 日志、主进程没接住的异常、崩溃事件 | electron-log | `main/log.ts` | M1 |
| 窗口的大小、位置、最大化 | electron-window-state | `main/window.ts` | M1 |
| 原子写（含 Windows 上文件被占用时的重试） | atomically | `core/util/fsx.ts` | M1 |
| 跨进程的文件锁（应用和外部工具同时写同一个仓库） | proper-lockfile | `core/util/vaultLock.ts` | M5 |
| 路径包含判断 | is-path-inside | `core/vault/paths.ts` | M1 |
| 文件类型 | mime | `core/vault/paths.ts` | M1 |
| 相对地址的解析 | 浏览器标准的 `URL` | `renderer/features/reader/vaultPaths.ts` | M1 |
| 正文编辑器上的插件（标题的 id、本文锚点的单击）、AI 写作的选区 | ProseMirror 的插件和装饰（经 `@tiptap/pm`，和 Marko 用同一份）、Marko 自己的命令 | `renderer/features/reader/readerPlugin.ts`、`renderer/shell/editorSelection.ts` | Marko 2.0 |
| 选中文字后浮出的 AI 写作菜单（A-4） | Tiptap 的 BubbleMenu（`@tiptap/vue-3/menus` 的组件、`@tiptap/extension-bubble-menu` 的插件，Floating UI 定位） | `renderer/features/assistant/AssistBubble.vue` | Marko 2.0 |
| 读写 YAML（保留格式） | yaml | `core/vault/frontMatter.ts` | M1 |
| 文件监听 | chokidar | `core/vault/watcher.ts` | M2 |
| 文件名里的非法字符、Windows 的保留名 | filenamify，再加通用规则 5 自己的几条 | `core/contract/names.ts` | M2 |
| 显示保存冲突的差异（E-6） | jsdiff 生成、diff2html 并排显示 | `renderer/features/editor/ConflictDialog.vue` | M2 |
| 日期格式 | dayjs | core、renderer | M2 |
| 拉起命令、逐行读输出、取消 | execa | `core/jobs/process.ts` | M3 |
| 设置里的命令行字符串切分 | string-argv | `core/jobs/process.ts` | M3 |
| 结束命令连同它的子进程 | execa 的 `killDescendants`（Windows 上 `taskkill /T /F`，macOS 上整个进程组，先 SIGTERM、3 秒后强行结束，`forceKillAfterDelay`） | `core/jobs/process.ts` | M3 |
| 日志里的文件大小 | pretty-bytes | `core/backup/backup.ts` | M3 |
| 同一个文件的读改写排队 | p-limit（每个文件一个 `pLimit(1)`） | `core/util/locks.ts` | M2 |
| macOS 上从访达启动时补全 PATH | fix-path | `main/index.ts` | M3 |
| 按 PATH 找程序（Windows 上补 .exe、.cmd） | which | `core/jobs/process.ts` | M2 |
| 限制同时读的文件数 | p-limit | `core/vault/tree.ts` | M1 |
| git 的查询（status、diff、冲突文件） | simple-git | `core/git/*` | M3 |
| CSV（`hugo list drafts` 的输出） | csv-parse | `core/publish/privateCheck.ts` | M3 |
| 复制目录 | Node 的 `fs.cp` | `core/backup/backup.ts` | M3 |
| 显示 git 的差异 | diff2html | renderer | M3 |
| Markdown 解析（切片段、找链接） | markdown-it | `core/index/chunk.ts` | M4 |
| 全文索引、快速打开 | MiniSearch | `core/index/service.ts` | M4 |
| 快速打开、命令面板的下拉和键盘操作 | Element Plus 的 ElAutocomplete | `renderer/features/search/QuickOpen.vue`、`renderer/shell/CommandPalette.vue` | M4 |
| MCP 服务（工具登记、参数校验、标准输入输出、新旧两版协议的开场） | `@modelcontextprotocol/server` 的 `McpServer`、`serveStdio` | `packages/mcp` | M5 |
| 模型 | `@anthropic-ai/sdk` | `core/ai/client.ts` | M6 |
| 向量服务 | `voyageai`（Voyage 的官方 TS SDK） | `core/ai/embed.ts` | M6 |
| AI 改写前后的差异 | jsdiff（`diff`） | renderer | M6 |

自己写的，都是业务规则或者没有合适的库：

| 自己写的 | 原因 |
|---|---|
| Hugo Book 目录树的规则：排序、特殊目录、空目录、私有、默认展开、过滤时上层目录匹配就留下下面的全部（`core/vault/tree.ts`、`renderer/features/library/treeUtils.ts`） | 业务规则；展开收起、过滤、键盘操作交给 ElTree |
| 路径规则：拒绝 `..`、盘符、备用数据流，按真实路径判断在不在 `docs/` 里（`core/vault/paths.ts`） | 安全规则（通用规则 4），判断「在不在里面」用 is-path-inside |
| front matter 的拆分；YAML 解析失败时按旧版的按行读法取标题（`core/vault/frontMatter.ts`） | 拆分只是一个正则；按行读法是和旧版兼容的规则。gray-matter 用的是 js-yaml，写回时不保留格式 |
| 设置文件的容错：每项坏了各自回默认值、整个文件坏了另存一份（`core/settings/store.ts`） | 业务规则，用 zod 的 `.catch` 实现；读写用 atomically。electron-store 只能整个清空，core 也不能依赖 Electron |
| 导入旧版设置（`core/settings/legacy.ts`） | 旧版的文件格式 |
| `app://` 协议的路由：界面文件和 `/vault/` 内容资源在同一个源下（`main/protocol.ts`） | 3.6 节的原因；electron-serve 只能把整个协议交给一个目录，放不下 `/vault/` |
| 命令登记（`renderer/shell/commands.ts`） | S-5、U-2 要求按钮、菜单、快捷键、命令面板共用一份；按键的解析交给 tinykeys |
| Marko 正文的地址换算（`renderer/features/reader/vaultPaths.ts`） | 3.6 节的约定；解析交给 `URL` |
| 去 BOM、判断普通对象、`fs.stat` 的包装 | 一两行，不值得加依赖 |

---

## 1 进程与包

### 1.1 进程

```
┌─────────────────────────── 应用（Electron） ───────────────────────────┐
│  界面进程（Vue，沙箱）                                                   │
│     │  tRPC（electron-trpc：预加载暴露的通道，走 IPC）                   │
│     ▼                                                                   │
│  主进程：窗口、菜单、IPC、app:// 协议、密钥、回收站、文件选择、日志         │
│     │  直接调用                                                         │
│     ▼                                                                   │
│  core ─── 索引 worker（worker_threads：全文索引）                        │
│     │  拉起子进程                                                       │
│     ▼                                                                   │
│  git、hugo、Typora、图片上传命令                                         │
└─────────────────────────────────────────────────────────────────────────┘
┌──── MCP（外部工具拉起：应用的程序 + ELECTRON_RUN_AS_NODE=1，第 8 节） ────┐
│  mcp ─── core（同一进程；全文索引在 worker 线程里，没有 AI）             │
└─────────────────────────────────────────────────────────────────────────┘
     两边读写同一个内容仓库，靠版本号（3.3 节）和文件监听（3.5 节）协调
```

- 主进程不做重计算：建全文索引、载入索引缓存都在索引 worker 里，主进程只转发请求。向量的相似度在主进程里算（几千个片段几毫秒，6.4 节）。读写文件、拉起命令、调 AI 都是异步 IO，留在主进程。
- MCP 是独立进程，不依赖应用开着，和应用之间不直接通信。

### 1.2 三个包

| 包 | 职责 | 运行在哪 |
|---|---|---|
| `@sololog/core` | 全部业务：设置、内容仓库的读写和监听、索引与搜索、任务、上传、发布、备份、AI。子路径 `@sololog/core/contract` 只放纯代码（类型、命令参数的 zod schema、错误码、文件名规则），界面只能引用这个子路径 | 应用的主进程和索引 worker；MCP 进程 |
| `@sololog/app` | Electron 应用：主进程（装配 core、窗口、命令的路由、协议、平台能力）、预加载、界面 | 桌面 |
| `@sololog/mcp` | MCP 服务：把 core 的几项服务包成 MCP 工具 | 外部工具拉起的进程 |

### 1.3 core 的模块

```
packages/core/src/
├── contract/               纯代码，不引用 Node 和 core 的其他目录
│   ├── commands.ts         命令参数的 zod schema（4.2 节）；命令本身是主进程 tRPC 路由里的过程
│   ├── errors.ts           错误码、AppError
│   ├── vault.ts            目录树节点、文章、属性、改动的类型
│   ├── jobs.ts             任务、阶段、日志的类型
│   ├── search.ts、ai.ts、settings.ts
│   └── names.ts            文件名整理（通用规则 5）；界面预览文件名也用它
├── context.ts              装配：createCore({ dataDir, platform, mode, searchIndex?, cipher?, ai? })，应用和 MCP 各调一次；
│                           全文索引、密钥的加解密、AI 服务由调用方注入（AI 见 7.1 节）
├── platform.ts             平台能力的接口：SecretStore、Trash、ExternalOpener（实现由装配时传入）
├── settings/
│   ├── dataDir.ts          应用数据目录的位置（2.3 节），应用和 MCP 共用
│   ├── store.ts            settings.json 读写、默认值、校验（C-1～C-8）
│   ├── legacy.ts           导入旧版设置（C-6）
│   ├── state.ts            每个仓库的状态：上次打开、最近打开（R-9、S-2）
│   └── secrets.ts          密钥的存取（secrets.json；加解密由装配方给，7.6 节）
├── vault/
│   ├── paths.ts            路径规则、真实位置、文件类型白名单（通用规则 4、K-4，3.1 节）
│   ├── frontMatter.ts      拆分、读字段、只改一个字段、补默认（E-3、E-7、X-2，3.2 节）
│   ├── tree.ts             目录树：扫描、标题、排序、特殊目录、空目录、私有；常驻内存、按变化更新（L-1～L-6、L-13，3.4 节）
│   ├── docs.ts             文章、首页、目录页：读、保存、改属性、新建、重命名、移动、删除（L-7～L-10、E-3、E-6～E-9、E-12，3.3 节）
│   ├── sections.ts         目录：新建、重命名、移动、删除、属性、删除前的统计（L-11、L-12）
│   ├── assets.ts           插入图片的三种策略、读资源（E-10、R-2、C-3）
│   ├── template.ts         文章模板（C-2）
│   ├── inbox.ts            收集箱目录：不存在时建好、目录页私有（C-5）
│   └── watcher.ts          监听、合并、识别自己的写入（K-3，3.5 节）
├── index/
│   ├── chunk.ts            按标题切片段（6.1 节）；同一次解析取出链接（S-4）
│   ├── tokenize.ts         中英文切词（6.2 节）
│   ├── vectors.ts          向量的存储、增量、相似度（S-7、A-8，6.4 节）
│   ├── service.ts          SearchIndex 接口和进程内实现：全文索引、快速打开、标签、链接、缓存、增量更新（S-1～S-4）
│   └── worker.ts           在 worker 线程里跑 service（应用用；MCP 直接用 service）
├── jobs/
│   ├── runner.ts           任务的登记、阶段、日志、互斥、取消、只留 30 个（J-1～J-6，5.1 节）
│   └── process.ts          拉起命令、逐行日志、PATH 补全、结束进程树（J-3、J-4、P-7，5.2 节）
├── git/
│   ├── upload.ts           一键上传、冲突（P-1、P-2）
│   └── changes.ts          未上传的改动、差异（P-3）
├── publish/
│   ├── deploy.ts           一键发布（P-4）
│   └── privateCheck.ts     私有检查、删除旧文件（P-5，5.4 节）
├── backup/backup.ts        一键备份（P-6）
├── typora.ts               找 Typora、打开（E-11）
├── ai/
│   ├── index.ts            入口 @sololog/core/ai：只导出 AiService，应用的主进程从这里引入、注入 createCore（7.1 节）
│   ├── backend.ts          createCore 用的 AI 服务的接口（AiBackend、AiFactory）；不注入时的 unavailableAi
│   ├── client.ts           Anthropic 请求：流式、停止、错误翻译、拒绝的处理、用量（7.1 节）
│   ├── embed.ts            向量服务请求、分批（7.5 节）
│   ├── retrieve.ts         混合检索、语义搜索（RRF；S-7、A-2，6.5 节）
│   ├── conversations.ts    对话记录、存助手消息的规则、出处、存为文章的 Markdown（A-6、A-11，7.4 节）
│   ├── service.ts          AiService：问答、写作辅助、整理建议、测试密钥、生成向量的任务、后台补向量、退出时收尾（7.1～7.3、6.4 节）
│   └── prompts.ts          各流程的系统提示词（写成常量：core 也由 Node 直接运行）
└── util/                   原子写（atomically 的封装）、哈希、换行符、内容仓库的跨进程写锁（vaultLock.ts，3.3 节）
```

分层规则：

- `contract` 不引用任何别的代码，只用 zod 和 filenamify（文件名整理，界面也要用）。
- 模块之间只向下引用：`ai → index → vault → settings → util`；`git`、`publish`、`backup` → `jobs` → `util`，它们取路径经 `settings`，取私有文章经 `vault`。`index` 不引用 `ai`：向量由 `ai/embed` 算好交给 `index/vectors` 存，查询向量也由 `ai/retrieve` 算好再交给 `index`。
- 只有 `ai/` 联网；只有 `jobs/process.ts` 和 `typora.ts` 拉起子进程。
- 平台能力（密钥、回收站、打开外链）只经 `platform.ts` 的接口。

### 1.4 app 的模块

```
packages/app/
├── electron.vite.config.ts     主进程、预加载、界面三份构建；界面的开发服务器只监听本机
├── electron-builder.yml        打包（11.3 节）
├── build/                      图标（沿用旧版 src-tauri/icons/ 里的）
└── src/
    ├── main/
    │   ├── index.ts            入口：单实例、数据目录、注册协议、装配 core（注入索引 worker、safeStorage、AiService）、建窗口（D-2、D-3、C-6）
    │   ├── window.ts           窗口：标题栏和工具栏合一（1.7 节）、大小位置记忆（electron-window-state）、关闭前确认、拦截导航、外链交给系统浏览器（D-2、E-4、R-5）
    │   ├── menu.ts             macOS 的应用菜单、Windows 去掉菜单栏；原生右键菜单（L-8、L-11）
    │   ├── router.ts           命令：tRPC 路由，参数按 contract 的 schema 校验，业务交给 core；事件是它的订阅（4.2、4.3 节）
    │   ├── ipc.ts              用 electron-trpc 把路由挂到 IPC 上：校验发送方、意外的错误记日志（4.1 节）
    │   ├── protocol.ts         app:// 协议：界面文件、/vault/ 下的内容资源；开发模式的转接（3.6 节）
    │   ├── platform.ts         路由用的平台能力的 Electron 实现：系统文件夹选择器（C-1、K-2）、shell.openExternal、shell.trashItem、
    │   │                       原生右键菜单、MCP 的命令（C-8）；交给 core 的 secretCipher（safeStorage，7.6 节）
    │   └── log.ts              日志：electron-log（D-5）
    ├── preload/index.ts        exposeElectronTRPC() 和平台名；不含业务
    └── renderer/
        ├── index.html、main.ts、App.vue
        ├── api/                tRPC 客户端（electron-trpc 的 ipcLink）：类型来自主进程路由的 AppRouter（只引类型）；取错误码、出错的设置项
        ├── shell/              外壳：布局、顶栏、左右侧栏的页签、消息、命令登记与命令面板、快捷键、导航（U-1～U-6、S-5、R-9）；
        │                       几个功能共用的动作：打开文章并滚到小节（openAtSection）、文库的结构操作（useLibraryActions）、
        │                       编辑器的选区（editorSelection，A-4）
        ├── features/
        │   ├── onboarding/     首次使用（K-2）
        │   ├── library/        文库：目录树、过滤、拖拽、右键、新建/重命名/移动/删除、目录属性（L-*）
        │   ├── reader/         阅读：Marko 正文、大纲、进度、链接与锚点、首页、特殊页、页脚（R-*）
        │   ├── editor/         编辑：模式、保存、重置、冲突、属性、私有、标签、插入图片、Typora（E-*）
        │   ├── search/         全文、语义、快速打开、标签、链接（S-1～S-4、S-7）
        │   ├── capture/        快速记录（S-6）
        │   ├── jobs/           任务面板、状态、未上传的改动、私有检查的结果（J-*、P-*）
        │   ├── assistant/      AI 助手、引用、写作辅助（浮出的菜单、差异窗口）、整理建议、存为文章（A-*）
        │   └── settings/       设置窗口各页（C-*、A-1）
        ├── components/         多个功能共用、Element Plus 里没有的：差异视图（diff2html、jsdiff 的封装；textPatch 生成两段文字的补丁，
        │                       中文的名字原样写进补丁）、日志视图
        ├── stores/             Pinia：vault（目录树、展开状态）、doc（当前文章、正文、未保存、版本号、模式）、jobs、ui（消息、对话框、抽屉）
        └── styles/             tokens.css（颜色、字号、间距的变量）、element.css（把 Element Plus 的主题变量换成 tokens）、base.css
```

界面的规则：

- `features/` 之间不互相引用（dependency-cruiser 的规则 `features-isolated` 检查）。一个功能要触发另一个功能的事，经命令登记（`shell/commands.ts`）或共用的 store；几个功能都要用的动作放在 `shell/`。
- 只有 `api/` 连主进程；组件和 store 只调 `api/`。
- 控件一律用 Element Plus（0.3 节），不自己写控件和它们的样式；外观靠 `element.css` 换主题变量。
- 每个操作登记成一个命令：`{ id, title, keys?, when() → 可用 | 不可用的原因, run() }`，`keys` 是 tinykeys 的写法（`$mod+KeyS`）。顶栏按钮、菜单、快捷键、命令面板都执行登记的命令，可用条件和鼠标提示的原因都来自这里（S-5、U-2）。
- 导航用 Vue Router 的 hash 模式：`#/?doc=<文章路径>&anchor=<锚点>`，首页是 `#/`。后退、前进就是路由的后退、前进（R-9）。
- 「当前有未保存修改」的确认（通用规则 3）由 `stores/doc.ts` 的 `confirmDiscard()` 统一做，各功能调用它。

### 1.5 mcp 的模块

```
packages/mcp/src/
├── main.ts         入口：解析参数（--vault、--read-only、--dev）、装配 core（mode: 'mcp'）、起标准输入输出服务，
│                   标准输入关了就收尾退出（M-1、M-4，第 8 节）
├── args.ts         命令行参数
├── server.ts       McpServer：按只读与否登记工具（M-4）
└── tools.ts        六个工具：参数 schema、调 core、把结果写成给模型看的文本（M-2、M-3，4.4 节）
```

### 1.6 允许的依赖方向

```
              ┌──────────────────┐
              │  core/contract   │  ← 只用 zod
              └────────▲─────────┘
       ┌───────────────┼─────────────────┐
┌──────┴─────┐  ┌──────┴──────┐   ┌──────┴─────┐
│  renderer  │  │ core（其余）│   │  preload   │
└────────────┘  └──────▲──────┘   └────────────┘
                  ┌────┴────┐
            ┌─────┴──┐  ┌───┴───┐
            │  main  │  │  mcp  │
            └────────┘  └───────┘
```

| 从 | 可以引用 | 不可以引用 |
|---|---|---|
| `core/contract` | zod、filenamify | 其余一切 |
| `core` 其余 | `contract`、Node 内置、0.3 节里 core 用的库 | `electron`、`app`、`mcp` |
| `app/main` | `core`（含 `@sololog/core/ai`）、`electron`、tRPC 的服务端、electron-trpc、electron-log、electron-window-state | `renderer` 的源码 |
| `app/preload` | `contract`（只引类型）、`electron` 的 contextBridge、electron-trpc 的预加载部分 | `core` 其余、Node 内置 |
| `app/renderer` | `contract`、主进程路由的类型（`import type { AppRouter }`）、Vue 生态、Element Plus、VueUse、tinykeys、tRPC 的客户端、`marko-editor`、Tiptap（`@tiptap/core`、`@tiptap/pm`、`@tiptap/vue-3`、`@tiptap/extension-bubble-menu`，和 Marko 同一份，11.4 节） | `core` 其余、主进程的代码、`electron`、Node 内置 |
| `mcp` | `core`、MCP SDK | `electron`、`app`、`@sololog/core/ai` |

`core` 的 `package.json` 用 `exports` 分出三个入口：`.`（装配和服务）、`./contract`（界面用的纯代码）、`./ai`（AiService，只有应用的主进程引入）。core 里 `ai/` 以外的代码只能引 AI 服务的类型（dependency-cruiser 的规则 `ai-service-injected`），MCP 的打包脚本也检查单文件里没有 AI 的 SDK。

界面引主进程路由只为了 tRPC 的类型推断，构建后不留任何代码；dependency-cruiser 的规则 `renderer-not-main` 只放行 `import type`。因此界面的类型检查（`tsconfig.web.json`）会顺带检查路由用到的主进程和 core 的代码，要带上 Node 的类型。

### 1.7 界面规范

- 风格：现代的 macOS 风格（U-1），简洁、留白多。布局按 U-1、U-2：左边栏占满整个高度；右边是工具栏，下面是正文和右边栏。窄窗口（宽度 < 900px）时左右边栏变成浮在正文上的抽屉（U-5）。
- 窗口：标题栏和工具栏合一（`main/window.ts`）。
  - macOS：`titleBarStyle: 'hiddenInset'`，红绿灯按钮在左边栏左上角（`trafficLightPosition`）；`vibrancy: 'sidebar'` 让左边栏半透明，界面里左边栏的背景是透明的。
  - Windows：`titleBarStyle: 'hidden'` 加 `titleBarOverlay`，最小化、最大化、关闭按钮画在工具栏右端，颜色随浅色、深色改。
  - 工具栏的空白处能拖动窗口（`-webkit-app-region: drag`），按钮、输入框设成 `no-drag`。
- 颜色用 macOS 的系统色：`tokens.css` 定义浅色、深色两套变量（窗口背景、边栏、工具栏、分隔线、文字、次要文字、强调色、悬停、选中，加成功、警告、危险三种状态色），`html.dark` 时用深色那套；深浅跟随系统（VueUse 的 `useDark`）。组件里不写死颜色、字号、圆角，只用这些变量。Element Plus 的主题变量（`--el-color-primary` 等）在 `element.css` 里指向它们，深色另外载入它自带的 `dark/css-vars.css`。Marko 的正文主题跟着切（`solo` / `dark`）。
- 字体用系统的：`-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", sans-serif`。界面文字 13px，正文字号由 Marko 定。
- 图标用 lucide（`lucide-vue-next`，和 Marko 用同一个版本，不多占体积）：线条风格接近 macOS 的 SF Symbols。
- 文字全部中文（X-4）：Element Plus 用 `ElConfigProvider` 设成中文。
- 不可用的按钮是灰的，鼠标移上去显示原因（来自命令登记）：`ElTooltip` 套在按钮外面的 `span` 上，因为禁用的按钮收不到鼠标事件。菜单里的项（下拉菜单、浮出的 AI 写作菜单）用原生的 `title`：浮出菜单点了动作、换了选区就收起，按钮被拿出页面，`ElTooltip` 收不到鼠标移开，提示会留在原处。
- 危险操作的确认用 `ElMessageBox`，确认按钮用危险色，默认焦点在「取消」（U-4）。
- 右键菜单用系统原生菜单（主进程 `Menu.popup`，命令 `menu.popup`）；对话框、下拉、提示、页签、树、表单、抽屉用 Element Plus。
- 正文的样式由 Marko 提供，外壳只定正文区的宽度（最多 760px，居中）和边距。

---

## 2 数据：存在哪、谁是唯一来源

### 2.1 一览

| 数据 | 主人 | 存在哪 | 进 git |
|---|---|---|---|
| 文章、目录页、首页 | 内容仓库 | `<仓库>/docs/**/*.md`、`<仓库>/_index.md` | 是（内容仓库） |
| 标题、排序、日期、摘要、标签、私有 | 内容仓库 | 各文件的 front matter（2.2 节） | 是 |
| 存入仓库的图片 | 内容仓库 | 文章所在目录下的图片目录（默认 `assets/`，C-3） | 是 |
| 设置 | 每台电脑 | `<数据目录>/settings.json`（2.4 节） | — |
| 密钥 | 每台电脑 | `<数据目录>/secrets.json`：safeStorage 加密后的值（7.6 节） | — |
| 窗口大小和位置 | 每台电脑 | `<数据目录>/window-state.json`（electron-window-state 写） | — |
| 每个仓库的状态：上次打开、最近打开 | 每台电脑 | `<数据目录>/vaults/<仓库 ID>/state.json` | — |
| 全文索引缓存 | 每台电脑，只由应用写 | `vaults/<仓库 ID>/fulltext.json`；删掉会自动重建 | — |
| 向量 | 每台电脑 | `vaults/<仓库 ID>/vectors/`：`chunks.json`（片段的路径、标题、哈希、位置）、`vectors.f32`（连续的 float32）；删掉要重新生成 | — |
| 对话记录 | 每台电脑 | `vaults/<仓库 ID>/conversations/<对话 ID>.json`（7.4 节） | — |
| 任务记录 | 主进程内存 | 最近 30 个，应用退出就没了（J-6） | — |
| 日志 | 每台电脑 | `<数据目录>/logs/main.log`；超过 5MB 时 electron-log 把它改名为 `main.old.log`，只留这一份（D-5） | — |
| Chromium 的数据 | Electron | `<数据目录>/chromium/` | — |
| 旧版设置 | 旧版 | Windows `%APPDATA%\com.chaincode.sololog\.sololog-paths.json`；macOS `~/Library/Application Support/com.chaincode.sololog/.sololog-paths.json`；只读，导入一次（C-6） | — |

`<仓库 ID>`：内容仓库的真实路径（Windows 上转成小写）的 sha256 前 12 位。换了内容仓库，各自的索引、向量、对话互不影响。

原则：**内容仓库里只放 Hugo 认识的东西**（通用规则 2）；应用的状态、缓存、记录一律放在数据目录。

### 2.2 内容仓库里的约定

front matter 里应用会写的字段：

| 字段 | 谁写 | 用在哪 |
|---|---|---|
| `title` | 新建（模板）、属性（E-7、L-12）、MCP | 目录树、搜索、引用里的标题 |
| `weight` | 新建（模板）、属性 | 排序（L-2） |
| `date` | 属性、快速记录、存为文章 | 格式 `YYYY-MM-DD HH:mm:ss`，和仓库里现有的写法一样 |
| `description` | 属性、整理建议 | 摘要 |
| `tags` | 属性、整理建议、MCP | 标签（S-3）；YAML 列表，没有标签时删掉这个字段 |
| `draft` | 私有开关（E-8）、新建时的默认值（通用规则 8） | 私有；只写 `draft: true`，公开时删掉这一行 |
| `bookFlatSection`、`bookCollapseSection` | 目录属性（L-12） | 默认展开（L-3）、Book 主题的折叠 |

- 只读不写的：`special`（特殊目录，L-5）。其余字段原样保留。
- 目录：应用新建的目录都带目录页，目录页只写 `title`、`weight`。
- 收集箱：`docs/<收集箱>/`，目录页 `draft: true`（C-5）。
- 图片：「存入仓库」时写到 `<文章所在目录>/<图片目录>/<文章文件名>-<时间戳>.<扩展名>`，正文写相对路径。博客上能不能显示取决于 Hugo 的配置〔待验证：M3，Mac〕。

### 2.3 应用数据目录

| 平台 | 位置 |
|---|---|
| Windows | `%APPDATA%\SoloLog` |
| macOS | `~/Library/Application Support/SoloLog` |
| 开发模式 | 同上，目录名换成 `SoloLog-dev` |

- 位置由 `core/settings/dataDir.ts` 算出。主进程启动时（ready 之前）用 `app.setPath('userData', …)` 设成它，并把 `sessionData` 设到它下面的 `chromium/`；MCP 用同一个函数找设置文件。
- 开发模式和安装版的设置、索引分开。开发时内容仓库指向副本（refactor-plan.md 第 4 节）。
- 这里的 JSON 文件都原子写（3.3 节）。

### 2.4 设置文件

```jsonc
{
  "version": 1,
  "vaultPath": "C:\\Users\\…\\document",        // 内容仓库（K-1、C-1）
  "deployRepoPath": "",                          // 部署仓库
  "hugoProjectPath": "",                         // Hugo 工程
  "backupRootPath": "",                          // 备份目录
  "buildCommand": "hugo",                        // C-4
  "articleTemplate": "---\ntitle: \"{{title}}\"\n…",   // C-2
  "image": { "policy": "repo", "dir": "assets", "uploadCommand": "" },   // C-3：repo / command / inline
  "inboxDir": "收集箱",                           // C-5
  "vaultName": "Soulmate",                       // C-7
  "ai": {
    "model": "claude-opus-5-5",
    "embedModel": "voyage-4-large",
    "embedBaseUrl": "https://ai.mongodb.com/v1",
    "excludePrivate": false                      // A-9
  },
  "legacyImported": true                         // C-6 只导入一次
}
```

- 读的时候用 zod 校验，缺的项用默认值，认不出的项丢掉；`version` 留给以后改格式。
- 只有主进程写（`settings.save`）；MCP 只读。

---

## 3 内容仓库的读写

### 3.1 路径与真实位置（K-4）

- 接口里的路径都相对 `docs/`，用 `/` 分隔；首页是空串 `""`。协议地址里用相对仓库根目录的写法（`/vault/docs/…`），见 3.6 节。
- 检查规则：
  1. `\` 换成 `/`，去掉开头的 `/`；按 `/` 切开，有空段、`.`、`..` 就拒绝（通用规则 4）。
  2. 拼出绝对路径后用 `fs.realpath` 求真实路径（解析符号链接），必须在 `docs/` 的真实路径里面；Windows 上比较时不分大小写。
  3. 还不存在的文件（新建时）：对它的父目录求真实路径再判断。
  4. 读资源时按扩展名查白名单（K-4）；指向目录的拒绝。
  5. 写的时候（`writeVaultFile`）：目标所在目录的真实路径在 `docs/`（首页是仓库根目录）里；目标本身是符号链接时，它指向的地方也得在里面（原子写会顺着链接写过去）。图片目录建好后同样求一次真实路径。
  6. 目录路径不是 `""`、真实位置却就是 `docs/` 本身（指回 docs 的链接）时拒绝，免得把整个 docs 当成子目录去删、去移。
  7. 首页 `_index.md` 是链接时，真实位置也得在仓库里。
- 旧版 Rust 的 5 个测试（类型白名单、拒绝任意扩展名、读嵌套目录里的图片、拒绝 `..` 和目录、拒绝链接到 `docs/` 外面）改写到 `core/test/vault/paths.test.ts`。

### 3.2 front matter（E-3、E-7、X-2）

- 拆分（`vault/frontMatterEdit.ts` 的 `splitFile`，读和写都用这一个）：文件开头的 `---` 行，到下一个单独成行的 `---` 为止（允许 `\r\n`，和旧版一样；两行 `---` 紧挨着也算空的 front matter）；没有就是没有 front matter。分隔的 `---` 行原样留着，拆开再拼回去逐字节不变。
- 读字段：用 `yaml` 解析成 Document，取 2.2 节的字段；字段名转成小写再取，和 Hugo 一样不分大小写（`Draft` 就是 `draft`）。解析失败时当作没有字段，正文照常显示，属性面板提示「front matter 格式有误」，改属性的操作不可用。
- 改字段：用 `yaml` 解析出每个字段在原文里的位置，只替换那一段文字（值的写法按原来的引号风格）；删字段删掉它那几行；新字段加在最后。其余字段、注释（如模板里的 `# bookToc: true`）、顺序、换行一字不动。没有整个转回文本：`yaml` 的 Document 转回文本时会动到没改的地方。
  - 新值的文字交给 `yaml` 按「映射里的值」输出（建一个只有这个字段的 Document 再转成文字），要不要加引号、怎么转义由它决定：`中文: 标题`、`a #b`、`123` 都会加引号；流式列表里的 `Go,Rust`、`x[1]` 也会。多行的文字强制用双引号写成一行（`\n` 转义），改字段时只动这一行，也不会混进别的换行符。
  - 找字段时字段名不分大小写；值的后面紧跟注释（`title: # 待写`）时补一个空格隔开。
  - 空的 front matter（两行 `---` 紧挨着）加了字段以后，拼回文件时在结尾的 `---` 前补换行。
  - 不改的写法：写成一行的 `{…}`、带 `...` 结束标记的，报 `bad_request`（属性面板提示先改成每个字段一行）。
  M2 用真实仓库副本的全部 295 个文件验证过：拆开再拼回逐字节不变；只改 `weight` 时差异只在那一行；把标题改成它现在的值时逐字节不变（`frontMatterEdit.test.ts`，设了 `SOLOLOG_TEST_VAULT` 才跑）。
- 补默认：没有 front matter 的文件，第一次保存或改属性时按模板（C-2）补上，和正文之间空一行（E-3）。
- 换行符：正文交给界面时统一成 `\n`；写回时换成原文件的换行符（按第一行的算，换行符混用的文件以第一行为准）。

### 3.3 保存：版本号、原子写（E-3、E-6、M-3）

- 版本号：文件全部字节的 sha256 前 16 位。`doc.read` 带回；`doc.save`、`doc.setProps`、MCP 的 `update_note` 必须带上。
- 保存正文：读出文件现在的内容 → 算版本号，和带来的不一样就返回 `conflict`（附现在的版本号）→ 用文件**现在的** front matter 拼上新正文（改属性和改正文互不覆盖）→ 原子写 → 返回新版本号。
- 冲突窗口的「用我的版本覆盖」（E-6）：界面带上 `details` 里的新版本号重新保存。
- 同一个文件的「读、核对版本号、写」排队（`withFileLock`，每个文件一个 p-limit(1)）：保存正文和改属性同时带着同一个版本号来时，后到的报 `conflict`，不会悄悄覆盖。界面这边也把对当前文章的保存、改属性排成一队，后一个用前一个写完后的版本号（`stores/doc.ts`）：改属性写完就在队列里更新版本号——等调用方拿到结果再更新的话，排在后面的保存已经开始了，用的还是旧版本号，会报一个不存在的冲突（M2 复核发现的）。改的是改的时候打开着的那篇；轮到它时已经换了文章，就不带版本号（目录页）或者重新读一次版本号（文章）。保存也一样：存的是点保存时打开着的那篇，排队期间换了文章就不存（换文章时已经问过「继续将丢失这些修改」）。
- 跨进程的写锁（M-5，M5 核查）：上面的排队只在一个进程里有效，应用和外部工具（MCP 是另一个进程）同时带着同一个版本号保存同一篇时，两边都会读到旧版本号、都写、都回成功，先写的那个的改动悄悄丢掉（核查用两个 MCP 进程复现过，40 轮里 40 轮）。所以「读、核对版本号、写」这类改动（保存、改属性、外部工具的一次改正文和属性、新建、重命名、移动、删除、目录的同类操作、快速记录）都拿着这个仓库的写锁做（`util/vaultLock.ts`）：进程内先排队，再用 proper-lockfile 拿跨进程的锁（建一个目录 `<锁的目录>/<仓库 ID>.lock`；拿着的时候每秒更新一次修改时间，进程崩溃、被强行结束留下的锁 4 秒后算失效）。锁的目录按用户的主目录算：Windows 是 `%USERPROFILE%\AppData\Local\SoloLog\locks`，macOS 是 `~/Library/Caches/SoloLog/locks`。不放在系统临时目录——macOS 上从图形界面启动的应用和终端里的 Claude Code 的 `TMPDIR` 可能不同，就锁不住了（M5 复核：两个进程的临时目录不同时 40 轮里 40 轮丢改动）；也不放在数据目录——开发版、安装版的数据目录不同，MCP 也不写数据目录。锁的目录建不了（只读、被同名文件占着）时记一条日志，退回只在本进程里排队，不让保存失败。插图片（可能要跑几秒的上传命令）、只读的统计不拿锁。拿不到锁（另一个进程 6 秒都没放开）报 `busy`。
- 新建文章：同名检查和写入都在锁里，标题、标签、私有、正文在内存里拼好一次写入（外部工具的 `create_note`）；同名已存在报 `conflict`，`details.path` 是已有的那篇。
- 原子写被强行结束（Windows 上 Claude Code 关标准输入 300 毫秒后结束 MCP 的进程树）会留下 `.xxx.sololog-tmp` 临时文件：上传时 `git add -- . ':(exclude,glob)**/*.sololog-tmp'` 不提交它，「未上传的改动」也不列它。
- 文件被删了以后保存（K-3）：按 core 记着的、最近一次读到的 front matter 重新创建（标题、私有、标签不丢），换行符照旧；重新创建后重读目录树推给界面（自己的写入不触发监听）。
- 首页、目录页、文章的区分（M5 核查）：按**真实**的文件名、不分大小写地判断。Windows、macOS 的文件系统不分大小写，路径写成 `收集箱/_INDEX.md` 打开的就是目录页，按给的字符串判断会被当成文章，外部工具就能改目录页（核查发现的高危）。给的路径和真实位置只差大小写时，交出去的路径换成真实的写法（和目录树、索引一致）。
- 只按 UTF-8 读写：文件不是合法的 UTF-8（UTF-16、GBK）时，保存、改属性报 `bad_request`，免得写坏。
- 重命名时目标已存在：只有两个路径只差大小写、而且是同一个文件（`stat` 的 `dev`、`ino` 相同，用 bigint 比：NTFS 的文件 ID 超过 2^53，普通数字会把不同的文件当成同一个）才放行，其余一律报 `conflict`。
- 原子写：用 atomically。先在同一个目录写临时文件，再改名覆盖原文件；改名遇到占用（Windows 上的 `EPERM`、`EBUSY` 等）时它自己重试，最多 7.5 秒。临时文件的名字由我们给（它的 `tmpCreate` 选项）：`.<文件名>.<随机串>.sololog-tmp`，以 `.` 开头，目录树不显示（L-1），文件监听按后缀忽略。
- 写完把「路径 → 新哈希」告诉 watcher（3.5 节），不触发外部改动的提示；写、改名、进回收站失败时收回这个记号（`forget`），免得以后真正的外部改动被当成自己的跳过。
- 正文按编辑器给的原样写，界面、core 都不另外规整（E-3）；「有未保存修改」直接比编辑器里的正文和载入时的（E-2）。Marko 2.0 没改过的地方原样输出（标题里的 `1.`、`3\.`、`\*` 都不变），只有改过的表格行按它的格式重写，见 11.4 节〔Marko 事项〕。

### 3.4 目录树（L-1～L-6、L-13）

- 打开仓库时扫描 `docs/`：跳过 `.` 开头的；文件只看 `.md`；每个 `.md` 只读开头 16KB 取 front matter（front matter 更长时接着读到结束）。
- 结果常驻主进程内存。watcher 报告变化时只重读变化的文件、重排受影响的那一层，再把整棵树随事件 `vault.changed` 推给界面。
- 节点：`{ key, type: 'section' | 'article', title, path, indexPath?, special?, weight?, flat?, private?, children? }`；排序按 L-2；空目录保留（L-6）。
- 〔待验证：M4〕3000 篇的副本上扫描不超过 1 秒（X-8）。

### 3.5 文件监听（K-3）

- 用 chokidar 监听 `<仓库>/docs`（它在 Windows、macOS 上用系统的递归监听），另外单独监听根目录的 `_index.md`。忽略 `.git/`、`.` 开头的文件和目录、`*.sololog-tmp`。
- 事件先攒着，停 300ms 后处理一次：对攒下的每个路径重新 `stat`、读内容算哈希，分成新增、修改、删除。遇到目录事件，或一次超过 200 个路径（如 `git pull`），整棵树重扫。
- 自己的写入：vault 每次写文件后记下「路径 → 新哈希」，处理事件时哈希相同的跳过。只靠哈希判断，不靠时间窗口。
- 路径要对得上：设置里的内容仓库路径存真实路径（`checkVault` 用 `fs.realpath`，大小写、Windows 的短文件名都换成实际的；启动时把以前存的规范一次），chokidar 报来的路径和写文件时记下的才一样。
- 一批一批按到达的顺序处理（重读的目录树不会乱序）；换了内容仓库以后，旧仓库还没处理完的批次不再推给界面。
- 处理完：更新目录树；推 `vault.changed` 给界面；把改动交给索引增量更新（6.2 节）。交给索引时按顺序交、但不等它做完：索引自己一个接一个处理，等它的话，启动时建索引的那几秒里外部改动的推送都会被拖住（M2 复核发现的）。界面按 K-3 决定重载当前文章还是弹冲突窗口。
- MCP 进程也用同一个 watcher，让它的索引跟上应用里的改动。

### 3.6 资源协议（R-2、X-3）

- 注册一个特权协议 `app`（standard、secure、supportFetchAPI、stream、codeCache），在 ready 之前登记。界面从 `app://sololog/index.html` 载入；codeCache 让 Marko、Mermaid、MathJax 这些大文件编译一次就缓存。
- 同一个协议下按路径分：
  - `/vault/<相对仓库根目录的路径>`：内容资源。按 3.1 节检查（只放行 `docs/` 下白名单里的类型）后用 `net.fetch` 读本机文件，Content-Type 用 mime 查到的类型；
  - 其余路径：界面的构建产物，同样用 `net.fetch` 读，Content-Type 由 Chromium 按扩展名给。
- 正文里的相对地址（Markdown 的图片、HTML 里的 `src`）：Marko 2.0 交给宿主解析（`host.resolveUrl`，不给就原样用；1.x 是按 `filePath` 用字符串拼接）。界面按文章在站内的路径 `/vault/docs/<文章路径>`（每段按 URL 规则编码）用标准的 `URL` 解析，得到 `/vault/docs/<目录>/<图片>`，由浏览器按页面的源解析，就落到这个协议上（`features/reader/vaultPaths.ts` 的 `resolveResourceUrl`；首页按 `/vault/_index.md` 解析）。文件名里不是转义的 `%`（`100%.png`）先写成 `%25`：协议按 `decodeURIComponent` 解码路径，裸的 `%` 会出错。协议只放行白名单里的图片（K-4），相对路径的视频、音频读不出来。旧版给的是 `/content/docs/…`，道理相同。挂在同一个源下，地址里不用带协议头；也因为这个，不用 electron-serve：它把整个协议交给一个目录，放不下 `/vault/`。
- 开发模式：界面来自 electron-vite 的开发服务器（`http://127.0.0.1:5173`），主进程用 `session.webRequest` 把 `http://127.0.0.1:5173/vault/*` 重定向到 `app://sololog/vault/*`。M1 验证过：开发模式下相对路径的图片能显示，改界面热更新，改主进程自动重启（`electron-vite dev --watch`）。开发服务器要写 `127.0.0.1`：写 `localhost` 时它在 Windows 上只监听 IPv6 的 `::1`，Electron 连不上。
- 外链图片（`http`、`https`）、`data:`、站内绝对路径原样，直接加载；CSP 放行（第 9 节）。
- 链接（R-5）：界面给 Marko `host.openLink`，Ctrl（macOS ⌘）+单击时拿到的是文中原样的地址（带锚点），按当前文章所在的目录解析成要打开的文章和锚点（`resolveDocHref`，带锚点的打开后定位到那个标题，R-9）。不给的话 Marko 按 1.x 的规则发事件，本地 Markdown 链接的锚点会被去掉。本文锚点（`#标题`）Marko 自己处理，界面在它之前拦下（11.4 节）。

---

## 4 接口

### 4.1 通用约定

- 界面和主进程之间用 tRPC：命令是主进程 `main/router.ts` 里的路由，electron-trpc 负责走 IPC。预加载只用 `exposeElectronTRPC()` 暴露它的收发通道，另外暴露平台名；界面用 tRPC 的客户端调用（`api.doc.read.query({ path })`），参数和返回值的类型来自路由（`import type { AppRouter }`）。命令参数的 schema 在 `core/contract/commands.ts`，界面的表单也拿它先校验。
- 主进程收到请求：
  1. 校验发送方（electron-trpc 的 `allow`）：只认窗口顶层的入口页 `app://sololog/index.html`（开发模式另认开发服务器上的入口页 `http://127.0.0.1:5173/`）。子框架、内容资源（`/vault/…`，比如仓库里的 SVG）都不行，报 `FORBIDDEN`，记一条警告；
  2. tRPC 用 schema 校验参数，不通过报 `BAD_REQUEST`；
  3. 调 core。出错时路由的 `errorFormatter` 把错误换成给界面的样子：`message` 是给人看的中文（参数不对时是「参数不对：字段：原因」），`data.appCode` 是下面的错误码，`data.details` 是 `AppError` 的 `details`。意外的错误（`internal`）记日志。
- 界面拿到的是 `TRPCClientError`：`api/` 的 `messageOf()`、`errorCode()`、`errorField()` 取文字、错误码和出错的设置项，界面按错误码分支处理。
- 错误码：

  | code | 含义 |
  |---|---|
  | `bad_request` | 参数不对、路径不合规、文件名整理后为空 |
  | `not_found` | 文件、目录、任务、对话不存在 |
  | `conflict` | 版本号对不上（`details.version` 是现在的版本号）；同名已存在 |
  | `busy` | 要用的仓库正被别的任务占用（`details.jobId`） |
  | `not_configured` | 缺设置（`details.setting`）或缺密钥 |
  | `command_not_found` | 找不到 git、构建命令、上传命令（`details.command`） |
  | `typora_missing` | 找不到 Typora |
  | `ai_error` | AI 服务出错、连不上、密钥无效 |
  | `ai_refused` | 被模型服务的安全策略拒绝 |
  | `cancelled` | 被取消 |
  | `internal` | 其他 |

- 长的操作：命令马上返回 ID（任务 ID、流 ID），过程由订阅推送（4.3 节）。
- 图片字节用 `Uint8Array` 传，单张最大 20MB。Electron 的 IPC 能原样传 `Uint8Array`，参数用 `z.instanceof(Uint8Array)` 校验，不用另加转换器（M2 的端到端测试验证过）。

### 4.2 命令

命令的名字是「模块.动作」，对应路由里的路径：`settings.get` 在界面里是 `api.settings.get.query()`。读的命令用 query，有改动或有副作用的（保存、弹文件夹选择器、打开外链）用 mutation。

| 命令 | 参数 → 返回 | 功能 |
|---|---|---|
| `app.info` | → 版本、平台、数据目录、是否开发模式 | D-1 |
| `settings.get` | → 设置（不含密钥）、各路径的检查结果 | C-1～C-8 |
| `settings.save` | 设置 → 检查结果；换了内容仓库时重新装配 vault 和索引 | C-1～C-5、C-7 |
| `settings.pickFolder` | `{ title }` → 路径或 null | C-1、K-2 |
| `settings.mcpCommand` | → 登记 MCP 用的程序、参数、环境变量，Claude Code 的一行命令，配置文件的写法，单文件在不在 | C-8、M-1 |
| `ai.status` | → 模型、各密钥填没填（不含密钥本身）、不能存密钥的原因、生成过的向量（模型、片段数）、向量模型换了没有、语义搜索能不能用、是否不读私有 | A-1、A-8、A-9、S-7 |
| `secrets.set`、`secrets.clear` | `{ name, value? }` | A-1 |
| `secrets.test` | `{ name }` → 成功或原因 | A-1 |
| `vault.status` | → 内容仓库能不能用、缺什么 | K-1、K-2 |
| `vault.tree` | → 目录树 | L-1～L-6、L-13 |
| `vault.tags` | → 知识库里已有的标签，用得多的在前 | E-9 |
| `doc.read` | `{ path }` → 正文、属性、版本号、种类（首页、文章、目录页、特殊页） | R-1、R-6、R-7、E-2 |
| `doc.save` | `{ path, body, version }` → 新版本号 | E-3、E-6、E-12 |
| `doc.setProps` | `{ path, patch, version }` → 新版本号、属性 | E-7～E-9 |
| `doc.create` | `{ section, name }` → 路径 | L-7 |
| `doc.rename` | `{ path, name }` → 新路径 | L-8 |
| `doc.move` | `{ path, section }` → 新路径 | L-9 |
| `doc.trash` | `{ path }` | L-10 |
| `section.create`、`section.rename`、`section.move`、`section.trash` | 同上，对目录 | L-11 |
| `section.stats` | `{ path }` → 文章数、子目录数（删除确认用） | L-11 |
| `section.setProps` | `{ path, patch, version? }` | L-12 |
| `asset.insert` | `{ doc, name, bytes }` → 正文里写的地址 | E-10 |
| `typora.open` | `{ path }` | E-11 |
| `shell.openExternal` | `{ url }`，只接受 http、https、mailto | R-5 |
| `menu.popup` | `{ items }` → 选中的项或 null | L-8、L-11 |
| `state.get`、`state.opened` | → 上次打开、最近打开 / `{ path }` | R-9、S-2 |
| `search.fulltext` | `{ q, limit }` → 按文章合并的结果（命中的小节、片段、高亮位置） | S-1 |
| `search.quickOpen` | `{ q }` → 文章列表 | S-2 |
| `search.semantic` | `{ q, limit }` → 结果（字面、语义合在一起，标出命中方式） | S-7 |
| `search.status` | → 索引是否建好、进度 | S-1 |
| `meta.tags`、`meta.byTag`、`meta.links` | → 标签及文章数 / `{ tag }` → 文章 / `{ path }` → 链入、链出 | S-3、S-4、E-9 |
| `capture.save` | `{ title?, body }` → 路径 | S-6 |
| `jobs.start` | `{ kind: upload / publish / backup / embed }` → 任务 ID；占用时 `busy` | J-1、J-2、P-1、P-4、P-6、A-8 |
| `jobs.get`、`jobs.list`、`jobs.cancel` | `{ id }` → 任务全量 / → 最近的任务 / `{ id }` | J-1、J-4、J-6 |
| `git.changes`、`git.diff` | → 未提交的改动 / `{ path }` → 差异 | P-3 |
| `publish.deleteStale` | `{ jobId, files }` → 删掉的文件；只认那个发布任务私有检查里「以前留下的」文件 | P-5 |
| `ai.ask` | `{ conversationId?, question, scope, docPath? }` → 流 ID、对话 ID | A-2、A-3 |
| `ai.assist` | `{ action, docPath, selection, before, after, instruction? }` → 流 ID | A-4 |
| `ai.stop` | `{ streamId }` | A-2、A-4 |
| `ai.organize` | `{ docPath }` → 四项建议 | A-5 |
| `ai.conversations`、`ai.conversation`、`ai.deleteConversation` | → 列表 / `{ id }` → 一个对话 / `{ id }` | A-11 |
| `ai.saveAsDoc` | `{ conversationId, turnId?, title, section? }` → 路径（不给目录就放进收集箱） | A-6 |

### 4.3 事件

事件是路由里的订阅（tRPC 的 subscription，用异步生成器写，electron-trpc 支持）。路由里写成「模块.on<事件>」：`vault.changed` 是 `vault.onChanged`，界面用 `api.vault.onChanged.subscribe(undefined, { onData })` 收。第一个事件在 M2（K-3）加上。

| 事件 | 内容 | 功能 |
|---|---|---|
| `vault.changed` | 新增、修改、删除的路径；新的目录树 | K-3 |
| `index.progress` | 已处理 / 总数、是否建好；增量更新完也推一次（界面的标签、链接跟着重读） | S-1 |
| `job.state` | 任务的阶段、状态、消息、结果 | J-1、J-5 |
| `job.log` | 任务 ID、新增的日志行 | J-3 |
| `ai.event` | 流 ID 和三种之一：`delta`（新增的文字，问答才有）、`done`（问答是这一轮：回答、引用、出处、用量、回答的模型；写作辅助是替换用的文字和用量）、`error`（错误码和原因；停止且一个字都没生成时是 `cancelled`） | A-2～A-4、A-10 |

- 任务的两个事件在路由里和任务的命令放在一起：`jobs.onState`、`jobs.onLog`。
- 索引的进度在路由里是 `search.onProgress`（和搜索的命令放在一起）。
- 日志只推新增的行（攒 50ms 推一次，推状态之前先把攒着的日志推掉，界面收到的顺序和发生的一样）；界面打开一个已经在跑的任务时，先用 `jobs.get` 取全量，按行号去重。

### 4.4 MCP 工具

| 工具 | 调 core 的 | 说明 |
|---|---|---|
| `search_notes` | `search.fulltext`（带 `dir`） | `query`（最长 500 字）、`dir?`、`limit?`（默认 10，最多 50）；返回标题、路径、片段、是否私有 |
| `read_note` | `vault.readDoc` | `path` → 属性、正文、`version` |
| `list_tree` | `vault.tree` | `dir?` |
| `list_tags` | `meta.tags` | — |
| `create_note` | `vault.createDoc`（带内容，一次写入） | `dir`、`title`、`body`、`tags?`、`private?`（默认 true）；文件名由标题按通用规则 5 生成 |
| `update_note` | `vault.updateDoc`（一次写入） | `path`、`version`（必填）、`body?`、`title?`、`tags?`、`private?` |

- 返回给模型的是文本，路径、标题都写清楚。出错时写明原因和下一步（如「版本号已变，请先 read_note 再改」「已经有同名的文章：<路径>，换个标题或者 update_note 改那篇」），作为工具的错误结果（`isError`）返回，不是协议错误：模型看得到原因。
- `--read-only` 时不登记后两个（M-4），服务的说明、`read_note` 的结尾也不提修改。不登记删除、移动、重命名（M-2）；不能写首页、目录页，目标目录不存在时拒绝（M-3）。
- 每个工具带 `annotations`：读的四个 `readOnlyHint`；`create_note` 不覆盖已有的（`destructiveHint: false`）；`update_note` 改已有的文章（`destructiveHint: true`、`idempotentHint: false`）。都不联网（`openWorldHint: false`）。
- 参数都有长度上限（路径 2048、查询 500、标题 200、正文 100 万字、标签 20 个）：核查发现 10 万字的路径会被原样带回错误文字，2 万字的查询在索引里搜好几秒。
- 目录参数（`dir`）按目录树找、不分大小写，用树里真实的写法；目录树里没有的（不存在、以 `.` 开头、只放图片的）一律回「没有这个目录」：外部工具只能在看得见的目录里新建（M5 核查：原来能建到隐藏目录、图片目录里）。
- 搜索限定目录时，目录交给索引在排序、截断之前筛（M5 核查：原来先取 500 条再筛，3000 篇时常见词会漏掉目录里的大部分文章）。
- 搜索、标签要等索引建好：MCP 进程启动时载入应用写的缓存再对一遍（几秒）；还没建好时最多等 30 秒，再不好就回「索引还在建立（已处理 n/总数）」。
- 一次返回的文字不超过 2 万字（Claude Code 默认只收 2.5 万 token 的工具输出）：整棵目录树太大（3000 篇时有 14 万字）就只列目录和各自的文章数，让模型用 `dir` 看某个目录；别的结果超过时按行截断，写明还有多少行。
- `create_note`：按标题整理出文件名（通用规则 5）；标题（原样，不是整理后的文件名）、标签、私有（`false` 时模板里的 `draft` 也去掉）、正文在内存里拼好一次写入（3.3 节）：改 front matter 做不了时什么都不写，不会留下半成品。返回新文章的路径和版本号。
- `update_note`：读一次、核对一次版本号，新正文（front matter 按文件现在的保留）和属性的改动（只动对应字段）在内存里算好一次写入（`vault.updateDoc`）：改属性做不了（front matter 写成一行的 `{…}`）时正文也不动。原来是先存正文、再改属性，第二步失败时正文已经写进去了，却只回一个失败（M5 核查）。返回新的版本号；版本号对不上时回「版本号已变」，最后一行是现在的版本号。
- 版本号在 `read_note` 的结果里单独占一行（M5 时发现：后面跟着说明文字时，按「到空白为止」取会把说明一起取走）。

---

## 5 任务与外部命令

### 5.1 任务运行器（J-1～J-6）

- 任务：`{ id, kind, stages, stage, status, startedAt, updatedAt, message?, result?, logs }`。`status` 是运行中、成功、失败、冲突、已取消之一；ID 是 `<种类>-<时间>-<随机>`。
- 每种任务写成一个函数，拿到 `ctx`（`log()`、`stage()`、`run(命令)`、`signal`），按顺序做事；运行器负责状态、事件和出错时的收尾。上传、发布、备份、生成向量都这样写，不再各写一套登记、日志、清理。
- 互斥按资源：上传、备份占「内容仓库」；发布占「Hugo 工程」和「部署仓库」；生成向量只和自己互斥。要用的资源被占用时，`jobs.start` 返回 `busy`（J-2）。
- 每个任务最多 600 行日志；内存里只留最近 30 个任务，运行中的不删（J-6）。日志的级别：命令、标准输出、错误输出、提示、注意（`warn`：要留意的，比如没法在文件里改的冲突、强行结束了不中途结束的步骤）、成功、失败。
- 取消：`signal` 置位，正在跑的命令连同子进程结束（不中途结束的命令跑完，5.2 节），任务记「已取消」和停在哪一步、前面完成的哪几步不会撤销（J-4；跳过的不算完成）。进下一个阶段（`stage()`）、备份复制每个文件时都会检查取消；在进下一个阶段时停下的，消息写「停在 commit 之前」，当前这一步算完成（不中途结束的步骤跑完以后才停）。
- 退出应用：先取消全部运行中的任务，等它们停下再退出（窗口先关；收尾期间再启动应用时提示「SoloLog 正在退出」，macOS 上点程序坞图标也不在退出途中开窗口）。不中途结束的步骤要等它跑完，最多等到强行结束的时候（20 秒，再加 5 秒余量）；整个收尾最多 30 秒，平常一两秒就收完了。Electron 里拦下 `will-quit` 之后再调 `app.quit()` 不会退出，所以收尾完用 `app.exit()`（M3 的端到端测试发现的）。

### 5.2 拉起命令（J-3、J-4、P-7）

- 用 execa 拉起，不经过 shell；它负责逐行读输出、按 `signal` 取消。构建命令、上传命令这类设置里的命令行字符串用 string-argv 切分（支持引号）。带路径的程序（`./bin/build.cmd`）按命令执行的目录找。
- 环境变量：继承应用的环境；macOS 上应用启动时用 fix-path 从登录 shell 取 PATH（从访达启动时 PATH 只有系统目录），再在后面补 `/opt/homebrew/bin`、`/usr/local/bin` 兜底（P-7）〔待验证：M3，Mac〕。git 另设 `GIT_TERMINAL_PROMPT=0`：要输密码时直接失败，不会卡住；SSH 免密照旧靠你自己的配置，和旧版一样。
- 输出按 UTF-8 逐行进日志，去掉 `\r`；标准输出、错误输出分开记级别。逐行用 execa 的生成器转换（`stdout`、`stderr` 各给一个，拿到一行记一行），不另外拆分输出。
- 找不到程序（`ENOENT`）时按 P-7 的文字报错。
- 取消（J-4）：交给 execa 的 `cancelSignal` 加 `killDescendants`（连同子进程一起结束：Windows 上是 `taskkill /T`，macOS 上是整个进程组）。macOS 上先发 SIGTERM，3 秒后还在就强行结束（git 收到 SIGTERM 会自己清掉锁文件）；Windows 上没有信号，execa 直接 `taskkill /T /F` 强行结束（M3 复核核实的）。中途结束的只有联网的 `git fetch`、`git push` 和构建命令这类，它们不写 `.git/index`，强行结束也不留锁。图片的上传命令超时也这样结束。
- 开始结束命令（取消、超时）以后最多再等 5 秒（`ABANDON_AFTER_KILL_MS`）：Windows 上 git 钩子、脚本里拉起的程序（MSYS2 的 `sleep` 这类）会脱离命令的进程树（它的父进程是 MSYS2 fork 出来又退出了的中间进程），`taskkill /T` 够不着它；它一直占着输出管道，execa 要等管道关掉才算结束（M3 复核发现：卡住的提交钩子取消后要等 2 分钟）。过了就关掉我们这头的管道，按结束处理。
- 不中途结束的命令（`killable: false`）：改写 `.git/index` 的 `git add`、`git commit`、`git merge`。中途强行结束会留下 `index.lock`，之后每次都报「index.lock 已存在」；这几步取消时跑完，下一个阶段（`stage()`）再停。取消后过了 20 秒（`UNKILLABLE_GRACE_MS`）还没结束（比如提交钩子卡住了）才强行结束，日志里记一行「注意」，说明可能留下的 `index.lock` 怎么处理：不然任务一直占着仓库，上传、备份都开始不了。应用退出时 execa 默认结束子进程（`cleanup`），这几步关掉它；但 Windows 上子进程在 Node（libuv）的 job object 里，应用一退出照样结束，所以退出时先等它们跑完（5.1 节）。
- git 分两种用法：任务的步骤和别的命令一样走 `runStreaming`，带 `-c core.quotepath=false`（日志里中文文件名原样显示，日志里显示成 `git push` 这样的短写法）；查询（`status()`、`diff`、`checkIsRepo`、`revparse`）交给 simple-git 解析。simple-git 只用来查询、不另传环境变量：传进去的环境里只要有 `EDITOR`、`GIT_EDITOR`、`GIT_SSH_COMMAND` 这类变量它就拒绝执行（它防注入的检查），这些在开发者的电脑上很常见；继承来的 `GIT_*` 变量它默认删掉，查询要的 `GIT_OPTIONAL_LOCKS=0`（不顺手刷新 `.git/index`、不拿锁，和 VS Code 一样）用它的 `allowEnvironment` 留下。
- 「是 git 仓库」要求就是仓库的根目录（`rev-parse --show-toplevel` 的真实路径和设置的一样）：只在某个上层仓库（比如家目录下的 dotfiles 仓库）里面的不算，不然上传会把文章推到那个上层仓库。

### 5.3 上传（P-1～P-3）

- 流程（P-1）：检查仓库 → 在分支上、有远端分支（`symbolic-ref HEAD`、`@{upstream}`）才往下做 → 上次合并留下的冲突文件里还有冲突标记时停下，记「冲突」→ `git add .` → 有暂存、或者上次的合并还没做完（有 `MERGE_HEAD`）才提交（`docs: update YYYY-MM-DD HH:mm:ss`）→ `git fetch` → `git merge --no-edit @{upstream}` → 有要推送的（`status().ahead > 0`）才 `git push`。跳过的提交、推送记成跳过（`skip()`），阶段条上不算完成。
- 先查分支和远端分支：不查的话，分离的 HEAD、没有 upstream 时会先生成一个提交，到拉取、推送时才失败（分离的 HEAD 上的提交切回分支时容易丢，M3 复核发现的）。发布只查在不在分支上：它只推送，用部署仓库自己的推送配置（`push.default=current`、`push.autoSetupRemote` 这类），以前这样推送的部署仓库不能被拦下。
- 冲突（P-2）：列出冲突文件（`git diff --name-only --diff-filter=U`）；没法在文件里改的另外说明，写进 `result.conflictNotes`：`git ls-files -u` 看暂存区里有哪几份，缺「这台电脑的」是这边删了、另一边改了，缺「远端的」是这边改了、另一边删了；两份都在、开头 8000 字节里有 0 的是二进制文件两边都改了（和 git 判断二进制的办法一样）。重新上传时 `git add .` 按文件夹里现在的样子收下，`MERGE_HEAD` 还在就提交、完成合并——改回自己的版本、和本地一样时暂存区没有差别，也要提交，不然合并一直没做完，以后每次 merge 都报「You have not concluded your merge」（M3 复核发现的）。
- 只推送以前的提交时，提示里的个数不算合并提交（`rev-list --count --no-merges @{upstream}..HEAD`）。
- 先提交再拉取（旧版是先 `git pull`）：先拉取的话，配了 `pull.rebase=true` 时有未提交的改动就失败；两边都有新提交、又没配 pull 的策略时报「Need to specify how to reconcile divergent branches」；两台电脑改了同一篇、这边没提交时 pull 拒绝合并，永远到不了「冲突」。先提交再合并，这三种都变成正常合并或真正的冲突（P-2）。用 fetch 加 merge 而不是 pull：联网的 fetch 可以中途取消，改工作区的 merge 不中途结束。
- 未上传的改动（P-3）：simple-git 的 `status()` 分成新增、修改、删除、改名、冲突，按码点排序（和 git 一样）；`git.diff` 只认 `status()` 里有的文件；差异用 `git diff`（已跟踪的）或读文件全文（新增的），界面用 diff2html 显示。

### 5.4 发布与私有检查（P-4、P-5）

- 流程：检查路径 → 在 Hugo 工程里跑构建命令 → 私有检查 → 部署仓库 `git add .` → 有暂存才提交（`docs: update YYYY-MM-DD`）→ `git push`。
- 前提：构建产物直接写进部署仓库（Hugo 的 `publishDir` 就是部署仓库）。〔待验证：M3，Mac〕不是的话按实际情况改 `deploy.ts` 和本节。
- 私有检查（P-5）：
  1. 构建命令切分后按 pflag 的规则认 `-D`（含合写的短参数，如 `-DF`、`-vD`；`-D=true`、`-D=1`）、`--buildDrafts`、`--buildDrafts=t` 这类写法 → 不通过，而且在构建之前就判断（先构建的话私有页面已经写进部署仓库了）；设置里也保存不了这样的命令（C-4）。
  2. 在 Hugo 工程目录跑 `hugo list all`，用 csv-parse 按表头解析，取 `path`、`title`、`draft`、`permalink`、`kind`；输出不进日志（是给程序读的）。私有的页面：`draft` 为真的；以及在私有目录里的（目录页 `draft` 为真，路径在它的目录下面；目录页是 `_index.md`，也可能是 `_index.html` 这类；不渲染的目录页 `build.render: never` 没有地址，照样用来认私有目录）——Hugo 照样发布草稿目录下面的页面（Hugo 文档：「Hugo publishes descendants of draft, future, and expired branch pages」），所以不能只认 `list drafts`。用哪个 hugo：构建命令本身是 hugo（可能带路径）就用它，还带上它决定配置、内容目录、站点地址的参数（`--source`、`--config`、`--configDir`、`--contentDir`、`--environment`、`--themesDir`、`--baseURL`）；否则用 PATH 里的 hugo。看不懂输出（没有表头、没有 permalink 或 draft 一列）时任务失败：宁可不发布，也不能漏查。〔待验证：M3，Mac〕
  3. 站点地址的路径部分（baseURL 带子路径时，比如 GitHub 项目页的 `/仓库名/`）：`hugo config --format json` 的 `baseurl`。Hugo 写文件时不带这一段。取不到时只能看首页那一行的地址，这时拿不准：多语言站点的首页是 `/zh/`，Hugo 写文件时却带着 `zh/`。所以两种位置都查（`basePathsOf` 返回 `[首页地址的路径, "/"]`，M3 复核发现的）。
  4. 每个私有页面的 `permalink` 取路径部分（解码，去掉站点地址的路径），换成部署仓库里的文件，以 `/` 结尾的补 `index.html`。存在的列入问题清单，按修改时间分成「这次构建生成的」（晚于构建开始的时间）和「以前留下的」。旧版 Hugo 地址里没编码的 `#` 先编码再解析。
  5. 部署仓库里的输出文件（不看 `.git/`）：搜索数据（`*search-data*.json`，Book 旧版的 `.js`）里找私有页面的地址（带上两边的引号找，双引号、单引号都认，免得 `/a/` 匹配到 `/a/b/`；原样和百分号编码两种写法都找）；这次构建没有重新生成的 `.html`、`.xml`、搜索数据（以前留下的旧文件）里另外找私有页面的标题：文章移动、改名以后再设私有，旧地址的页面、只有它用过的标签页、旧 RSS 都还留着，只认现在的地址找不到。标题只认页面和 RSS 的 `<title>`（只有标题，或者「标题 | 站点名」这种：标题后面得是 `<` 或者分隔符）、搜索数据的 `title` 字段：两头都有边界，「Go」不算「Go 并发」，导航里的同名链接、搜索数据的 `section` 也不算（M3 复核发现旧的写法会误报，拦下发布）。这次构建生成的页面不读内容（公开文章正文里提到私有文章的标题不算）。Hugo 工程的静态文件目录（`hugo config` 的 `staticDir`，可以是几个，没有就是 `static/`；再加各主题的 `static/`；Hugo 模块挂进来的不算）里也有的文件不当旧文件：Hugo 复制静态文件时保留原来的修改时间（除非加 `--noTimes`），看起来总是「以前留下的」，删了下次构建又复制回来，发布永远过不了。
  - 第二遍：按标题认出来的旧文件里推出这篇文章原来的地址（旧页面就是它自己的地址；旧 RSS 是标题对得上的那条 `<item>` 的 `<link>`；旧搜索数据是那条记录的 `href`），再拿这个地址（带引号）去别的旧文件里找：只有它用过的标签页列着它的旧地址、标题、摘要，标题在链接文字里、不在 `<title>` 里，第一遍认不出（M3 复核发现的）。
  - 认不出的（已知）：标题后面本来就跟着「 - 」这类分隔符的旧页面会被当成同一篇（私有文章「Go」对上旧页面「Go - 入门 | 站点」），宁可多报：报出来的都是以前留下的旧文件，删掉无害；按文件名区分语言的目录页（`_index.zh.md`）不认，它下面的文章不算在私有目录里（多语言站点才有，这个站点没有）。
  6. 有问题时任务失败，`result.privateCheck` 里带清单，每篇标出原因（自己是草稿 / 在私有目录里）。只有「以前留下的」时，界面给「删除这些旧文件后重新发布」：`publish.deleteStale({ jobId, files })` 只认那个任务清单里「以前留下的」文件，每个文件的真实位置必须在部署仓库里；有「这次构建生成的」时不删（Hugo 配置或私有目录的问题，删了下次还会生成）。删完界面再 `jobs.start publish`。
- 为什么有「以前留下的」：Hugo 构建时不清空输出目录，旧文件一直留着。部署仓库根目录现在就有十几个 `en.search-data.min.<哈希>.json`，每个里面都是当时全部文章的内容。

### 5.5 备份（P-6）

- 扫描用 `fs.readdir` 的 `recursive`（不跟随符号链接），大小用 `lstat`，日志里的大小用 pretty-bytes 写。
- 复制用 Node 的 `fs.cp`（`recursive`、`verbatimSymlinks`：符号链接原样复制、不跟过去，含 `.git/`，`preserveTimestamps`）；它的 `filter` 每个文件调一次，在那里记进度、检查取消。目标是刚建的空文件夹，用默认的覆盖选项（`errorOnExist` 会把已经存在的目标文件夹本身也当成冲突）。
- 复制到 `<名字>（未完成）`，完成后改成正式的名字：取消、失败的备份一眼看得出不完整。
- 备份目录不能在内容仓库里面（不然会把自己复制进去），任务开始时按两边的真实路径判断（备份目录是指回仓库里的链接、或者只是大小写不同时，字面比较看不出来）。

### 5.6 Typora（E-11）

- 找的顺序：Windows 的候选安装位置、PATH、注册表 App Paths、直接 `typora.exe`（E-11 去掉了旧版最后的 `cmd /c start`）。PATH 和 App Paths 用一次 PowerShell 查（`Get-Command`、`Get-ItemProperty`），让它用 UTF-8 输出：`where`、`reg query` 按控制台代码页（中文 Windows 上是 GBK）输出，装在中文目录里的路径读回来是乱码；macOS `open -a Typora`。用 execa 分离启动，不等它退出；启动不了就报 `typora_missing`。

---

## 6 索引与搜索

### 6.1 片段

- 每篇文章和目录页（不含首页）按一到三级标题切成片段：第一个标题之前的内容是第一段（小节标题为空）；超过 1500 字的片段按空行再切。标题由 markdown-it 解析出来（代码块里的 `#` 自然不算），不自己按行找。
- 片段的文字是纯文字：Markdown 的标记去掉（链接只留文字），代码块、行内代码、图片的说明留着（技术文章常搜代码里的名字）；四到六级标题留在所在小节的文字里；没有正文的小节也留一个片段（只有标题，标题本身能搜到）；整篇一个片段都没有（只有 front matter 的文章、没有正文的目录页）时留一个空片段，按文章标题能搜到（M4 核查发现，dev-vault 的 56 个目录页里有 54 个原来按标题搜不到）；单个段落超过 1500 字时硬切。
- 片段：`{ id, path, docTitle, heading, headingNo, text, private, hash }`。`headingNo` 是「第几个这个文字的标题」。界面跳到某个小节时，按 Marko 给的大纲（`outlineChange`）找到对应的锚点 ID，不在 core 里重算 Marko 的锚点规则（S-1、A-3）。
- 全文索引、向量都以片段为单位。搜索结果按文章合并（6.2 节）。界面按「小节标题、第几个」找锚点时只数一到三级标题，和切片段一样（Marko 的大纲是一到六级）。

### 6.2 全文索引（S-1、S-2）

- MiniSearch：字段 `docTitle`（权重 3）、`heading`（2）、`text`（1）；多个词之间是「都包含」。
- 切词（`tokenize.ts`）：英文、数字交给 `Intl.Segmenter('zh', { granularity: 'word' })` 按单词切，转小写；建索引时用 `.`、`_` 连着的另外拆开入索引（`fmt.Println` → fmt.println、fmt、println：ICU 把它切成一个词，搜 Println 搜不到，M4 核查发现的）。字母开头的词后面紧跟一两个 `+` 或一个 `#` 时接上（C++、C#、B+：ICU 把符号切成标点，原来搜「B+树」会搜出所有写着 b 和「树」的文章）；建索引时整个词和前面的词都存，查询用整个词。中文：
  - 建索引：连续的一段中文不按词，按相邻两个字的组合，再加上每一个字（「拜占庭容错」→ 拜占、占庭、庭容、容错、拜、占、庭、容、错）。单个字是给单字查询用的：查询里单独的一个字就找这个字。原先只加最后一个字、单字按前缀找（展开成以它开头的所有组合），「的」这种几乎每篇都有的字在 3000 篇上要 0.25～0.4 秒，超过 X-8（M4 复核量的）；每个字都入索引，建索引、缓存多两成左右，「的」降到 0.14 秒。ICU 的词典切词看上下文：「第一篇」切成「第 | 一篇」，单独的「第一」却是一个词，按词切的话查询和文章的切法对不上就搜不到（M4 试的时候遇到的）。两两组合和上下文无关。
  - 查询（`queryWords`）：按 ICU 切出的词，只在词内两两组合、不跨词（「向量数据库」→ 向量 | 数据、据库 两个词），文章里「向量」「数据库」分开写也能搜到；单个字的词并到同一段里相邻的词上（「第 | 一篇」→ 第一篇 → 第一、一篇）；并不了的（前后用空格、英文隔开的单个字）就找这个字。英文的最后一个词按前缀找，只有一个字母、一个数字的不按前缀（能展开成几千个词）。
  - 一个词的几个组合要在同一个片段里；不同的词可以在同一篇的不同片段里：每个词各搜一次（MiniSearch 的 AND），按文章合并，每个词都命中的文章才算（M4 核查发现，原来整个查询一起 AND，是按片段算的，两个词在不同小节就搜不到）。得分是每个词最好的片段的得分加起来；命中的小节按「命中几个词、得分」排，列前三个。先排好、截到要的条数再做摘要（命中多时给每篇都做摘要太慢）。
  - 摘要：在原文上不分大小写地找（转小写会改变长度，「İ」这类字位置会错开）；英文的词两边不能是字母、数字（「go」不高亮 algorithm 里的那段）；每个词分开找，再把重叠的位置合并（两两组合的词互相重叠）；按完整的字符切，不从 emoji 中间切开。
  - 每个片段里同一个词只算一次：MiniSearch 每出现一次就要改一遍它的数据结构，这是建索引慢的主因；代价是排序不看词频（标题、小节标题的权重照样有效）。
- 排序：标题命中的排前面（S-1），其次按得分。
- 最后一个词按前缀找（边输入边出结果）；不做模糊匹配（中文的「模糊」没有意义，英文容易搜出不相干的）。
- 快速打开（S-2）另建一个只有标题和所在目录的小索引：前缀匹配，五个字母以上的英文词允许打错一两个（fuzzy 0.2）。
- 缓存：`fulltext.json`（MiniSearch 的序列化、每篇的修改时间、大小、版本号、片段的文字）。写的时候整个索引同步序列化，worker 要卡一阵（295 篇约 0.6 秒，2950 篇 6～10 秒，M4 核查量的），不能落在有人搜索的时候，所以等空闲再写：打开仓库时重建过（第一次、或者改了很多）的，10 秒里没人搜索、看标签和链接就写（不能拖到退出：退出时没写完、线程崩了重开，下次都要从头建，3000 篇要一分多钟）；之后的增量改动，空闲 2 分钟再写；关闭时有没写的改动也写（应用退出时和取消任务同时进行，最多等 20 秒）。没来得及写（崩溃、强行退出）也不要紧，下次打开时按修改时间补上。只有索引真的变过（加、删了片段，或者记下了新的修改时间）才写。增量更新没有改到索引时（包括一次改了很多、对了一遍什么都没变）不推状态（界面不用重读）。缓存格式版本现在是 5。下次打开先载入缓存，修改时间和大小变了的再读内容比版本号，只重建真正变了的。缓存带格式版本号，切词、切片段的规则变了就加一，旧缓存作废。缓存只由应用写，MCP 只读不写。
- 应用里索引跑在 worker 线程（electron-vite 的 `?nodeWorker` 单独打包 `main/indexWorker.ts`），主进程经消息调用（`index/worker.ts` 的 `WorkerIndex`：按编号等回复，进度另发）；MCP、测试在进程内直接用 `SearchService`。两者实现同一个 `SearchIndex` 接口。
- 线程出错、退出了（不是关掉的）：手上的调用报错，重开一个线程、重新打开刚才的仓库，最多 3 次；再不行就推一个带原因的状态（界面显示「建立索引时出错」，原先会一直显示「正在建立索引」），之后的调用直接报错。关闭时最多等线程收尾 20 秒（写缓存），再结束它。
- 打开、换仓库、关闭都带一个代号：又打开了别的仓库（或者关了）时，还在建的那次看到代号变了就停下，它的进度、结果都不要了；打开时马上推一个「没建好」的状态，界面清掉旧仓库的结果。没建好时搜索、快速打开、标签、链接都返回空的（不会拿到旧仓库的结果）。退出应用时第一次建索引还没完，不用等它建完（2950 篇要 70 秒，M4 核查发现的）。
- 读一篇文章进索引之前核对它的真实位置：文件本身是链接的、真实位置不在 `docs/` 里的（指到外面的目录链接，通用规则 4：打开仓库时扫目录不跟链接，可监听报来的路径会经过链接）、只差大小写的旧名字（Windows、macOS 上 A.md 改成 a.md 以后，按 A.md 照样读得到，两篇都留着），都按删除处理。名字比较前统一成 NFC（macOS 上文件名可能是分解形式）。只改了大小写的重命名，Windows 上监听只报新名字：更新一篇时，把只差大小写的已有记录也重新核对一遍（M4 复核发现原先旧名字那条一直留着，在应用里重命名也一样）。
- 实测（2026-11-24，这台 Windows 电脑，Node 24；机器上同时跑着别的测试，数字偏大）：仓库副本 295 篇（4223 个片段、280 万字）第一次建约 4～9 秒，从缓存打开约 3 秒（缓存 16MB，大头是 MiniSearch 的 `loadJS` 把索引一个词一个词建回去：汉字两两组合的词很多），常用查询 2～3 毫秒、单个常见字（「的」）约 10 毫秒；复制成 2950 篇第一次建约 80 秒，从缓存打开约 8～9 秒（缓存 146MB），常用查询 10～70 毫秒，最慢的单字查询（「的」「数据 的」）约 0.14 秒。界面输入停 0.12 秒才搜，加起来在 X-8 的 0.3 秒以内。都在 worker 里，不影响启动和打开文章。启动后要等索引载入完（几秒）才能搜，这期间搜索页签显示「正在建立索引」和进度。
- 〔待验证：M4〕中文切词的效果：用你的文章挑 20 个常用查询对照结果。

### 6.3 标签、链接、最近打开（S-2～S-4）

- 标签：从 front matter 的 `tags` 收集，随目录树一起更新；同一篇里写了两遍的只算一个。
- 链接：用 markdown-it 解析正文里的链接（和切片段是同一次解析；一到三级标题里的链接也算），指向仓库内 `.md` 的记下「从 → 到」：相对当前文件解析，`#锚点`、`?参数` 去掉、百分号编码一段一段地解码（`decodeURIComponent`：`%23` 这类 decodeURI 不解，阅读视图那边也是按段解）；以 `/` 开头的相对 `docs/`（前面的 `docs/` 可以带也可以不带）；网址、只有锚点的、跑到 `docs/` 外面的不算。反向链接查这张表，只列存在的文章。
- 最近打开：`state.json` 里记最近 30 篇，快速打开不输入时列现在还在的前 10 篇（删掉、移走的不占名额）；首页记成「上次打开」（R-9），不进最近打开。
- 快速打开的小索引：标题，加上「所在目录」各级的文件夹名和文件名（目录页不算文件名）；文件名常是英文，标题里没有（dev-vault 239 篇里 60 篇）。

### 6.4 向量与语义搜索（S-7、A-8）

- 生成：任务 `embed`（`ai/service.ts` 的 `runEmbedJob`）。仓库在创建任务时定下（和面板上显示的一样）：中途换了仓库，照样读原来的仓库、写原来的向量。按目录树逐篇读文章、用 `chunk.ts` 切片段，按片段的 ID 和哈希增量处理：新的、变了的送去生成，删掉的、变了的旧记录移除；只改了私有标记的只改记录。哈希按送去生成的三样算（文章标题、小节标题、正文），只改了文章标题也会重新生成。要生成的片段里，内容（哈希）和已有记录一样的直接沿用那条向量（目录改名、文章移动以后 ID 变了、内容没变），不再请求向量服务。分批调用（7.5 节），最多 30 秒写一次盘（每批都重写的话，3000 篇时一个上百 MB 的文件要写几百遍），结束、失败、取消时也写，已生成的不丢，下次接着做。进度（已处理 / 总数）写进任务的结果，面板显示（A-8）。
- 存储：`index/vectors.ts`。`chunks.json` 记模型、维数、`vectors.f32` 的 sha256 和每个片段的 ID、路径、哈希、是否私有，`vectors.f32` 按同样的顺序存连续的 float32。先写向量、再写记录；载入时长度或哈希对不上（写完向量就断了，记录还是上一次的——条数可能一样、顺序却变了）就当作没有，要重新生成，不会让记录配上别的片段的向量。
- 在主进程（core）里算，不进索引 worker：你的仓库约 1500 个片段、voyage-4-large 每个 1024 维，全部载入约 6MB，一次查询全部算一遍点积几毫秒；3000 篇时约 60MB、几十毫秒。几万个片段以内直接全算，不用向量数据库。片段的原文向全文索引按 ID 要（`SearchIndex.chunks`），不在向量文件里另存一份。
- 搜索：问题用 `input_type: "query"` 生成向量，和全部片段做点积（存的时候归一化过，点积就是余弦相似度），取前 N 个。查询向量按（向量模型、地址、查询）缓存最近的 100 个：开着「语义」开关打字、索引更新后重搜时，同一个查询不重复请求向量服务；界面上开着「语义」时打字停 0.5 秒再搜（关着是 0.12 秒）。
- 生成过一次后，文章保存、被外部改动后，等 5 秒没有新的改动，在后台（不进任务列表）补上这几篇的向量，出错只记日志（A-8）。一批改动里有目录的变化（改名、移动，合并带来的新目录，文件监听把它报成整体的变化）时把全部文章核对一遍：内容没变的沿用已有的向量，删掉没了的，改私有标记，只给原来就有向量的文章生成（移动、改名了的也算：有片段沿用了旧向量的，或者旧路径不在了、文件名一样的——目录改名后标题跟着变的目录页、移动的同时改了内容的文章）；从没生成过的（任务失败、取消时剩下的，合并带来的新文章）留给「生成向量」任务——不在后台悄悄花额度，后台的也取消不了。打开「AI 不读取私有文章」时也核对一遍，删掉私有文章的向量（A-9）。先把要的向量都拿到，再一起改、写盘；换了仓库、退出时中止请求，什么都不改；换了仓库时攒着的也丢掉。它和生成向量的任务不同时跑：任务开始时停下后台那次（任务会把全部核对一遍），等它收尾；任务在跑时后台的留到之后再补。没填密钥或没生成过时，语义搜索不可用（S-7）。
- 换了向量模型：设置里提示要全部重新生成；生成时发现模型和已有的不一样，先清空（A-8）。
- 打开「语义」开关的搜索（S-7，`ai/retrieve.ts` 的 `semanticSearch`）：全文搜索的结果（按文章）和语义结果（按片段找、再按文章合并，每篇取最像的片段）用 RRF 合并，标出字面命中、语义命中还是都有；只有语义命中的文章，小节显示那个片段的开头。

### 6.5 混合检索（A-2）

- 问答用（`ai/retrieve.ts` 的 `retrieveChunks`）：全文、语义各取前 20 个片段，用倒数排名融合（RRF，k = 60）合并，取前 8 个，总长不超过约 1.5 万字。没有向量时只用全文；语义那边出错（连不上等）时记一条日志，这次只用全文。
- 全文这边按片段检索（`SearchIndex.retrieve`）：问句是一整句话，ICU 切出的单个汉字多半是「的、是、了」，丢掉（只有单字时才留）；多字的词照常两两组合；每个词各搜一次，片段按命中的词数、再按得分排——不要求问句里的词都命中（搜索框的规则会什么都找不到）。因为按命中的词数排：重复的词只算一次，问句里常见的虚词（the、how、does，「什么」「如何」）不算（全是虚词时才用它们），只看问题的前 1000 字、最多 32 个词（贴进来一大段时不切出几千个词、把索引线程占住）。
- 问答前等全文索引建好（刚启动、刚换了仓库时），最多等 15 秒；等不到就报「索引还在建立」，不当作「没有检索到」去问模型。
- 打开「AI 不读取私有文章」时（A-9），两边都滤掉私有片段。

---

## 7 AI

### 7.1 调用

- 装配：AiService 由应用注入（`createCore({ ai: (deps) => new AiService(deps) })`，从 `@sololog/core/ai` 引入），和全文索引一样；core 给它设置、密钥、索引、读写文章（新建文章经内容仓库的写锁）、推事件。MCP 不用 AI、不注入，用 `ai/backend.ts` 的 `unavailableAi`（状态说不能用，调用报 `not_configured`），所以 MCP 的单文件里没有两个 SDK（1.6 节）。
- 一次操作开始时定下仓库：读文章、读目录树、对话记录、向量都按它（`AiDeps` 的 `readDoc`、`tree`、`createNote` 都带上仓库）。中途换了仓库，这次操作照样在原来的仓库里做完：回答存进提问时的仓库，生成向量写原来的仓库；问答检索期间换了仓库（索引已经是新仓库的了）就停下这一问。换仓库时 core 调 `vaultChanged()`，丢掉攒着的后台补向量（A-11、A-8）。
- 地址：总是显式给 SDK 地址——官方的 `https://api.anthropic.com`；只有没打包时（开发模式、端到端测试）认项目自己的环境变量 `SOLOLOG_ANTHROPIC_BASE_URL`，指到本地的假服务。主进程启动时删掉 SDK 自己认的 `ANTHROPIC_BASE_URL`、`ANTHROPIC_CUSTOM_HEADERS`、`ANTHROPIC_LOG`，开发模式也一样（用 Claude Code 的人常在用户环境变量里把地址设成中转或代理，应用的密钥和知识库内容不能跟着发过去，第 9 节）。代码里给了密钥，SDK 就不读环境里的凭据。
- 只在主进程里调，用官方 TS SDK `@anthropic-ai/sdk` 1.12（默认 API 版本 2026-10-21：不能传 `temperature`、`top_p`、`top_k`；`document` 块只能放在用户消息里；带 `citations` 的文字块只能出现在助手消息里——这几条我们本来就满足）；密钥从 SecretStore 取，不进界面。
- 请求走 beta 的接口（`client.beta.messages.stream`），为了用服务端的拒绝回退（下面）。
- 默认模型 `claude-opus-5-5`（A-1 可改）。这个模型的思考一直开着：不设 `thinking`（设 `disabled` 或思考预算会被拒绝），用 `output_config.effort` 控制想多少，明确写 `medium`（它的默认值，写明是为了换模型时行为不变）。思考块默认不带文字（`display` 是 omitted），也不显示；回答开始前界面显示「思考中」。
- 都用流式。`max_tokens`：问答 64000，写作辅助 32000，整理建议 16000。思考也算在 `max_tokens` 里，所以整理建议不能按只输出几百字来给（原来写的 4096 太紧）；只按实际生成的计费，给大了不多花钱。
- 被安全策略拒绝：请求带服务端的拒绝回退（`fallbacks: "default"`，beta `server-side-fallback-2026-07-01`），由服务端按拒绝的类别换模型接着答：开头就拒绝的无缝换掉；中途拒绝的保留已经生成的部分，插一个 `fallback` 块，换的模型从那里接着写（只把前面的文字交给它）。界面照常追加文字。最终仍是 `stop_reason: "refusal"` 时返回 `ai_refused`（带 `stop_details.explanation`，可能没有），界面显示原因，这一轮不进对话记录（A-2）。换了模型的回答在用量旁边标出是哪个模型答的（响应的 `model`）。
- 缓存：请求顶层开自动缓存（`cache_control: { type: "ephemeral" }`，缓存到最后一个能缓存的块）。系统提示词固定、放在最前，不放时间这类每次都变的内容；同一对话的追问可以命中缓存（这个模型的缓存读取是输入价的 0.05 倍）。
- 流的开始：`ai.ask`、`ai.assist` 先返回流 ID，下一轮事件循环才开始请求，所以这个流的事件（`ai.event`）一定在界面拿到流 ID 之后到（IPC 按顺序送达），界面按流 ID 对上，不会丢。问答的检索（含向量服务的查询，最长 60 秒）也在流里做，检索期间也能停止；「当前文章」范围的检查（没打开文章、私有而不让读）在开流之前做，直接报错。界面在拿到流 ID 之前点了停止，拿到以后马上停；这一轮已经不在了（换了仓库、新对话、写作辅助的窗口关了）也马上停。
- 取消：`ai.stop` 中止流（`AbortController`），已经生成的文字保留（A-2，7.4 节）。
- 退出：`core.close()` 里 AI 停掉进行中的流和后台补向量，等它们收尾（问答把已经生成的部分存好），和取消任务、关索引同时做，都在退出的期限里。
- 错误：按 SDK 的错误类型分开处理，都换成 `ai_error`：401 提示检查密钥；403 没有权限用这个模型；404 模型名不对；429 太频繁或额度不够、稍后再试；5xx、过载提示稍后重试；连不上、超时提示检查网络。SDK 自己会先重试 2 次（`maxRetries`）。
- 用量：取最终消息的 `usage`（输入、缓存读取、缓存写入、输出的 token 数）给界面（A-10），不算钱。
- 测试密钥（A-1）：用 Models 接口查一下设置的模型（`client.models.retrieve`），不花额度；404 说明模型名不对。
- 对模型的调用包成 `ModelApi`（`stream`、`checkModel`），测试换成按脚本吐事件的假实现；端到端测试用环境变量 `SOLOLOG_ANTHROPIC_BASE_URL`（只有没打包时认）指到测试里起的本地假服务。

### 7.2 问答与引用（A-2、A-3）

- 「整个知识库」：每一轮先按 6.5 节检索；每个片段作为一个 `document` 内容块（`source` 是纯文本，`title` 是「文章标题 › 小节」），开启 `citations`，放在这一轮的用户消息里，问题放在最后。
- 「当前文章」：整篇作为一个 `document`，开引用，不检索。同一个对话里前面已经给过同一篇、内容没变的，不再重复给，在问题前说明「见前面给的文档」。A-9 打开且这篇是私有的：拒绝，说明原因。
- 引用：回答里的文字块带 `citations`（`char_location`：`document_index`、`cited_text`、起止位置）。`document_index` 按**整个请求**里全部 `document` 块（跨所有消息、按出现的顺序）从 0 数，所以对话记录按出现顺序存一份全部文档的清单（7.4 节），用下标就能找回片段的路径和小节。core 把回答整理成「一段文字 + 引用了哪几个出处」，出处按第一次被引用的顺序编号，每个出处带被引用的原文，随 `ai.done` 给界面；界面画成引用标记，并在回答下方列出出处（A-3）。
- 引用不能和结构化输出一起用（会被拒绝）；同一个请求里的文档要么都开引用、要么都不开——问答的文档都开。
- 检索不到片段：照常提问，在问题前加一句「这次没有在知识库里检索到相关片段」，界面在回答前标明（A-2）。
- 系统提示词（`ai/prompts.ts` 的 `ASK_SYSTEM`；写成常量，因为 core 也由 Node 直接运行，import `.md` 要靠打包工具）：说明这是用户的个人知识库；依据给出的文档回答、要引用，文档里没有就明说；用提问的语言回答。

### 7.3 写作辅助、整理建议（A-4、A-5）

- 写作辅助：一次调用，用结构化输出（`output_config.format`，`json_schema`：`{ text }`），保证只返回替换后的文字，没有客套话。交给模型的是动作、选中的文字、文章标题、选区前后各 1500 字；「总结全文」给全文。界面不显示中间过程（结构化输出流出来的是 JSON 片段），显示「生成中」和「停止」，完成后显示差异（A-7）。
- 选区（`shell/editorSelection.ts`）：Marko 2.0 的编辑器是 Tiptap（ProseMirror）。句柄上没有取选区、替换的方法，界面用句柄的 `editor()` 拿到编辑器实例（11.4 节）。
  - 取：文本块（段落、标题、表格的格子）的内容就是 Markdown 原文（行内的标记也在文字里，Marko 只是显示时藏起来），所以按文档里的文字取选区和前后文（`doc.textBetween`，块之间空一行）。块自己的语法（标题的 `##`、列表的 `- `、代码的围栏、`$$`、表格的 `|`）不在文字里，而 Marko 写回时换的是选区对应的那整段原文——跨了这些块，换回去它们就都变成段落（全选时是整篇，差异窗口里还看不出来；核查发现）。所以只认两种选区：一个文本块里的文字，或者连着的几段文档最外层的段落，这两种按文字取到的就是原文。别的（跨块、全选 `AllSelection`、选中整个节点、几个格子 `CellSelection`）、光标在代码类的块（代码、公式、图表、HTML，`code: true`）里，菜单里灰着、写明原因（`selectionProblem`）；只选中空白也算没选中文字（core 要选区去掉空白后不空）。
  - 规整：Marko 的 `insertText` 把结果原样拼进原文，不补容器的前缀。所以结果按选区所在的块规整（`fitResult`）：最外层的正文原样；标题、列表和引用这些容器里的段落合成一行（有了换行标题就断开，容器里有了空行后面的就跑出去）；表格的格子也合成一行，再转义没转义的 `|`。差异窗口显示、写回的都是规整后的。
  - 写回：先把选区放回去，再用 Marko 自己的命令 `insertText`：把选区那段原文换成结果、按 Markdown 重新解析（进编辑器的撤销历史，状态变为未保存）。不直接发 ProseMirror 的替换事务：从标题开头选到下一段再替换，Marko 的插件会报 `RangeError: Position NaN`，替换失败（2026-11-24 实测）。
  - 应用时先核对选区那段文字、它前后各 200 字、所在的块都没变（没选中文字时选区是空的，只核对选区不够：前面改过的话位置已经挪了；段落改成列表项时文字不变，规整的办法却变了），变了就不应用、说明原因。位置是 ProseMirror 的位置，核对、写回都用它。
  - 〔Marko 事项〕Marko 内部已经有 `getMarkdownWithSelection`（整篇原文和选区在原文里的偏移）、`selectSource`（按原文的偏移放选区），只是库的入口没有导出。导出以后，「原文的那一段交给模型、按偏移放回选区、再 `insertText`」跨块也能一字不差，这里的限制就能去掉。
- 浮出的菜单（`features/assistant/AssistBubble.vue`）：Tiptap 的 BubbleMenu（`@tiptap/vue-3/menus` 的组件，插件来自 `@tiptap/extension-bubble-menu`），注册到 Marko 的编辑器上（`registerPlugin`）。菜单的元素放进正文区的滚动容器（外壳的 `.content-scroll`，`position: relative`）里，跟着正文滚动；Floating UI 把它定在选区上方，上方放不下就放到下方。不放 BubbleMenu 默认的位置（编辑区的父元素，就是 Marko 外层的 `.marko-markdown-body`）：它是 `overflow: auto`，第一行上面的菜单会被裁掉。
  - 外壳（`shell/AppShell.vue`）在编辑模式下、正文给出编辑器实例以后放它（`ReaderView` 的 `editor` 事件）；切到阅读模式就拿掉，换了编辑器（换文章时 Marko 重建）就重建：组件只在挂上时读一次编辑器。BubbleMenu 会把自己的元素挪走，所以外面包一层留在原处的元素，界面插入、卸载节点时对着这一层。
  - 什么时候浮出（`shouldShow`）：编辑器有焦点、能编辑，选区不空，而且至少有一个动作能用。各动作能不能用就是命令 `ai.assist.<动作>` 的可用条件，和命令面板是同一份（编辑模式、打开了文章、A-9、`selectionProblem`）。全选、选中整个节点（图片、图表）、几个格子、代码类的块里、AI 不能读这篇时一个都用不了，就不浮出：不然点一下图片、选一段代码都会冒出一排灰按钮。这时命令面板里这几项灰着、写明原因。
  - 按下按钮时不抢编辑器的焦点（`mousedown` 上 `preventDefault`），选区一直亮着。点了一个动作，先发一个只带 meta 的事务（键是菜单插件的键，值 `"hide"`，BubbleMenu 认它；不改文档、不进撤销历史）把菜单收起，再执行命令。窗口关掉、焦点回到正文时，选区还在就重新浮出。
  - BubbleMenu 自己只在编辑器失焦时收起，而按下菜单时它记下一笔、接下来那一次失焦不收：点了动作以后（菜单会留在弹出的输入框、差异窗口底下）、按过菜单里没有按钮的地方以后，都会漏掉一次；点灰着的项时焦点落到菜单上，编辑器不会再失焦。所以另外在点到正文和菜单以外的地方（VueUse 的 `onClickOutside`，按下点在编辑器里的不算）、按 `Esc` 时也发 `"hide"`。
- 整理建议：结构化输出 `{ title, tags, description, section }`。交给模型的是这篇文章、知识库已有的标签（按文章数取前 200 个）、目录列表（路径和标题）。`section` 必须是已有的目录，不是就丢掉这一项（界面那一项不能勾选）。提示词见 `ai/prompts.ts`。

### 7.4 对话记录（A-11）

- 每个对话一个 JSON（`ai/conversations.ts`）：`{ version, id, title, createdAt, updatedAt, model, system, messages, documents, turns }`。
- `system`：新建对话时的问答提示词，之后这个对话一直用它。思考块和产生它的对话绑定：系统提示词、之前的每条消息都要和当时一字不差，否则带回的思考块会被拒绝（2026-08-31 之后注册的账号默认如此）。应用升级改了提示词，老对话也不受影响。
- `messages` 存**接口原样的**消息：用户消息（document 块、说明、问题），助手消息的内容块（思考块、带引用的文字块、回退块）。下一轮原样带回，只往后追加，不改前面的。存助手消息时有两处按接口的规则处理，存下以后就不再动：
  - 中途换过模型（有 `fallback` 块）：最后一个回退块之前的思考块、`redacted_thinking`、`tool_use` 去掉，文字块和回退块原样留在原来的位置。
  - 用户中途停止：只留非空的文字块和回退块（没写完的思考块没有签名，带回去会被拒绝）；一个字还没生成就停止的，这一轮不记。
  - 出错、被拒绝的一轮不记。
- `documents`：按出现顺序记全部 document 块对应的片段（路径、标题、小节、是否私有），下标就是 `document_index`。
- `turns`：每一轮给界面的信息：问题、范围、时间、交给模型的片段数、用量、回答的模型、是否停止、对应的两条消息的位置。界面要的回答文字、引用、出处由助手消息和 `documents` 算出来。
- 删除对话就是删文件。列表在内存里缓存，改动时更新。
- 存为文章（A-6）：把整个对话或其中一轮转成 Markdown（问题作二级标题，回答原文，引用标记写成 `[1]`，每轮后面列出处：指向文章的相对链接加小节名，链接里每段的 `#`、`%`、`?` 编码），按 C-2 的模板经 `vault/docs.ts` 新建，私有（`draft: true`），`date` 为当时。回答里会自己去请求地址的东西都转成文字（X-6）：代码以外的 `<` 一律写成 `&lt;`（HTML 标签——img、svg、video、带 style 的——都只当文字显示），`![` 的感叹号转义成 `\!`（显示成「!」加链接，看到的文字不变；前面已经是奇数个反斜杠的不再转义）。代码块按 markdown-it 解析出的位置认（和阅读视图一样认 HTML），行内代码按 CommonMark 的规则配对反引号，里面的原样。不然存进仓库以后，阅读视图（认 HTML、外链图片照样加载）会去请求模型给的地址。默认标题取问题，空白合成一个空格，截到 60 字。

### 7.5 向量服务（A-8）

- 用 Voyage 的官方 TS SDK `voyageai` 0.6（2026-11-24 核对）：`new VoyageAIClient({ apiKey, baseUrl, maxRetries: 2, timeoutInSeconds: 60 })`，`embed({ input, model, inputType }, { abortSignal })`，返回的 `data[i].embedding` 按 `index` 对上。`baseUrl` 设成 `embedBaseUrl`；测试传假的 `fetch`。
- 地址：SDK 默认的是 `https://api.voyageai.com/v1`（Voyage 自己控制台建的密钥用它）；MongoDB 收购 Voyage 以后，在 MongoDB Atlas 建的密钥用 `https://ai.mongodb.com/v1`（MongoDB 的迁移指南把它当作新地址，按地区分的密钥用 `us.`、`eu.` 开头的地址）。两边请求、返回的格式一样。默认填 `https://ai.mongodb.com/v1`、模型 `voyage-4-large`，设置里可改，页面上写明哪种密钥用哪个地址（A-1）；我们总是显式传地址。
- 送去的文字是「文章标题 › 小节标题」加空行加片段正文。生成文档用 `inputType: "document"`，查询用 `"query"`。
- 每批不超过 100 个片段、不超过 6 万字（voyage-4-large 一次最多 12 万 token；中文一个字大约一个 token，留了余量）；失败重试 2 次（SDK 的重试），还失败就任务报错，已完成的批次保留。
- 错误：`VoyageAIError` 按 `statusCode` 分：401 密钥不对；429 太频繁或额度不够；5xx 服务暂时不可用；超时、连不上提示检查网络和地址。都换成 `ai_error`。
- 测试密钥：生成一个很短的向量，返回维数。

### 7.6 密钥（X-5）

- `settings/secrets.ts` 的 SecretStore 管 `secrets.json` 的读写（原子写、排队）；加解密由装配方传进来（`SecretCipher`：应用传 Electron 的 `safeStorage`，MCP 不传——不读密钥，测试传假的）。
- 存：`safeStorage.encryptString` 的结果转 base64 写进 `secrets.json`。读：主进程里解密，只交给 `ai/client.ts`、`ai/embed.ts`。解不开（换了电脑、钥匙串变了）当作没填：状态也报没填（界面提示重新填），同一个存着的值只记一次日志。
- `safeStorage.isEncryptionAvailable()` 为假时不保存，提示原因。
- 界面只拿到「已填 / 没填」（A-1）；日志里不打印。
- macOS 上加密用的钥匙串条目归应用所有。不签名的应用升级后，系统可能再次询问是否允许访问〔待验证：M6，Mac〕。

---

## 8 MCP 的运行方式（M-1）

- 用官方 SDK 的 v2（`@modelcontextprotocol/server` 2.4）：`serveStdio(工厂)` 起标准输入输出服务，同一个工厂既服务 2025 年那版协议的 `initialize` 开场（Claude Code 现在用的），也服务 2026-07-28 版的；工具用 `registerTool(名字, { title, description, inputSchema: z.object(…), annotations }, 回调)` 登记，参数用 zod 4 校验（和 core 同一个 zod）。
- 构建：`packages/mcp` 用 esbuild 打成一个文件 `dist/sololog-mcp.mjs`（依赖都打进去，目标 node24：Electron 45 里是 Node 24.22，带完整的 ICU，`Intl.Segmenter` 能用）；electron-builder 把它放进安装包的 `resources/mcp/`（不进 asar）。打包脚本先构建它。
- 运行：用应用自己的程序以 Node 方式运行它。环境变量 `ELECTRON_RUN_AS_NODE=1`，命令是应用的可执行文件，参数是这个脚本。所以不用另装 Node，版本也和应用一致；VS Code 的命令行用的是同一种做法。
  - 因此打包时不关 Electron 的 `RunAsNode` 开关（fuse）。
- 设置的「外部工具」页（C-8）显示这台电脑上的完整命令，例如 Claude Code：

  ```
  claude mcp add --env ELECTRON_RUN_AS_NODE=1 --transport stdio --scope user sololog -- "<应用程序>" "<resources>/mcp/sololog-mcp.mjs"
  ```

  应用用的不是安装版默认的数据目录（开发模式的 `SoloLog-dev`、环境变量 `SOLOLOG_DATA_DIR`）时，命令和配置里再加一个 `--env "SOLOLOG_DATA_DIR=<应用现在的数据目录>"`，页面上说明：不然 MCP 读的是安装版的设置，打开的是另一个仓库（M5 核查：开发时会打开真实仓库）。`platform.ts` 按 `resolveDataDir({ dev: false })`（不看环境变量）比较。

  按 Claude Code 的文档（code.claude.com/docs/en/mcp，2026-11-24 核对）：`claude mcp add [选项] <名字> -- <命令> [参数…]`，`--env`、`--transport`、`--scope` 这些选项放在名字前面；`--` 后面的原样交给服务（`--vault`、`--read-only` 要写在 `--` 后面）。名字不能紧跟在 `--env KEY=value` 后面（会被当成又一个 KEY=value），中间隔一个别的选项。`--scope user`：登记在用户这一级，所有项目里都能用（默认的 local 只在当前项目里）。〔待验证：M5〕在 Claude Code 里实际登记一次（要你做）。
  - 拼命令的是 `app/src/main/mcpCommand.ts`，引号按这台电脑的命令行加：Windows 用双引号（PowerShell、cmd 都认，Windows 的路径里不会有双引号）；macOS 用单引号（zsh 的双引号里 `$`、`!` 会被展开），里面的单引号写成 `'\''`。
  - Windows 的双引号里 PowerShell 会展开 `$变量`、把反引号当转义符，cmd 会展开 `%变量%`：路径里有这几个字符时页面提示改用配置文件的写法（M5 核查实测过 PowerShell 5.1）。
  - 用 npm 装的 claude 在 PowerShell 里是 `claude.ps1`，PowerShell 调脚本时会吞掉 `--`：不加参数时不影响（名字、程序、脚本照样按位置认），加 `--vault`、`--read-only` 时会被当成 claude 自己的选项。页面上建议加参数时用配置文件的写法。
  - 不给 `claude mcp add-json` 的写法：它要在命令行里传一整段带双引号的 JSON，Windows PowerShell 5.1 把参数交给外部程序时会吞掉里面的双引号。要 JSON 的地方给配置文件的写法（`{"mcpServers": {"sololog": {"command", "args", "env"}}}`），贴进文件，不经过命令行。
- 开发时：`npm run mcp -- --vault <路径>`，用 Node 直接跑源码（Node 24 能直接跑 TS：项目开了 `erasableSyntaxOnly`），数据目录用开发版的（`SoloLog-dev`）。
- 用哪个内容仓库（M-1）：`--vault` 给了就用它（相对路径按当前目录算），只在内存里，不写进设置；给了却是空的（配置里用了没设的变量）报错退出，不悄悄换成设置里的；没给用应用设置里的；都没有就在标准错误里写明原因、退出（退出码 1）。数据目录和应用的一样（`SOLOLOG_DATA_DIR` 也认）：读设置、读索引缓存，都不写——设置文件坏了也只记日志，不像应用那样另存一份（M5 核查）。
- 标准输出只走协议的消息：日志写标准错误。标准输入关了（客户端退出；Windows 上 Claude Code 先关标准输入，300 毫秒后还在就结束整个进程树）就退出：MCP 关的时候没有要写的（不写缓存、不写设置），只等进行中的新建、修改写完（最多 3 秒），不等监听、索引线程收尾。收到 SIGINT、SIGTERM 时，atomically 依赖的 when-exit 会清掉临时文件后直接结束进程，我们的收尾不一定跑得完，也无妨。
- 索引在 worker 线程里（`WorkerIndex`，和应用一样），主线程只管协议：146MB 的缓存在主线程上 `JSON.parse`、建索引都会让协议的消息等好几秒（M5 核查：最慢 4.9 秒、6.2 秒）。单文件既当主程序也当 worker：`isMainThread` 时起服务，否则 `serveIndexInWorker()`；`new Worker(new URL(import.meta.url), { workerData: { dataDir, writeCache: false } })`，所以不用另带一个文件，跑源码时也一样。
- 目录树（`list_tree`、按目录搜索、新建都要用）启动后先扫一遍；同时来的几次调用等同一次扫描，不各扫一遍（M5 核查：3000 篇、没有缓存时几十次一起扫，第一次要等 10 秒）。
- 开场的 `initialize` 不等索引；`search_notes`、`list_tags` 最多等 30 秒，还没建好就写明进度，让外部工具稍后再试。应用打开过这个仓库时直接读它的缓存，只补改过的文章。
- 实测（2026-11-24，2950 篇，dev-vault 复制 10 份，核查者的脚本）：连上 11～16 毫秒；有应用的缓存（146MB）时，载入缓存期间别的工具最慢 6 毫秒应答，载入中关标准输入 17～105 毫秒退出；没有缓存时自己建要 80 多秒（295 篇约 8 秒），期间 `list_tree` 最慢 0.66 秒（第一次扫目录树）、中位数 2 毫秒，建到一半关标准输入 51 毫秒退出。
- MCP 进程里没有 safeStorage，所以不读密钥、不调模型、不做语义搜索；也没有回收站，所以没有删除类的工具（M-2 本来也没有）。

---

## 9 安全（X-3、X-5、X-6）

- 窗口：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`。
- CSP：`default-src 'self'; script-src 'self' '<图表沙箱页的 sha256>'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src blob:`。写在界面 `index.html` 的 `<meta http-equiv="Content-Security-Policy">` 里，由 `electron.vite.config.ts` 里的小插件生成：开发模式另放开 Vite 热更新的 `ws://127.0.0.1:5173` 和转到 `app:` 的图片。`style-src` 要 `'unsafe-inline'`，因为 Mermaid 的 SVG 里带 `<style>`。
- 图表（Mermaid 等）：Marko 2.0 在库自带的沙箱页里画——图表库全部内联在一个 HTML 里，用 blob: 地址放进 `sandbox="allow-scripts"` 的 iframe（源是不透明的，读不到界面，也拿不到预加载给的接口），Mermaid 用 `securityLevel: "strict"`；画好的 SVG 交回正文，经 Marko 的 DOMPurify 过滤后显示。blob: 的页面继承界面的 CSP，所以放开 `frame-src blob:`，并按哈希只放行沙箱页里那一段内联脚本（不开 `'unsafe-inline'`）。哈希在构建时从装好的 Marko 里算（读 `dist-lib/_virtual_marko-diagram-sandbox-*.js` 导出的 HTML），换了 Marko 自动跟着变；找不到沙箱页时构建报错（Marko 换了画图表的办法，要回来看这里）。2026-11-24 验证：Marko 2.0 的 Mermaid、公式（MathJax）、代码高亮在这条策略下都正常，开发副本「架构总览」的 6 张图都画出来，控制台没有报错（1.x 时的两条 path `NaN` 报错没有了）。
- 文章里的 iframe：Marko 2.0 只留 `https:` 的、放进沙箱（嵌入视频用），但 `frame-src` 不放行外部的，显示不出来（M1 起就是这样；开发副本里有 1 篇嵌了 B 站视频）。
- 导航：`will-navigate` 一律阻止（界面是单页的，换文章只改 `#` 后面的部分，不算导航）；`setWindowOpenHandler` 一律拒绝；`http`、`https`、`mailto` 交给 `shell.openExternal`（R-5）。
- 内容资源的响应带 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` 和 `X-Content-Type-Options: nosniff`：仓库里的 SVG 当图片显示不受影响，万一被当成页面打开也跑不了脚本、连不了网。
- 安装版不认环境变量 `ELECTRON_RENDERER_URL`，免得窗口被指到别处。所有模式都不认 `ANTHROPIC_BASE_URL`、`ANTHROPIC_CUSTOM_HEADERS`、`ANTHROPIC_LOG`，安装版 Anthropic 固定用官方地址（7.1 节）。
- 关窗口、退出（E-4）：界面在 `beforeunload` 里同步判断有没有未保存的修改，有就拦下；主进程在 `will-prevent-unload` 里弹系统对话框问，选「放弃修改」就照常关（Electron 文档的做法）。不让界面把「有没有未保存」异步报给主进程：刚放弃修改就关窗口时，主进程还没收到，会多问一次。
- 权限：`setPermissionRequestHandler` 只允许剪贴板写入，其余拒绝。
- IPC：electron-trpc 的 `allow` 校验发送方，tRPC 校验参数（4.1 节）；路径按 3.1 节检查；`shell.openExternal` 只接受三种协议。
- 文章里的 HTML、图表交回的 SVG 由 Marko 用 DOMPurify 清理，脚本不执行。
- AI 的回答（`features/assistant/answerHtml.ts`）：markdown-it 不认 HTML、关掉图片语法，DOMPurify 只放行排版用得到的标签和属性（没有 `img`、`video` 这类会自己加载的，没有 `style`）。回答里的外链图片会自动去请求模型给的地址、把问题和片段带出去（知识库里藏一段提示词注入就能做到），所以只显示成链接文字，要点了才由系统浏览器打开（X-6）。CSP 的 `img-src` 放行 http(s)（正文里的外链图片要显示），拦不住这一条，靠渲染这一步挡。
- 不开端口：安装版没有任何监听；开发模式只有 electron-vite 的开发服务器，只监听 `127.0.0.1`。
- 联网只有 X-6 列的几种。

---

## 10 功能编号 → 模块

每条功能列出主要落点，括号里写它在那里管什么。做法看 features.md 的要点和本文件对应的节。

### 知识库（K）、文库（L）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| K-1 内容仓库 | `settings/store.ts`（检查）、`context.ts`（按仓库装配） | `router.ts` | `features/onboarding` |
| K-2 首次使用 | — | `platform.ts`（文件夹选择器） | `features/onboarding` |
| K-3 外部改动 | `vault/watcher.ts`、`vault/tree.ts` | `router.ts`（订阅） | `stores/doc.ts`（重载还是冲突）、`features/editor`（冲突窗口） |
| K-4 路径与类型 | `vault/paths.ts` | `protocol.ts` | — |
| K-5 重新加载 | — | — | `shell/`（命令） |
| L-1～L-3 目录树、排序、展开 | `vault/tree.ts` | — | `features/library`、`stores/vault.ts` |
| L-4 过滤 | — | — | `features/library`（ElTree 的过滤；上层目录匹配的规则在 `treeUtils.ts`） |
| L-5、L-6、L-13 特殊目录、空目录、私有标记 | `vault/tree.ts` | — | `features/library` |
| L-7～L-10 新建、重命名、移动、删除文章 | `vault/docs.ts`、`vault/template.ts`、`contract/names.ts` | `platform.ts`（回收站）、`menu.ts`（右键） | `features/library` |
| L-11、L-12 目录管理、目录属性 | `vault/sections.ts` | 同上 | `features/library` |

### 阅读（R）、编辑（E）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| R-1、R-2 正文、图片 | `vault/docs.ts`（读）、`vault/assets.ts`（读资源） | `protocol.ts` | `features/reader`（Marko） |
| R-3、R-4 大纲、进度 | — | — | `features/reader` |
| R-5 链接与锚点 | — | `window.ts`（外链） | `features/reader` |
| R-6～R-8 首页、特殊页、页脚 | `vault/docs.ts`（种类） | — | `features/reader` |
| R-9 导航记录 | `settings/state.ts`（上次打开） | — | `shell/`（路由） |
| R-10 加载与出错 | — | — | `features/reader`、`features/library` |
| E-1、E-2、E-5 模式、编辑、重置 | — | — | `features/editor`、`stores/doc.ts` |
| E-3、E-6 保存、冲突 | `vault/docs.ts`、`vault/frontMatter.ts`、`util/`（原子写） | — | `features/editor`（冲突窗口） |
| E-4 未保存保护 | — | `window.ts`（`will-prevent-unload` 时问） | `stores/doc.ts` 的 `confirmDiscard()`；换文章由路由守卫问；关窗口时 `beforeunload` 拦下 |
| E-7～E-9 属性、私有、标签 | `vault/docs.ts`、`vault/frontMatter.ts`、`vault/tree.ts`（已有标签） | — | `features/editor`（属性页签） |
| E-10 插入图片 | `vault/assets.ts`、`jobs/process.ts`（上传命令） | — | `features/editor` |
| E-11 Typora | `typora.ts` | — | `features/editor` |
| E-12 编辑首页和目录页 | `vault/docs.ts` | — | `features/editor` |

### 搜索（S）、任务（J）、上传发布备份（P）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| S-1 全文搜索 | `index/chunk.ts`、`index/tokenize.ts`、`index/service.ts`、`index/worker.ts` | `router.ts`（进度的订阅） | `features/search` |
| S-2 快速打开 | `index/service.ts`、`settings/state.ts` | — | `features/search` |
| S-3、S-4 标签、链接 | `index/service.ts`、`index/chunk.ts`（链接） | — | `features/search` |
| S-5 命令面板 | — | — | `shell/commands.ts` |
| S-6 快速记录 | `vault/docs.ts`、`vault/inbox.ts` | — | `features/capture` |
| S-7 语义搜索 | `ai/retrieve.ts`、`index/vectors.ts` | — | `features/search` |
| J-1～J-6 任务 | `jobs/runner.ts`、`jobs/process.ts` | `router.ts`（订阅） | `features/jobs`、`stores/jobs.ts` |
| P-1、P-2 上传、冲突 | `git/upload.ts` | — | `features/jobs` |
| P-3 未上传的改动 | `git/changes.ts` | — | `features/jobs` |
| P-4、P-5 发布、私有检查 | `publish/deploy.ts`、`publish/privateCheck.ts` | — | `features/jobs` |
| P-6 备份 | `backup/backup.ts` | — | `features/jobs` |
| P-7 找不到命令 | `jobs/process.ts` | — | — |

### AI（A）、外部工具（M）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| A-1 模型与密钥 | `ai/service.ts`（测试密钥、状态）、`ai/client.ts`、`ai/embed.ts`、`settings/secrets.ts`、`settings/store.ts` | `index.ts`（safeStorage 交给 core） | `features/settings`（`AiPane.vue`） |
| A-2、A-3 问答、引用 | `ai/service.ts`、`ai/retrieve.ts`、`ai/conversations.ts`、`index/service.ts`（`retrieve`、`chunks`） | `router.ts`（订阅 `ai.event`） | `features/assistant` |
| A-4 写作辅助 | `ai/service.ts` | — | `features/assistant`（浮出的菜单 `AssistBubble.vue`、差异窗口）、`shell/editorSelection.ts`、`shell/AppShell.vue`（命令） |
| A-5 整理建议 | `ai/service.ts` | — | `features/assistant`、`features/editor`（属性页签） |
| A-6、A-11 存为文章、对话记录 | `ai/conversations.ts`、`ai/service.ts`、`vault/docs.ts`、`vault/inbox.ts` | — | `features/assistant` |
| A-7 改动要确认 | — | — | `components/` 的差异视图 |
| A-8 向量 | `ai/service.ts`（任务、后台补）、`ai/embed.ts`、`index/vectors.ts`、`jobs/runner.ts` | — | `features/settings`、`features/jobs` |
| A-9 私有文章与 AI | `ai/retrieve.ts`、`ai/service.ts`、`index/vectors.ts` | — | `features/assistant` |
| A-10 用量 | `ai/client.ts` | — | `features/assistant` |
| M-1～M-5 MCP | `context.ts`（mode: 'mcp'）、`vault/*`、`index/*`；mcp 的 `main.ts`、`server.ts`、`tools.ts` | `router.ts`（`settings.mcpCommand`）、`mcpCommand.ts` | `features/settings`（外部工具页） |

### 设置（C）、界面（U）、桌面（D）、通用（X）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| C-1～C-5、C-7 设置 | `settings/store.ts`、`vault/template.ts`、`vault/inbox.ts` | `router.ts`、`platform.ts`（文件夹选择器） | `features/settings` |
| C-6 导入旧版设置 | `settings/legacy.ts` | `index.ts`（启动时） | — |
| C-8 外部工具 | — | `router.ts`、`mcpCommand.ts`（拼命令）、`platform.ts`（程序和单文件在哪） | `features/settings`（`McpPane.vue`） |
| U-1～U-5 布局、顶栏、消息、对话框、窄窗口 | — | `menu.ts` | `shell/`（Element Plus 的组件） |
| U-6 快捷键 | — | — | `shell/commands.ts`（tinykeys；快捷键统一登记；和 Marko 内部的快捷键冲突的，以 Marko 为准：焦点在正文编辑器里时，Marko 处理了的按键会 `preventDefault`，命令跳过这些按键。只看正文编辑器：目录树这类组件处理方向键时也会 `preventDefault`（不管按没按 Alt），那里 Alt+← 照样是后退） |
| D-1 平台与安装包 | — | `electron-builder.yml` | — |
| D-2、D-3 窗口、单实例 | — | `window.ts`、`index.ts` | — |
| D-4 开发与构建 | — | `electron.vite.config.ts` | — |
| D-5 日志 | — | `log.ts` | — |
| X-1 数据归属 | 2.1 节 | — | — |
| X-2 Hugo 兼容 | `vault/frontMatter.ts`、`vault/sections.ts`、`vault/assets.ts` | — | — |
| X-3 安全 | `vault/paths.ts` | `window.ts`、`ipc.ts`（发送方）、`router.ts`（参数）、`protocol.ts` | — |
| X-4 界面文字 | — | — | 全部 |
| X-5 密钥 | — | `platform.ts` | — |
| X-6 数据外发 | `ai/*`、`git/*`、`publish/*`、`vault/assets.ts` | — | — |
| X-7 离线 | — | — | 各命令的不可用原因 |
| X-8 规模与速度 | `vault/tree.ts`、`index/*` | — | — |

---

## 11 构建、打包、目录

### 11.1 仓库目录

```
SoloLog/
├── package.json             workspaces、脚本
├── package-lock.json
├── tsconfig.base.json
├── eslint.config.js
├── .dependency-cruiser.cjs
├── .editorconfig、.gitattributes、.gitignore
├── CLAUDE.md、AGENTS.md     Claude Code、Codex 的入口，只引用下一行的工作约定
├── .harness/agent-protocol/working-agreement.md  两者共用的工作约定正文
├── vendor/marko-<版本>.tgz   Marko 的包（11.4 节）
├── scripts/
│   ├── update-marko.mjs     在 ../Marko 里打包，替换 vendor/ 里的包和依赖版本（界面用的 Tiptap 包照 Marko 装着的版本）
│   ├── check-editor-deps.mjs 查 Tiptap / ProseMirror 在依赖树里只有一份（11.4 节）
│   └── make-big-vault.mjs   生成 3000 篇的测试副本（X-8）
├── packages/
│   ├── core/                src/、test/
│   ├── app/                 src/、test/、build/、electron.vite.config.ts、electron-builder.yml
│   └── mcp/                 src/、test/
├── docs/                    features.md、architecture.md、refactor-plan.md
└── .local/                  不进 git：开发用的内容仓库副本 dev-vault/，AI 编程工具画的图 diagrams/
```

`.gitignore`：`node_modules/`、`packages/*/dist/`、`packages/app/out/`、`packages/app/release/`、`.local/`、`test-results/`、`zz-*.spec.ts` 和 `zz-*.test.ts`（临时核查用的测试，用完删掉）、`.claude/settings.local.json`（Claude Code 本机的权限设置）。

全部文本文件 UTF-8 无 BOM、LF 换行（`.editorconfig`、`.gitattributes`）。

### 11.2 脚本

| 脚本 | 作用 |
|---|---|
| `npm run dev` | 开发模式启动应用（D-4） |
| `npm run mcp -- --vault <路径>` | 开发时跑 MCP（直接跑源码） |
| `npm run build:mcp` | 把 MCP 打成 `packages/mcp/dist/sololog-mcp.mjs`（esbuild；打包脚本会先跑它） |
| `npm run check` | 类型检查（core、主进程、界面、端到端四份 tsconfig）、ESLint、dependency-cruiser、Tiptap / ProseMirror 只有一份 |
| `npm test` | Vitest（core、mcp、主进程和界面的纯逻辑） |
| `npm run e2e` | Playwright 启动应用的冒烟测试 |
| `npm run pack:win` | Windows 安装包（在 Windows 上打） |
| `npm run pack:mac` | macOS 安装包（在 Mac 上打） |
| `npm run marko:update` | 更新 Marko 的包，把界面用的 Tiptap 包换成 Marko 装着的版本，再查一遍只有一份 |

### 11.3 打包（D-1）

- electron-builder：`appId` `com.chaincode.sololog`，`productName` `SoloLog`；Windows NSIS（按用户安装，可以选目录）；macOS dmg，arm64。
- 安装包里：主进程、预加载、界面的构建产物（asar），`resources/mcp/`，图标。没有文章。
- macOS：Apple 芯片上的程序至少要有 ad-hoc 签名，打包配置按这一点处理；不做公证〔待验证：M3，Mac〕。
- 不做签名证书、自动更新（X-6）。

### 11.4 Marko 依赖

- `vendor/marko-<版本>.tgz` 是在 Marko 仓库里 `npm run build:lib` 之后 `npm pack` 出来的包；`package.json` 写 `"marko-editor": "file:vendor/marko-<版本>.tgz"`。换电脑、在 CI 上都能装，不依赖同级目录。
- 更新：`npm run marko:update`（要求 `../Marko` 存在）。现在用的是 2.0.0（2026-11-24，Marko 的提交 `ec8d153`；之后的两个提交只改了它自己桌面版的发布流程）：编辑器从 CodeMirror 换成了 Tiptap 3（ProseMirror），整篇都渲染出来；对外的组件名、属性、事件、方法和 1.x 相同（Marko 的 K-1）。
- 用到的对外接口（`features/reader/ReaderView.vue`）：
  - 组件 `MarkoMarkdownBody` 和它导出的类型；
  - 属性：`modelValue`、`readOnly`、`settings`、`host`（`filePath` 不传：2.0 里它只在宿主没给 `openLink` 时用来解析链接）；
  - `settings`：`theme`（跟着系统的深浅，U-1）；`keyBindings` 里把源码模式（Ctrl+/）、专注模式（F8）、打字机模式（F9）的键设成 `null`（Marko 不处理）。这三个模式应用里不用：源码模式的编辑器不管只读，在编辑模式里进去、切到阅读模式还能改正文（核查发现），正文视图藏起来以后点大纲、搜索结果滚到小节也都不起作用；模式本身按 Marko 默认的关着；
  - `host`：`resolveUrl`（相对资源地址，3.6 节）、`openLink`（链接，R-5）、`reportError`（插入图片失败的提示）；`saveImage`、`renderDiagram`、`texts` 用默认的（图片走 `imageData` 事件，图表用库自带的沙箱，第 9 节）；
  - 事件：`update:modelValue`、`save`、`imageData`、`outlineChange`（`saveAs`、`open` 不用；给了 `host.openLink` 以后不会再有 `openLink`、`openAnchor`）；
  - 方法：`replaceImagePlaceholder`。
- 用到的 Marko 内部（K-1 没写进对外接口；Marko 改了要同步改这里，端到端测试会先发现）：
  - 句柄上的 `editor()`：编辑器实例（Tiptap 的 `Editor`，类型声明里是 `unknown`；Marko 的源码注释里写明是给应用界面用的）。界面装自己的插件（下一条）、AI 写作取选区和写回、浮出的 AI 写作菜单（7.3 节）都靠它。Tiptap、ProseMirror 从开发依赖 `@tiptap/core`、`@tiptap/pm` 来，浮出的菜单用 `@tiptap/vue-3`、`@tiptap/extension-bubble-menu`。界面造的 `Plugin`、`Decoration` 要和 Marko 用的是同一份（两份的话过不了 Marko 那份的 `instanceof`，标题的 id、锚点都会坏），Tiptap 的包之间又按确切的版本号互相依赖：这四个包都写成 Marko 装着的那个 Tiptap 版本（它构建、测试用的就是这个；`npm run marko:update` 换包时同步）。`npm run check` 里的 `scripts/check-editor-deps.mjs` 按 package-lock.json 查这几个包各只有一份（版本不一样时 npm 安装就报冲突；硬装的话会多出一份，这里查得到）。
  - `features/reader/readerPlugin.ts`：注册到编辑器上的 ProseMirror 插件（`registerPlugin`，放在最前面；换文档时 Marko 沿用编辑器的插件列表建新状态，插件不会丢）。
    - 标题的 `id`：Marko 的标题渲染成没有 `id` 的 `<h2>` 这样，大纲的 `id` 由 `outlineChange` 给。第 n 个大纲项就是文档里的第 n 个 `heading` 节点（和 Marko 自己的 `jumpToAnchor` 一样按文档顺序数，进引用、列表，不进文本块），用节点装饰加上 `id="heading-<锚点>"`（加前缀免得和界面里别的元素重名，比如标题叫「app」）。点大纲（ElAnchor）、随滚动高亮、带锚点打开、搜索结果滚到小节都按这个 `id` 找标题（R-3、R-9、S-1）。
    - 本文锚点的链接：Marko 自己处理 `#标题`（光标移到标题、滚到看得见为止），不交给宿主，做不到 R-5 的「平滑滚过去、地址里记下锚点」。插件按 Marko 打开链接的规则（Ctrl 或 ⌘ 加单击），在它之前拦下 `a.md-link` 里 `href` 以 `#` 开头的，交给界面。键盘的「打开链接」（Ctrl+Shift+O）不拦，照 Marko 的做法跳。
  - 节点名 `heading`、链接元素的类名 `md-link`（上一条）、命令 `insertText`（7.3 节）、图表沙箱页的文件名（第 9 节，算 CSP 的哈希）。
  - 端到端测试经 `.ProseMirror` 元素上的 `editor` 属性（Tiptap 挂上的）改选区。
- 1.x 时记下的缺口（refactor-plan.md 第 10 节「等 Marko 重构完再核查」），换成 2.0 以后（2026-11-24 核对）：
  - 点大纲滚到标题、随滚动高亮（R-3），带锚点打开（R-9），搜索结果滚到小节（S-1）：2.0 整篇都渲染，标题元素都在页面里，加上 `id`（上面的插件）就够了，不需要 `jumpToLine`、`lineTop`。
  - Ctrl+单击链接（R-5）：能打开了；给了 `host.openLink`，跨文章的链接也带着锚点。
  - Mermaid 的 path `NaN` 报错没有了；`securityLevel` 是 `strict`，而且在沙箱里画。
  - 取选区、替换（A-4）：有了编辑器实例，但还没有对外的按原文取选区、替换的接口：只能在一个文本块里、或连着的几段正文里用（7.3 节）。
- 〔Marko 事项〕（建议 Marko 做，做了这边就能去掉对内部的依赖）：
  - 把 `editor()` 写进 K-1 的对外方法，或者把下面几样做成正式的接口；
  - 渲染标题时带上大纲的 `id`（或在句柄上给 `scrollToHeading(id)`）；
  - 宿主给了 `openLink` 时，本文锚点的链接也交给宿主；
  - 选区的 Markdown 原文和按原文替换：导出它内部已有的 `getMarkdownWithSelection`、`selectSource`（7.3 节）；
  - 只读时源码模式也只读（现在只调 `setEditable`，源码模式的编辑器不看它）；
  - 跨块的替换事务（从标题开头选到下一段再 `tr.insertText`）会让 Marko 的 `appendTransaction` 报 `RangeError: Position NaN`。正常输入、粘贴走它自己的命令碰不到，宿主直接发事务时会碰到。
  - `settings.theme` 变了（跟着系统切换深浅，U-1）时，已经画好的图表不按新主题重画（图表块只在源码变了时才画），要重新打开文章。应用这边不绕：能做到的办法要么在 Tiptap 背后换视图的 `nodeViews` 让它重建，要么重建整个组件（闪一下，编辑时丢撤销历史）。
  - 表格里改过的那一行按 Marko 自己的格式重写，去掉对齐用的空格（`| 甲     | 第一行       |` 改一格后是 `| 甲z | 第一行 |`），别的行不动。所以在带对齐空格的表格里改一个字再改回去，仍算有未保存修改（E-2），保存时这一行也跟着变（E-3）；撤销能回到原样。应用这边不绕。

---

## 12 测试策略

### 12.1 分层

| 层 | 工具 | 测什么 | 怎么隔离 |
|---|---|---|---|
| core 单元 | Vitest | 路径规则（含改写的 5 个旧测试）、文件名整理、front matter（样本，加真实仓库副本的往返）、目录树的标题和排序、保存与冲突、目录操作、watcher 的合并和自己写入的识别、切词与搜索、片段、RRF、任务运行器（取消、互斥、日志上限）、上传（临时 git 仓库加本地裸仓库当远端，含冲突）、发布与私有检查（假 hugo）、备份、设置的导入 | 临时目录；假的 SecretStore、Trash；假 hugo 是一个 Node 脚本（写文件、按参数输出 CSV） |
| AI 流程 | Vitest | 问答的请求组装（document 块、引用对照、跨轮的 document_index）、流式事件、停止、拒绝、中途换模型、错误翻译、结构化输出的解析、对话记录只追加；向量的增量、分批、失败后接着做、换模型重做、后台补；语义搜索 | 在 HTTP 这一层做假：两个 SDK 都接受自定义的 `fetch`，测试给一个按脚本返回 SSE 事件、Voyage 返回的假 `fetch`（`test/fixtures/fake-ai.ts`，中止信号的行为和真的一样），走真实的 SDK 解析、重试；不调真接口 |
| mcp | Vitest | 六个工具的参数和结果、版本号冲突、只读模式、不能写首页和目录页、目标目录不存在；用标准输入输出真的起一个进程（源码）登记、调用、关掉标准输入后退出；打出来的单文件用应用的 Electron 以 Node 方式跑得起来 | 进程内的用 SDK 的 `InMemoryTransport.createLinkedPair()` 连服务端和客户端；core 用临时目录 |
| 主进程 | Vitest | 路由：参数校验、报错的中文和错误码、外链的协议；发送方校验；协议的路径检查 | 路由用 tRPC 的 `createCaller` 直接调，core 用临时目录，平台能力用假的 |
| 界面 | Vitest | 目录树的规则（过滤时上层目录匹配、默认展开、特殊目录）、命令的可用条件、地址换算、AI 写作的选区（哪些能用、结果怎么规整） | 只测纯逻辑；Element Plus 组件本身不测 |
| 端到端 | Playwright（Electron） | 冒烟：用示例仓库启动，浏览、设置、编辑保存、新建、搜索；AI 助手、写作辅助、整理建议、生成向量、语义搜索 | 示例仓库由 `e2e/launch.ts` 在临时目录里生成（目录名带中文和空格）；数据目录用临时目录；AI 用测试里起的本地假服务（环境变量 `SOLOLOG_ANTHROPIC_BASE_URL` 指过去，只有没打包时认；向量服务的地址在设置里填它），回同样的假事件 |
| 人工 | — | 每个里程碑按 features.md 的要点逐条核对；发布和 macOS 相关的在 Mac 上 | 开发副本 |

### 12.2 约定

- `npm run check`、`npm test` 通过才能提交。
- 测试名里写功能编号（如 `E-6 版本号对不上时不写文件`），方便对照 features.md。
- 测试不碰真实的内容仓库。front matter 往返测试读环境变量 `SOLOLOG_TEST_VAULT` 指向的副本，没设就跳过。
- 不花 AI 额度：自动测试里模型和向量服务都是假的；要用真接口试，先问你。
