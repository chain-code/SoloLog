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
| 界面 | Vue 3 + Vite + Pinia + Vue Router（hash 模式）+ Reka UI（无样式组件）+ lucide 图标 | 样式自己写，沿用旧版的配色和间距（1.7 节） |
| 编辑器 | Marko（`marko-editor`） | 打好的包放在本仓库 `vendor/`，固定版本（11.4 节） |
| 校验 | zod | 接口的参数和返回值、设置文件、AI 的结构化输出 |
| front matter | `yaml`（Document 模型） | 改字段时保留注释、顺序、引号风格（3.2 节） |
| 全文索引 | MiniSearch + `Intl.Segmenter` | 纯 JS，不用原生模块（6.2 节） |
| AI | `@anthropic-ai/sdk`（官方 TS SDK）；向量服务用 `fetch` 调 Voyage AI 的接口 | 只在主进程里调用（第 7 节） |
| MCP | `@modelcontextprotocol/sdk`（官方 TS SDK），标准输入输出 | 第 8 节 |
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

---

## 1 进程与包

### 1.1 进程

```
┌─────────────────────────── 应用（Electron） ───────────────────────────┐
│  界面进程（Vue，沙箱）                                                   │
│     │  window.sololog.invoke / on（预加载，contextBridge）               │
│     ▼                                                                   │
│  主进程：窗口、菜单、IPC、app:// 协议、密钥、回收站、文件选择、日志         │
│     │  直接调用                                                         │
│     ▼                                                                   │
│  core ─── 索引 worker（worker_threads：全文索引、向量）                  │
│     │  拉起子进程                                                       │
│     ▼                                                                   │
│  git、hugo、Typora、图片上传命令                                         │
└─────────────────────────────────────────────────────────────────────────┘
┌──── MCP（外部工具拉起：应用的程序 + ELECTRON_RUN_AS_NODE=1，第 8 节） ────┐
│  mcp ─── core（同一进程，索引在进程内）                                  │
└─────────────────────────────────────────────────────────────────────────┘
     两边读写同一个内容仓库，靠版本号（3.3 节）和文件监听（3.5 节）协调
```

- 主进程不做重计算：建全文索引、载入索引缓存、向量相似度都在索引 worker 里，主进程只转发请求。读写文件、拉起命令、调 AI 都是异步 IO，留在主进程。
- MCP 是独立进程，不依赖应用开着，和应用之间不直接通信。

### 1.2 三个包

| 包 | 职责 | 运行在哪 |
|---|---|---|
| `@sololog/core` | 全部业务：设置、内容仓库的读写和监听、索引与搜索、任务、上传、发布、备份、AI。子路径 `@sololog/core/contract` 只放纯代码（类型、zod schema、命令和事件的定义、错误码、文件名规则），界面只能引用这个子路径 | 应用的主进程和索引 worker；MCP 进程 |
| `@sololog/app` | Electron 应用：主进程（装配 core、窗口、IPC、协议、平台能力）、预加载、界面 | 桌面 |
| `@sololog/mcp` | MCP 服务：把 core 的几项服务包成 MCP 工具 | 外部工具拉起的进程 |

### 1.3 core 的模块

```
packages/core/src/
├── contract/               纯代码，不引用 Node 和 core 的其他目录
│   ├── commands.ts         界面能调的命令：名字、参数和返回值的 zod schema（4.2 节）
│   ├── events.ts           主进程推给界面的事件（4.3 节）
│   ├── errors.ts           错误码、AppError
│   ├── vault.ts            目录树节点、文章、属性、改动的类型
│   ├── jobs.ts             任务、阶段、日志的类型
│   ├── search.ts、ai.ts、settings.ts
│   └── names.ts            文件名整理（通用规则 5）；界面预览文件名也用它
├── context.ts              装配：createCore({ dataDir, platform, mode })，应用和 MCP 各调一次
├── platform.ts             平台能力的接口：SecretStore、Trash、ExternalOpener（实现由装配时传入）
├── settings/
│   ├── dataDir.ts          应用数据目录的位置（2.3 节），应用和 MCP 共用
│   ├── store.ts            settings.json 读写、默认值、校验（C-1～C-8）
│   ├── legacy.ts           导入旧版设置（C-6）
│   └── state.ts            每个仓库的状态：上次打开、最近打开（R-9、S-2）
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
│   ├── chunk.ts            按标题切片段（6.1 节）
│   ├── tokenize.ts         中英文切词（6.2 节）
│   ├── fulltext.ts         全文索引、快速打开、缓存、增量更新（S-1、S-2）
│   ├── meta.ts             标签、链接、反向链接（S-3、S-4、E-9 的已有标签）
│   ├── vectors.ts          向量的存储、增量、相似度（S-7、A-8，6.4 节）
│   ├── service.ts          SearchIndex 接口和进程内实现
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
│   ├── client.ts           Anthropic 请求：流式、取消、错误翻译、拒绝的处理、用量（7.1 节）
│   ├── embed.ts            向量服务请求（7.5 节）
│   ├── retrieve.ts         语义搜索、混合检索（S-7、A-2，6.5 节）
│   ├── ask.ts              问答与引用（A-2、A-3，7.2 节）
│   ├── assist.ts           写作辅助（A-4，7.3 节）
│   ├── organize.ts         整理建议（A-5，7.3 节）
│   ├── conversations.ts    对话记录、存为文章（A-6、A-11，7.4 节）
│   └── prompts/            各流程的系统提示词（.md 文件）
└── util/                   原子写、哈希、时间格式、CSV、换行符
```

分层规则：

- `contract` 不引用任何别的代码，只用 zod。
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
    │   ├── index.ts            入口：单实例、数据目录、注册协议、装配 core、建窗口（D-2、D-3、C-6）
    │   ├── window.ts           窗口：大小位置记忆、关闭前确认、拦截导航、外链交给系统浏览器（D-2、E-4、R-5）
    │   ├── menu.ts             macOS 的应用菜单、Windows 去掉菜单栏；原生右键菜单（L-8、L-11）
    │   ├── ipc.ts              注册命令：校验发送方、zod 校验参数、调 core、包成结果（4.1 节）
    │   ├── events.ts           把 core 的事件推给界面（4.3 节）
    │   ├── protocol.ts         app:// 协议：界面文件、/vault/ 下的内容资源；开发模式的转接（3.6 节）
    │   ├── platform.ts         平台能力的 Electron 实现：safeStorage、shell.trashItem、shell.openExternal
    │   ├── dialogs.ts          系统文件夹选择器（C-1、K-2）
    │   └── log.ts              日志（D-5）
    ├── preload/index.ts        exposeInMainWorld('sololog', { invoke, on })；不含业务
    └── renderer/
        ├── index.html、main.ts、App.vue
        ├── api/                invoke 的类型化封装：类型来自 @sololog/core/contract，失败换成 AppError
        ├── shell/              外壳：布局、顶栏、左右侧栏的页签、消息、对话框、命令登记与命令面板、快捷键、导航（U-1～U-6、S-5、R-9）
        ├── features/
        │   ├── onboarding/     首次使用（K-2）
        │   ├── library/        文库：目录树、过滤、拖拽、右键、新建/重命名/移动/删除、目录属性（L-*）
        │   ├── reader/         阅读：Marko 正文、大纲、进度、链接与锚点、首页、特殊页、页脚（R-*）
        │   ├── editor/         编辑：模式、保存、重置、冲突、属性、私有、标签、插入图片、Typora（E-*）
        │   ├── search/         全文、语义、快速打开、标签、链接（S-1～S-4、S-7）
        │   ├── capture/        快速记录（S-6）
        │   ├── jobs/           任务面板、状态、未上传的改动、私有检查的结果（J-*、P-*）
        │   ├── assistant/      AI 助手、引用、写作辅助菜单、整理建议、存为文章（A-*）
        │   └── settings/       设置窗口各页（C-*、A-1）
        ├── components/         多个功能共用的：对话框、差异视图、标签输入、锁图标、日志视图
        ├── stores/             Pinia：vault（目录树、展开状态）、doc（当前文章、正文、未保存、版本号、模式）、jobs、ui（消息、对话框）
        └── styles/             tokens.css（颜色、字号、间距的变量）、base.css
```

界面的规则：

- `features/` 之间不互相引用。一个功能要触发另一个功能的事，经命令登记（`shell/commands.ts`）或共用的 store。
- 只有 `api/` 调 `window.sololog`；组件和 store 只调 `api/`。
- 每个操作登记成一个命令：`{ id, title, shortcut?, when() → 可用 | 不可用的原因, run() }`。顶栏按钮、菜单、快捷键、命令面板都执行登记的命令，可用条件和鼠标提示的原因都来自这里（S-5、U-2）。
- 导航用 Vue Router 的 hash 模式：`#/doc?path=<文章路径>&anchor=<锚点>`，首页是 `#/`。后退、前进就是路由的后退、前进（R-9）。
- 「当前有未保存修改」的确认（通用规则 3）由 `stores/doc.ts` 的 `confirmDiscard()` 统一做，各功能调用它。

### 1.5 mcp 的模块

```
packages/mcp/src/
├── main.ts         入口：解析参数（--vault、--read-only）、装配 core（mode: 'mcp'）、起标准输入输出服务（M-1、M-4）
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
| `core/contract` | zod | 其余一切 |
| `core` 其余 | `contract`、Node 内置、yaml、minisearch、Anthropic SDK | `electron`、`app`、`mcp` |
| `app/main` | `core`、`electron` | `renderer` 的源码 |
| `app/preload` | `contract`（只引类型）、`electron` 的 contextBridge 和 ipcRenderer | `core` 其余、Node 内置 |
| `app/renderer` | `contract`、Vue 生态、`marko-editor`、Reka UI、lucide | `core` 其余、`electron`、Node 内置 |
| `mcp` | `core`、MCP SDK | `electron`、`app` |

`core` 的 `package.json` 用 `exports` 分出 `.` 和 `./contract` 两个入口。

### 1.7 界面规范

- 布局按 U-1、U-2：顶栏，下面左侧栏、正文、右侧栏三栏；窄窗口（宽度 < 56rem）时左右侧栏变成抽屉（U-5）。
- 颜色沿用旧版 `global.css` 的变量：`--bg`、`--panel`、`--border`、`--text`、`--muted`、`--accent`、`--accent-strong`、`--accent-soft`，再补上成功、警告、危险三种状态色。组件里不写死颜色、字号、圆角，只用 `tokens.css` 的变量。
- 文字全部中文（X-4）。
- 不可用的按钮是灰的，鼠标移上去显示原因（来自命令登记）。
- 危险操作的确认按钮用危险色，默认焦点在「取消」（U-4）。
- 右键菜单用系统原生菜单（主进程 `Menu.popup`，命令 `menu.popup`）；对话框、下拉、提示、组合框、页签用 Reka UI 加自己的样式。
- 正文的样式由 Marko 提供，外壳只定正文区的宽度和边距。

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
| 窗口大小和位置 | 每台电脑 | `<数据目录>/window-state.json` | — |
| 每个仓库的状态：上次打开、最近打开 | 每台电脑 | `<数据目录>/vaults/<仓库 ID>/state.json` | — |
| 全文索引缓存 | 每台电脑，只由应用写 | `vaults/<仓库 ID>/fulltext.json`；删掉会自动重建 | — |
| 向量 | 每台电脑 | `vaults/<仓库 ID>/vectors/`：`chunks.json`（片段的路径、标题、哈希、位置）、`vectors.f32`（连续的 float32）；删掉要重新生成 | — |
| 对话记录 | 每台电脑 | `vaults/<仓库 ID>/conversations/<对话 ID>.json`（7.4 节） | — |
| 任务记录 | 主进程内存 | 最近 30 个，应用退出就没了（J-6） | — |
| 日志 | 每台电脑 | `<数据目录>/logs/main-<日期>.log`，留 14 天（D-5） | — |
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
- 旧版 Rust 的 5 个测试（类型白名单、拒绝任意扩展名、读嵌套目录里的图片、拒绝 `..` 和目录、拒绝链接到 `docs/` 外面）改写到 `core/test/vault/paths.test.ts`。

### 3.2 front matter（E-3、E-7、X-2）

- 拆分：文件开头的 `---` 行，到下一个单独成行的 `---` 为止（允许 `\r\n`，和旧版一样）；没有就是没有 front matter。
- 读字段：用 `yaml` 解析成 Document，取 2.2 节的字段。解析失败时当作没有字段，正文照常显示，属性面板提示「front matter 格式有误」，改属性的操作不可用。
- 改字段：在 Document 上 `set` 或 `delete` 这一个字段，再转回文本。其余字段、注释（如模板里的 `# bookToc: true`）、顺序、引号风格由 `yaml` 保留。〔待验证：M2〕用真实仓库副本的全部 295 个文件做往返测试：不改字段时读出再写回逐字节不变；只改一个字段时差异只在那一个字段上。做不到的写法改为按行修改。
- 补默认：没有 front matter 的文件，第一次保存或改属性时按模板（C-2）补上，和正文之间空一行（E-3）。
- 换行符：写回时整个文件统一用原文件的换行符。

### 3.3 保存：版本号、原子写（E-3、E-6、M-3）

- 版本号：文件全部字节的 sha256 前 16 位。`doc.read` 带回；`doc.save`、`doc.setProps`、MCP 的 `update_note` 必须带上。
- 保存正文：读出文件现在的内容 → 算版本号，和带来的不一样就返回 `conflict`（附现在的版本号）→ 用文件**现在的** front matter 拼上新正文（改属性和改正文互不覆盖）→ 原子写 → 返回新版本号。
- 冲突窗口的「用我的版本覆盖」（E-6）：界面带上 `details` 里的新版本号重新保存。
- 原子写：在同一个目录写 `.<文件名>.sololog-tmp`，再改名覆盖原文件。Windows 上改名遇到占用（`EPERM`、`EBUSY`）时隔 100ms 重试，5 次还不行就直接覆盖写。临时文件以 `.` 开头，目录树不显示（L-1）。
- 写完把「路径 → 新哈希」告诉 watcher（3.5 节），不触发外部改动的提示。
- `## 1\. 概述` 存成 `## 1. 概述`（E-3）是 Marko 输出的问题，在界面保存之前处理（`features/editor`），不放在 core：MCP 写进来的内容不改。

### 3.4 目录树（L-1～L-6、L-13）

- 打开仓库时扫描 `docs/`：跳过 `.` 开头的；文件只看 `.md`；每个 `.md` 只读开头 16KB 取 front matter（front matter 更长时接着读到结束）。
- 结果常驻主进程内存。watcher 报告变化时只重读变化的文件、重排受影响的那一层，再把整棵树随事件 `vault.changed` 推给界面。
- 节点：`{ key, type: 'section' | 'article', title, path, indexPath?, special?, weight?, flat?, private?, children? }`；排序按 L-2；空目录保留（L-6）。
- 〔待验证：M4〕3000 篇的副本上扫描不超过 1 秒（X-8）。

### 3.5 文件监听（K-3）

- 用 `fs.watch(<仓库>/docs, { recursive: true })`（Windows、macOS 都原生支持递归），另外单独监听根目录的 `_index.md`。不监听 `.git/`。
- 事件先攒着，停 300ms 后处理一次：对攒下的每个路径重新 `stat`、读内容算哈希，分成新增、修改、删除。遇到目录事件，或一次超过 200 个路径（如 `git pull`），整棵树重扫。
- 自己的写入：vault 每次写文件后记下「路径 → 新哈希」，处理事件时哈希相同的跳过。只靠哈希判断，不靠时间窗口。
- 处理完：更新目录树；通知索引增量更新（6.2 节）；推 `vault.changed` 给界面。界面按 K-3 决定重载当前文章还是弹冲突窗口。
- MCP 进程也用同一个 watcher，让它的索引跟上应用里的改动。

### 3.6 资源协议（R-2、X-3）

- 注册一个特权协议 `app`（standard、secure、supportFetchAPI、stream），在 ready 之前登记。界面从 `app://sololog/index.html` 载入。
- 同一个协议下按路径分：
  - `/vault/<相对仓库根目录的路径>`：内容资源。按 3.1 节检查（只放行 `docs/` 下白名单里的类型）后读文件，按扩展名给 Content-Type；
  - 其余路径：界面的构建产物。
- 为什么挂在同一个源下：Marko 按 `filePath` 拼相对图片的路径时用的是字符串拼接（`resolvePathLike`），带协议头的地址（`xx://`）会被拼坏。给它站内绝对路径 `/vault/docs/<文章路径>`，拼出来的 `/vault/docs/<目录>/<图片>` 由浏览器按页面的源解析，就落到这个协议上。旧版给的是 `/content/docs/…`，道理相同。
- 开发模式：界面来自 electron-vite 的开发服务器（`http://localhost:5173`），主进程用 `session.webRequest` 把 `http://localhost:5173/vault/*` 重定向到 `app://sololog/vault/*`。〔待验证：M1〕
- 外链图片（`http`、`https`）Marko 原样输出，直接加载；CSP 放行（第 9 节）。
- Marko 的 `openLink` 给回的是拼好的 `/vault/docs/…` 路径，界面去掉前缀、解码后按文章路径打开（R-5）。

---

## 4 接口

### 4.1 通用约定

- 界面只有两个入口：`window.sololog.invoke(命令, 参数)` 和 `window.sololog.on(事件, 回调)`。命令和事件的名字、schema 都在 `core/contract/`。
- 主进程收到命令：
  1. 校验发送方：`event.senderFrame.url` 的源必须是 `app://sololog`（开发模式另加 `http://localhost:5173`），否则丢弃；
  2. 用 zod 校验参数，不通过返回 `bad_request`；
  3. 调 core，返回 `{ ok: true, data }` 或 `{ ok: false, error: { code, message, details? } }`。不把异常直接抛过 IPC（Electron 会丢掉错误的自定义属性）。
- `api/` 把失败换成 `AppError`（带 `code`），界面按 `code` 分支处理；`message` 是给人看的中文。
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

- 长的操作：命令马上返回 ID（任务 ID、流 ID），过程由事件推送。
- 图片字节用 `Uint8Array` 传，单张最大 20MB。

### 4.2 命令

| 命令 | 参数 → 返回 | 功能 |
|---|---|---|
| `app.info` | → 版本、平台、数据目录、是否开发模式 | D-1 |
| `app.closeAnswer` | `{ allow }` | E-4 |
| `settings.get` | → 设置（不含密钥）、各路径的检查结果 | C-1～C-8 |
| `settings.save` | 设置 → 检查结果；换了内容仓库时重新装配 vault 和索引 | C-1～C-5、C-7 |
| `settings.pickFolder` | `{ title }` → 路径或 null | C-1、K-2 |
| `settings.mcpCommand` | → 登记 MCP 用的程序、参数、环境变量，Claude Code 的一行命令 | C-8、M-1 |
| `secrets.status` | → 各密钥填没填 | A-1 |
| `secrets.set`、`secrets.clear` | `{ name, value? }` | A-1 |
| `secrets.test` | `{ name }` → 成功或原因 | A-1 |
| `vault.status` | → 内容仓库能不能用、缺什么 | K-1、K-2 |
| `vault.tree` | → 目录树 | L-1～L-6、L-13 |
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
| `search.semantic` | `{ q, limit }` → 结果 | S-7 |
| `search.status` | → 索引是否建好、进度；向量是否可用 | S-1、S-7 |
| `meta.tags`、`meta.byTag`、`meta.links` | → 标签及文章数 / `{ tag }` → 文章 / `{ path }` → 链入、链出 | S-3、S-4、E-9 |
| `capture.save` | `{ title?, body }` → 路径 | S-6 |
| `jobs.start` | `{ kind: upload / publish / backup / embed }` → 任务 ID；占用时 `busy` | J-1、J-2、P-1、P-4、P-6、A-8 |
| `jobs.get`、`jobs.list`、`jobs.cancel` | `{ id }` → 任务全量 / → 最近的任务 / `{ id }` | J-1、J-4、J-6 |
| `git.changes`、`git.diff` | → 未提交的改动 / `{ path }` → 差异 | P-3 |
| `publish.deleteStale` | `{ files }` → 删掉的文件 | P-5 |
| `ai.ask` | `{ conversationId?, question, scope, docPath? }` → 流 ID、对话 ID | A-2、A-3 |
| `ai.assist` | `{ action, docPath, selection, before, after, instruction? }` → 流 ID | A-4 |
| `ai.stop` | `{ streamId }` | A-2、A-4 |
| `ai.organize` | `{ docPath }` → 四项建议 | A-5 |
| `ai.conversations`、`ai.conversation`、`ai.deleteConversation` | → 列表 / `{ id }` → 一个对话 / `{ id }` | A-11 |
| `ai.saveAsDoc` | `{ conversationId, messageId?, title, section }` → 路径 | A-6 |

### 4.3 事件

| 事件 | 内容 | 功能 |
|---|---|---|
| `vault.changed` | 新增、修改、删除的路径；新的目录树 | K-3 |
| `index.progress` | 已处理 / 总数、是否建好 | S-1 |
| `job.state` | 任务的阶段、状态、消息、结果 | J-1、J-5 |
| `job.log` | 任务 ID、新增的日志行 | J-3 |
| `ai.delta` | 流 ID、新增的文字 | A-2、A-4 |
| `ai.done` | 流 ID、完整结果（引用、用量） | A-3、A-10 |
| `ai.error` | 流 ID、错误 | A-2 |
| `app.closeRequested` | — | E-4 |

- 日志只推新增的行；界面打开一个已经在跑的任务时，先用 `jobs.get` 取全量。

### 4.4 MCP 工具

| 工具 | 调 core 的 | 说明 |
|---|---|---|
| `search_notes` | `index.search` | `query`、`dir?`、`limit?`（默认 10，最多 50）；返回标题、路径、片段、是否私有 |
| `read_note` | `vault.docs.read` | `path` → 属性、正文、`version` |
| `list_tree` | `vault.tree` | `dir?` |
| `list_tags` | `index.meta.tags` | — |
| `create_note` | `vault.docs.create`、`setProps` | `dir`、`title`、`body`、`tags?`、`private?`（默认 true）；文件名由标题按通用规则 5 生成 |
| `update_note` | `vault.docs.save`、`setProps` | `path`、`version`（必填）、`body?`、`title?`、`tags?`、`private?` |

- 返回给模型的是文本，路径、标题都写清楚。出错时写明原因和下一步（如「版本号已变，请先 read_note 再改」）。
- `--read-only` 时不登记后两个（M-4）。不登记删除、移动、重命名（M-2）；不能写首页、目录页，目标目录不存在时拒绝（M-3）。

---

## 5 任务与外部命令

### 5.1 任务运行器（J-1～J-6）

- 任务：`{ id, kind, stages, stage, status, startedAt, updatedAt, message?, result?, logs }`。`status` 是运行中、成功、失败、冲突、已取消之一；ID 是 `<种类>-<时间>-<随机>`。
- 每种任务写成一个函数，拿到 `ctx`（`log()`、`stage()`、`run(命令)`、`signal`），按顺序做事；运行器负责状态、事件和出错时的收尾。上传、发布、备份、生成向量都这样写，不再各写一套登记、日志、清理。
- 互斥按资源：上传、备份占「内容仓库」；发布占「Hugo 工程」和「部署仓库」；生成向量只和自己互斥。要用的资源被占用时，`jobs.start` 返回 `busy`（J-2）。
- 每个任务最多 600 行日志；内存里只留最近 30 个任务，运行中的不删（J-6）。
- 取消：`signal` 置位，正在跑的命令连同子进程结束（5.2 节），任务记「已取消」和停在哪一步（J-4）。

### 5.2 拉起命令（J-3、J-4、P-7）

- 用 `child_process.spawn`，不经过 shell。构建命令、上传命令这类设置里的命令行字符串按空格切分，支持引号。
- 环境变量：继承应用的环境；macOS 上在 PATH 后面补 `/opt/homebrew/bin`、`/opt/homebrew/sbin`、`/usr/local/bin`、`/usr/local/sbin`、`/usr/bin`、`/bin`（P-7）。git 另设 `GIT_TERMINAL_PROMPT=0`：要输密码时直接失败，不会卡住；SSH 免密照旧靠你自己的配置，和旧版一样。
- 输出按 UTF-8 逐行进日志，去掉 `\r`；标准输出、错误输出分开记级别。
- 找不到程序（`ENOENT`）时按 P-7 的文字报错。
- 结束进程树：Windows 用 `taskkill /pid <pid> /T /F`；macOS 拉起时设 `detached`，结束时对进程组发 `SIGTERM`，2 秒后还在就 `SIGKILL`。
- git 的中文路径：`git -c core.quotepath=false …`；状态用 `git status --porcelain=v1 -z`。

### 5.3 上传（P-1～P-3）

- 流程和旧版一样（P-1、P-2），提交信息 `docs: update YYYY-MM-DD HH:mm:ss`。
- 未上传的改动（P-3）：解析 `git status --porcelain=v1 -z`，分成新增、修改、删除、改名；差异用 `git diff`（已跟踪的）或读文件全文（新增的）。

### 5.4 发布与私有检查（P-4、P-5）

- 流程：检查路径 → 在 Hugo 工程里跑构建命令 → 私有检查 → 部署仓库 `git add .` → 有暂存才提交（`docs: update YYYY-MM-DD`）→ `git push`。
- 前提：构建产物直接写进部署仓库（Hugo 的 `publishDir` 就是部署仓库）。〔待验证：M3，Mac〕不是的话按实际情况改 `deploy.ts` 和本节。
- 私有检查（P-5）：
  1. 构建命令切分后含 `-D`、`--buildDrafts`、`--buildDrafts=true` → 不通过。
  2. 在 Hugo 工程目录跑 `hugo list drafts`，按表头解析 CSV，取 `path`、`permalink` 两列。〔待验证：M3，Mac〕
  3. 每个 `permalink` 取路径部分（解码后），换成部署仓库里的文件，以 `/` 结尾的补 `index.html`。存在的列入问题清单，按修改时间分成「这次构建生成的」（晚于构建开始的时间）和「以前留下的」。
  4. 部署仓库里的 `*search-data*.json`（Book 主题的搜索数据）逐个找私有文章的页面地址，原样和百分号编码两种写法都找，找到的文件列入「以前留下的」。
  5. 有问题时任务失败，`result` 里带清单。只有「以前留下的」时，界面给「删除这些旧文件后重新发布」：`publish.deleteStale` 只删清单里的文件，再 `jobs.start publish`。
- 为什么有「以前留下的」：Hugo 构建时不清空输出目录，旧文件一直留着。部署仓库根目录现在就有十几个 `en.search-data.min.<哈希>.json`，每个里面都是当时全部文章的内容。

### 5.5 备份（P-6）

- 和旧版一样：扫描（不跟随符号链接，含 `.git/`），再逐个复制；每复制一个文件检查一次取消。

### 5.6 Typora（E-11）

- 找的顺序和旧版一样：Windows 的候选安装位置、`where typora.exe`、注册表 App Paths、直接 `typora.exe`、`cmd /c start`；macOS `open -a Typora`。用 `spawn` 分离启动，不等它退出。

---

## 6 索引与搜索

### 6.1 片段

- 每篇文章和目录页（不含首页）按一到三级标题切成片段：第一个标题之前的内容是第一段（小节标题为空）；超过 1500 字的片段按空行再切。代码块里的 `#` 不算标题。
- 片段：`{ id, path, docTitle, heading, headingNo, text, private, hash }`。`headingNo` 是「第几个这个文字的标题」。界面跳到某个小节时，按 Marko 给的大纲（`outlineChange`）找到对应的锚点 ID，不在 core 里重算 Marko 的锚点规则（S-1、A-3）。
- 全文索引、向量都以片段为单位。搜索结果按文章合并，取得分最高的片段做摘要。

### 6.2 全文索引（S-1、S-2）

- MiniSearch：字段 `docTitle`（权重 3）、`heading`（2）、`text`（1）；多个词之间是「都包含」。
- 切词（`tokenize.ts`）：用 `Intl.Segmenter('zh', { granularity: 'word' })` 切词，英文转小写；三个字以上的汉字词另外加上相邻两字的组合（「区块链」另加「区块」「块链」），搜词的一部分也能命中。查询用同样的切法。
- 排序：标题命中的排前面（S-1），其次按得分。
- 快速打开（S-2）只用标题和路径，前缀加模糊匹配。
- 缓存：建好后写 `fulltext.json`（MiniSearch 的序列化，加上每个文件的哈希）。下次打开先载入缓存，再按哈希补上变化的文件。缓存只由应用写，MCP 只读不写。
- 应用里索引跑在 worker 线程，主进程经消息调用；MCP 在进程内直接用。两者实现同一个 `SearchIndex` 接口。
- 〔待验证：M4〕中文切词的效果：用你的文章挑 20 个常用查询对照结果；在 3000 篇的副本上量建索引和搜索的时间（X-8）。

### 6.3 标签、链接、最近打开（S-2～S-4）

- 标签：从 front matter 的 `tags` 收集，随目录树一起更新。
- 链接：解析正文里的 Markdown 链接，指向仓库内 `.md` 的记下「从 → 到」（相对当前文件解析）；反向链接查这张表。
- 最近打开：`state.json` 里最多 10 篇。

### 6.4 向量与语义搜索（S-7、A-8）

- 生成：任务 `embed`，按片段的哈希增量处理：新的、变了的送去生成，删掉的移除；分批调用（7.5 节），每批完成就写盘，中途失败已生成的不丢。
- 存储：`chunks.json` 记片段信息和它在 `vectors.f32` 里的位置；载入到索引 worker 里。
- 搜索：问题用 `input_type: "query"` 生成向量，和全部片段做点积（Voyage 的向量已归一化），取前 N 个。几万个片段以内直接全算，不用向量数据库。
- 生成过一次后，片段变化时在后台自动补（A-8）。没填密钥或没生成过时，语义搜索不可用（S-7）。
- 换了向量模型：清空，重新生成（A-8）。

### 6.5 混合检索（A-2）

- 问答用：全文、语义各取前 20 个片段，用倒数排名融合（RRF，k = 60）合并，取前 8 个，总长不超过约 1.5 万字。没有向量时只用全文。
- 打开「AI 不读取私有文章」时（A-9），两边都滤掉私有片段。

---

## 7 AI

### 7.1 调用

- 只在主进程里调，用官方 TS SDK；密钥从 SecretStore 取，不进界面。
- 默认模型 `claude-opus-5-5`（A-1 可改）。`effort` 明确写 `medium`（这个模型的默认值，写明是为了换模型时行为不变）；不设 `thinking`，由模型自己决定；思考内容不显示，回答开始前界面显示「思考中」。
- 都用流式。`max_tokens`：问答 64000，写作辅助 32000，整理建议 4096。
- 被安全策略拒绝：请求带服务端的拒绝回退（`fallbacks: "default"`，beta `server-side-fallback-2026-07-01`），由服务端换模型接着答；最终仍是 `stop_reason: "refusal"` 时返回 `ai_refused`，界面显示原因（A-2）。
- 缓存：请求顶层开自动缓存（`cache_control: { type: "ephemeral" }`）。系统提示词固定、放在最前，不放时间这类每次都变的内容；同一对话的追问可以命中缓存。
- 取消：`ai.stop` 中止流，已经生成的部分保留（A-2）。
- 错误：按 SDK 的错误类型分开处理：鉴权失败提示检查密钥；限流、服务端错误、网络错误提示稍后重试（SDK 自己会先重试 2 次）；都换成 `ai_error`。
- 用量：取响应的 `usage`（输入、缓存读取、输出的 token 数）给界面（A-10），不算钱。
- 测试密钥（A-1）：用 Models 接口查一下设置的模型，不花额度。

### 7.2 问答与引用（A-2、A-3）

- 「整个知识库」：每一轮先按 6.5 节检索；每个片段作为一个 `document` 内容块（纯文本，`title` 是「文章标题 › 小节」），开启 `citations`，放在这一轮的用户消息里，问题放在最后。
- 「当前文章」：整篇作为一个 `document`，开引用，不检索。
- 引用：回答里的文字块带 `citations`（`document_index`、`cited_text`）。core 按 `document_index` 找回片段的路径和小节，随 `ai.done` 给界面；界面画成引用标记，并在回答下方列出出处（A-3）。
- 检索不到片段：照常提问，界面在回答前标明（A-2）。
- 系统提示词（`prompts/ask.md`）：说明这是用户的个人知识库；只根据给出的文档回答，文档里没有就明说；用中文回答。

### 7.3 写作辅助、整理建议（A-4、A-5）

- 写作辅助：一次调用，用结构化输出（`output_config.format`，schema `{ text }`），保证只返回替换后的文字，没有客套话。交给模型的是动作、选中的文字、文章标题、选区前后各 1500 字。界面拿到后显示差异（A-7）。
- 整理建议：结构化输出 `{ title, tags, description, section }`。交给模型的是这篇文章、知识库已有的标签（按文章数取前 200 个）、目录列表（路径和标题）。`section` 必须是已有的目录，不是就丢掉这一项。

### 7.4 对话记录（A-11）

- 每个对话一个 JSON：`{ id, title, createdAt, updatedAt, scope, model, messages, citations }`。
- `messages` 存**接口原样的**消息：用户消息里的 document 块，助手消息的全部内容块（含思考块和引用）。下一轮原样带回，只往后追加，不改前面的：模型要求思考块原样带回、历史不能改。
- `citations` 存每条助手消息的「document_index → 路径、小节」对照，供界面显示。
- 删除对话就是删文件。
- 存为文章（A-6）：把对话转成 Markdown（问题作二级标题，回答原文，出处写成指向文章的相对链接），按 C-2 的模板加 `draft: true`、`date`，经 `vault/docs.ts` 写入。

### 7.5 向量服务（A-8）

- `POST <embedBaseUrl>/embeddings`，`Authorization: Bearer <密钥>`，请求体 `{ input, model, input_type }`。默认地址 `https://ai.mongodb.com/v1`、模型 `voyage-4-large`，在设置里可改（A-1）。
- 送去的文字是「文章标题 › 小节标题」加片段正文。生成文档用 `input_type: "document"`，查询用 `"query"`。
- 每批不超过 100 个片段，并且不超过接口的单次长度限制；失败重试 2 次，还失败就任务报错，已完成的批次保留。
- 测试密钥：生成一个很短的向量。

### 7.6 密钥（X-5）

- 存：`safeStorage.encryptString` 的结果转 base64 写进 `secrets.json`。读：主进程里解密，只交给 `ai/client.ts`、`ai/embed.ts`。
- `safeStorage.isEncryptionAvailable()` 为假时不保存，提示原因。
- 界面只拿到「已填 / 没填」（A-1）；日志里不打印。
- macOS 上加密用的钥匙串条目归应用所有。不签名的应用升级后，系统可能再次询问是否允许访问〔待验证：M6，Mac〕。

---

## 8 MCP 的运行方式（M-1）

- 构建：`packages/mcp` 用 esbuild 打成一个文件 `dist/sololog-mcp.mjs`（依赖都打进去）；electron-builder 把它放进安装包的 `resources/mcp/`（不进 asar）。
- 运行：用应用自己的程序以 Node 方式运行它。环境变量 `ELECTRON_RUN_AS_NODE=1`，命令是应用的可执行文件，参数是这个脚本。所以不用另装 Node，版本也和应用一致；VS Code 的命令行用的是同一种做法。
  - 因此打包时不关 Electron 的 `RunAsNode` 开关（fuse）。
- 设置的「外部工具」页（C-8）显示这台电脑上的完整命令，例如 Claude Code：

  ```
  claude mcp add sololog -e ELECTRON_RUN_AS_NODE=1 -- "<应用程序>" "<resources>/mcp/sololog-mcp.mjs"
  ```

  〔待验证：M5〕按 Claude Code 当时的文档核对写法。
- 开发时：`npm run mcp -- --vault <路径>`，用 Node 直接跑源码。
- MCP 进程里没有 safeStorage，所以不读密钥、不调模型、不做语义搜索；也没有回收站，所以没有删除类的工具（M-2 本来也没有）。

---

## 9 安全（X-3、X-5、X-6）

- 窗口：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`、`webSecurity: true`。
- CSP：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'`。生产模式由协议返回界面 HTML 时带上，开发模式由主进程加到响应头上，另放开 Vite 热更新的连接。Marko 的图表、公式库需要的例外〔待验证：M1〕。
- 导航：`will-navigate` 一律阻止；`setWindowOpenHandler` 一律拒绝，`http`、`https`、`mailto` 交给 `shell.openExternal`（R-5）。
- 权限：`setPermissionRequestHandler` 只允许剪贴板写入，其余拒绝。
- IPC：校验发送方和参数（4.1 节）；路径按 3.1 节检查；`shell.openExternal` 只接受三种协议。
- 文章里的 HTML 由 Marko 用 DOMPurify 清理，脚本不执行。
- 不开端口：安装版没有任何监听；开发模式只有 electron-vite 的开发服务器，只监听 `localhost`。
- 联网只有 X-6 列的几种。

---

## 10 功能编号 → 模块

每条功能列出主要落点，括号里写它在那里管什么。做法看 features.md 的要点和本文件对应的节。

### 知识库（K）、文库（L）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| K-1 内容仓库 | `settings/store.ts`（检查）、`context.ts`（按仓库装配） | `ipc.ts` | `features/onboarding` |
| K-2 首次使用 | — | `dialogs.ts` | `features/onboarding` |
| K-3 外部改动 | `vault/watcher.ts`、`vault/tree.ts` | `events.ts` | `stores/doc.ts`（重载还是冲突）、`features/editor`（冲突窗口） |
| K-4 路径与类型 | `vault/paths.ts` | `protocol.ts` | — |
| K-5 重新加载 | — | — | `shell/`（命令） |
| L-1～L-3 目录树、排序、展开 | `vault/tree.ts` | — | `features/library`、`stores/vault.ts` |
| L-4 过滤 | — | — | `features/library`（在界面里过滤） |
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
| E-3、E-6 保存、冲突 | `vault/docs.ts`、`vault/frontMatter.ts`、`util/`（原子写） | — | `features/editor`（序号点、冲突窗口） |
| E-4 未保存保护 | — | `window.ts`（关闭前） | `stores/doc.ts` 的 `confirmDiscard()` |
| E-7～E-9 属性、私有、标签 | `vault/docs.ts`、`vault/frontMatter.ts`、`index/meta.ts`（已有标签） | — | `features/editor`（属性页签） |
| E-10 插入图片 | `vault/assets.ts`、`jobs/process.ts`（上传命令） | — | `features/editor` |
| E-11 Typora | `typora.ts` | — | `features/editor` |
| E-12 编辑首页和目录页 | `vault/docs.ts` | — | `features/editor` |

### 搜索（S）、任务（J）、上传发布备份（P）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| S-1 全文搜索 | `index/chunk.ts`、`index/tokenize.ts`、`index/fulltext.ts`、`index/worker.ts` | `events.ts`（进度） | `features/search` |
| S-2 快速打开 | `index/fulltext.ts`、`settings/state.ts` | — | `features/search` |
| S-3、S-4 标签、链接 | `index/meta.ts` | — | `features/search` |
| S-5 命令面板 | — | — | `shell/commands.ts` |
| S-6 快速记录 | `vault/docs.ts`、`vault/inbox.ts` | — | `features/capture` |
| S-7 语义搜索 | `ai/retrieve.ts`、`index/vectors.ts` | — | `features/search` |
| J-1～J-6 任务 | `jobs/runner.ts`、`jobs/process.ts` | `events.ts` | `features/jobs`、`stores/jobs.ts` |
| P-1、P-2 上传、冲突 | `git/upload.ts` | — | `features/jobs` |
| P-3 未上传的改动 | `git/changes.ts` | — | `features/jobs` |
| P-4、P-5 发布、私有检查 | `publish/deploy.ts`、`publish/privateCheck.ts` | — | `features/jobs` |
| P-6 备份 | `backup/backup.ts` | — | `features/jobs` |
| P-7 找不到命令 | `jobs/process.ts` | — | — |

### AI（A）、外部工具（M）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| A-1 模型与密钥 | `ai/client.ts`、`ai/embed.ts`（测试）、`settings/store.ts` | `platform.ts`（safeStorage） | `features/settings` |
| A-2、A-3 问答、引用 | `ai/ask.ts`、`ai/retrieve.ts` | `events.ts` | `features/assistant` |
| A-4 写作辅助 | `ai/assist.ts` | — | `features/assistant`（菜单、差异） |
| A-5 整理建议 | `ai/organize.ts` | — | `features/assistant`、`features/editor`（属性页签） |
| A-6、A-11 存为文章、对话记录 | `ai/conversations.ts`、`vault/docs.ts` | — | `features/assistant` |
| A-7 改动要确认 | — | — | `components/` 的差异视图 |
| A-8 向量 | `ai/embed.ts`、`index/vectors.ts`、`jobs/runner.ts` | — | `features/settings`、`features/jobs` |
| A-9 私有文章与 AI | `ai/retrieve.ts`、`ai/assist.ts`、`ai/organize.ts` | — | `features/assistant` |
| A-10 用量 | `ai/client.ts` | — | `features/assistant` |
| M-1～M-5 MCP | `context.ts`（mode: 'mcp'）、`vault/*`、`index/*`；mcp 的 `main.ts`、`tools.ts` | `ipc.ts`（`settings.mcpCommand`） | `features/settings`（外部工具页） |

### 设置（C）、界面（U）、桌面（D）、通用（X）

| 功能 | core | app/main | renderer |
|---|---|---|---|
| C-1～C-5、C-7 设置 | `settings/store.ts`、`vault/template.ts`、`vault/inbox.ts` | `dialogs.ts` | `features/settings` |
| C-6 导入旧版设置 | `settings/legacy.ts` | `index.ts`（启动时） | — |
| C-8 外部工具 | — | `ipc.ts` | `features/settings` |
| U-1～U-5 布局、顶栏、消息、对话框、窄窗口 | — | `menu.ts` | `shell/`、`components/` |
| U-6 快捷键 | — | — | `shell/`（快捷键统一登记；和 Marko 内部的快捷键冲突的，以 Marko 为准） |
| D-1 平台与安装包 | — | `electron-builder.yml` | — |
| D-2、D-3 窗口、单实例 | — | `window.ts`、`index.ts` | — |
| D-4 开发与构建 | — | `electron.vite.config.ts` | — |
| D-5 日志 | — | `log.ts` | — |
| X-1 数据归属 | 2.1 节 | — | — |
| X-2 Hugo 兼容 | `vault/frontMatter.ts`、`vault/sections.ts`、`vault/assets.ts` | — | — |
| X-3 安全 | `vault/paths.ts` | `window.ts`、`ipc.ts`、`protocol.ts` | — |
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
├── vendor/marko-<版本>.tgz   Marko 的包（11.4 节）
├── scripts/
│   ├── update-marko.mjs     在 ../Marko 里打包，替换 vendor/ 里的包和依赖版本
│   └── make-big-vault.mjs   生成 3000 篇的测试副本（X-8）
├── packages/
│   ├── core/                src/、test/
│   ├── app/                 src/、test/、build/、electron.vite.config.ts、electron-builder.yml
│   └── mcp/                 src/、test/
├── docs/                    features.md、architecture.md、refactor-plan.md
└── .local/                  不进 git：开发用的内容仓库副本 dev-vault/
```

`.gitignore`：`node_modules/`、`packages/*/dist/`、`packages/app/out/`、`packages/app/release/`、`.local/`、`test-results/`。

全部文本文件 UTF-8 无 BOM、LF 换行（`.editorconfig`、`.gitattributes`）。

### 11.2 脚本

| 脚本 | 作用 |
|---|---|
| `npm run dev` | 开发模式启动应用（D-4） |
| `npm run mcp -- --vault <路径>` | 开发时跑 MCP |
| `npm run check` | vue-tsc（三个包）、ESLint、dependency-cruiser |
| `npm test` | Vitest（core、mcp、主进程和界面的纯逻辑） |
| `npm run e2e` | Playwright 启动应用的冒烟测试 |
| `npm run pack:win` | Windows 安装包（在 Windows 上打） |
| `npm run pack:mac` | macOS 安装包（在 Mac 上打） |
| `npm run marko:update` | 更新 Marko 的包 |

### 11.3 打包（D-1）

- electron-builder：`appId` `com.chaincode.sololog`，`productName` `SoloLog`；Windows NSIS（按用户安装，可以选目录）；macOS dmg，arm64。
- 安装包里：主进程、预加载、界面的构建产物（asar），`resources/mcp/`，图标。没有文章。
- macOS：Apple 芯片上的程序至少要有 ad-hoc 签名，打包配置按这一点处理；不做公证〔待验证：M3，Mac〕。
- 不做签名证书、自动更新（X-6）。

### 11.4 Marko 依赖

- `vendor/marko-<版本>.tgz` 是在 Marko 仓库里 `npm run build:lib` 之后 `npm pack` 出来的包；`package.json` 写 `"marko-editor": "file:vendor/marko-<版本>.tgz"`。换电脑、在 CI 上都能装，不依赖同级目录。
- 更新：`npm run marko:update`（要求 `../Marko` 存在）。
- 本仓库用到 Marko 的地方只有 `MarkoMarkdownBody` 组件和它导出的类型：
  - 属性：`modelValue`、`readOnly`、`filePath`、`settings`；
  - 事件：`update:modelValue`、`save`、`imageData`、`outlineChange`、`openAnchor`、`openLink`（`saveAs`、`open` 不用）；
  - 方法：`replaceImagePlaceholder`。
  Marko 改这些要同步改这里。

---

## 12 测试策略

### 12.1 分层

| 层 | 工具 | 测什么 | 怎么隔离 |
|---|---|---|---|
| core 单元 | Vitest | 路径规则（含改写的 5 个旧测试）、文件名整理、front matter（样本，加真实仓库副本的往返）、目录树的标题和排序、保存与冲突、目录操作、watcher 的合并和自己写入的识别、切词与搜索、片段、RRF、任务运行器（取消、互斥、日志上限）、上传（临时 git 仓库加本地裸仓库当远端，含冲突）、发布与私有检查（假 hugo）、备份、设置的导入 | 临时目录；假的 SecretStore、Trash；假 hugo 是一个 Node 脚本（写文件、按参数输出 CSV） |
| AI 流程 | Vitest | 问答的请求组装（document 块、引用对照）、流式事件、拒绝、错误翻译、结构化输出的解析、对话记录只追加 | 假的 Anthropic 客户端按录好的响应回放；向量服务用假的 fetch |
| mcp | Vitest | 六个工具的参数和结果、版本号冲突、只读模式 | MCP SDK 的内存传输，进程内起服务端和客户端 |
| 主进程 | Vitest | IPC 的发送方校验、参数校验、结果信封；协议的路径检查 | 直接调处理函数，传假的 event |
| 界面 | Vitest + @vue/test-utils | 目录树的过滤和定位、命令的可用条件、保存前的序号点处理、导航 | 接口用假实现 |
| 端到端 | Playwright（Electron） | 冒烟：用示例仓库启动，浏览、编辑保存、新建、搜索 | 示例仓库在 `packages/app/test/fixtures/vault/`；数据目录用临时目录 |
| 人工 | — | 每个里程碑按 features.md 的要点逐条核对；发布和 macOS 相关的在 Mac 上 | 开发副本 |

### 12.2 约定

- `npm run check`、`npm test` 通过才能提交。
- 测试名里写功能编号（如 `E-6 版本号对不上时不写文件`），方便对照 features.md。
- 测试不碰真实的内容仓库。front matter 往返测试读环境变量 `SOLOLOG_TEST_VAULT` 指向的副本，没设就跳过。
- 不花 AI 额度：自动测试里模型和向量服务都是假的；要用真接口试，先问你。
