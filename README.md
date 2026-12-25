# SoloLog

给 Hugo 博客（[Book 主题](https://github.com/alex-shpak/hugo-book)）用的桌面写作工具，同时是个人知识库。Windows、macOS 都能用。

博客的 Markdown 源文件放在一个 git 仓库里，SoloLog 就是这个仓库的编辑器：像 Typora 一样所见即所得地写，一键提交推送，一键用 Hugo 构建并发布到 GitHub Pages。不想公开的笔记标成私有（`draft: true`），和博客文章放在同一个仓库里，发布时自动检查它们没有进站点。本机装了 Claude Code、Codex 这类 AI 工具的话，还能拿整个仓库问答，或者让它们经 MCP 读写笔记。

**下载**：[Releases](https://github.com/chain-code/SoloLog/releases/latest) 页面。

| 系统 | 下载 |
|---|---|
| Windows 10 / 11（x64） | `SoloLog-<版本>-win-x64-setup.exe` |
| Apple 芯片的 Mac（macOS 13 以上） | `SoloLog-<版本>-mac-arm64.dmg` |

安装包没有签名，第一次打开的办法见《第一次用》。没有自动更新，新版本到 Releases 页面下载。

## 能做什么

**开发版 SoloBase 阶段 6**　六库可以分层阅读、检索、关联和查看版本。收集箱支持文章、工具、Skill、Agent 和工作流，公开 GitHub 仓库可直接收藏。首次启用前请在副本上核对，并停用各设备和脚本的旧上传、旧 Hugo 入口。新上传会核对私有资料、待办和文件原件，上传不会发布站点。本机项目支持只读提炼，预览后存入私有待办。助手可选择引用、按版本改文和撤销。MCP 客户端按登记授权，可直接投递到收集箱。可从详情或项目对话核对安装计划，在本机启用工作流。工具原件只核对与定位，网址确认后打开。使用 Skill、试用 Agent 或逐步运行工作流后可保存私有待办。项目证据、问答、安装记录和运行回执不进公开站。发布时可选择要更新的栏目，其他栏目沿用已核实的公开版本，转私有内容仍会撤下。首次接管已有站点须重审全站。请先在副本核对旧地址与站点内容。详见[阶段记录](docs/proposals/workspace/07-rollout.md)。

- **阅读、写作**：左边是内容仓库的目录树，中间是正文（Marko 编辑器，Typora 式的所见即所得），右边是大纲、属性和 AI 助手。不分阅读、编辑模式，正文一直可以改，停手 1 秒自动保存；文章和目录的新建、重命名、移动、删除随时可用。front matter 只改动到的那个字段，其余一字不动。
- **图片自动进图床**：粘贴、拖进正文的图片直接传到阿里云 OSS，正文里写网址，不存进仓库。密钥加密存在这台电脑上，配置可以从 PicGo 导入。
- **搜索**：全文搜索标题和正文（中文不用分词），结果带小节和上下文。
- **AI**：用这台电脑上装好、登录好的 Claude Code、Codex 或 DeepSeek Harness，不填密钥。右边栏问知识库（回答带出处）；选中一段文字可以问 AI、AI 搜索（联网）、翻译、复制；给文章建议标题和目录。
- **MCP 服务**：在 Claude Code、Codex、DeepSeek Harness 里登记一次，它们就能搜索、读、写这个知识库。登记的写法在设置的「MCP 服务」页，一键复制。
- **外部改动自动跟上**：在别的编辑器里改了、`git pull` 了、AI 工具经 MCP 写了，目录树和正在看的文章自动刷新；正在改的文章被外面改了时弹冲突窗口，不会覆盖。
- **上传**　按 Git 变更和 `.gitignore` 取文件，已跟踪文件仍会同步。个人记忆可手动导出到私有资料仓根目录的 `hindsight.zip`，和资料一起上传。核对目标、差异和待推历史，疑似凭据仅提示位置。
- **发布**：在 Hugo 工程里构建，检查私有文章没有进站点，再把部署仓库提交、推送。以前发布过、后来改成私有的文章，旧页面和旧搜索数据会被找出来，可以一键删掉再发布。
- 每个任务都有阶段条和实时日志，可以取消。

外观是 macOS 的风格（Windows 上同一套样子），只有浅色一套。

## 和 Hugo 怎么搭配

SoloLog 不自带博客引擎，也不改 Hugo 的规矩：它只往仓库里写 Hugo 和 Book 主题认识的 Markdown 和 front matter，构建交给本机的 `hugo`。用到三个目录：

| 目录 | 是什么 | 要求 | SoloLog 对它做什么 |
|---|---|---|---|
| 内容仓库 | 全部文章，也就是 Hugo 读的内容目录 | git 仓库；根目录有 `_index.md` 和 `docs/` | 浏览、编辑、搜索；「上传」：`git add`、`commit`、`pull`、`push` |
| Hugo 工程 | Hugo 的配置和 Book 主题 | 在里面执行 `hugo` 能构建出站点 | 「发布」时在这里执行构建命令（默认 `hugo`） |
| 部署仓库 | 构建出来的静态网站，由 GitHub Pages 发布 | git 仓库，就是 Hugo 的输出目录 | 「发布」时检查私有文章，再 `git add`、`commit`、`push` |

```
内容仓库 ──上传（git push）──▶ GitHub 上的内容仓库（备份、几台电脑同步）
   │
   │ Hugo 从这里读文章
   ▼
Hugo 工程 ──hugo 构建──▶ 部署仓库 ──发布（git push）──▶ GitHub Pages
```

只写不发布的话，只要内容仓库就够了。

### 开发版 SoloBase 的目录和主题

「设置 → 资料仓库」选内容仓库的 Git 根。例如 Hugo 工程在 `~/Hugo`，资料和部署各有一个 Git 仓库，可以直接沿用下面的布局。

```text
~/Hugo/          设置 → 站点发布 → Hugo 工程
├── hugo.toml    保留原配置，检查完整的 baseURL
├── content/     设置 → 资料仓库，内含 _index.md 和 docs/
└── public/      设置 → 站点发布 → 部署仓库
```

Hugo 工程和内容仓库也可以同目录或嵌套。仓库内的工程文件按 Git 和 `.gitignore` 规则参与上传。部署仓库可以单独放在工程外。它和内容仓库不能重叠或共用远端。

六库发布使用应用自带的 SoloBase 和 Hextra 主题，无须改原工程的 `themes/` 或 `theme` 配置。应用在临时目录组装主题与公开资料，原工程的模板和 `static/` 不会自动带入。使用 Hugo `v0.172.4+withdeploy`，填好部署仓库地址，点「检查发布配置」。在「发布」里可先「查看只读站点示例」和「检查公开范围」。首次接管旧站先在副本核对旧链接、资源和待移除文件。

### 内容仓库

照 Book 主题的约定：

```
Document/                 内容仓库（名字随意）
├── _index.md             首页
└── docs/                 应用左边的目录树就是这里
    ├── Go/
    │   ├── _index.md     目录页：这个目录的标题、排序（weight）
    │   ├── 并发.md        文章
    │   └── 内存模型.md
    └── 关于/
        └── _index.md
```

- `docs/` 下的每个文件夹是 Hugo 的一个 section，标题、排序写在它的 `_index.md` 里；在 SoloLog 里新建的目录都会带上这个文件。
- front matter 只写 `title`、`weight`、`draft`、`bookFlatSection`、`bookCollapseSection`，新建和补头使用固定文章头；别的字段、Hugo 的短代码原样保留。正文是标准 Markdown，文章之间用相对链接。
- **私有就是 `draft: true`**：在文章属性里打开「私有」开关。文章留在内容仓库里，照常能看、能改、能搜，只是 Hugo 默认不构建草稿，博客上看不到。目录页设成私有时，Hugo 照样发布目录里没写 `draft` 的文章，所以里面的文章要各自设为私有，发布前会检查。私有文章也会跟着「上传」推到 GitHub，所以内容仓库请用 GitHub 的私有仓库。

### 纯旧文库的 Hugo 工程（Book）

要做到两点：Hugo 从内容仓库读文章，构建结果直接写进部署仓库。比如三个目录放在同一个文件夹下，`hugo.toml` 里这样写（按实际情况改）：

```toml
baseURL = "https://<用户名>.github.io/"
title = "我的博客"
theme = "hugo-book"
contentDir = "../Document"            # 内容仓库
publishDir = "../<用户名>.github.io"   # 部署仓库
```

内容仓库也可以用软链接或 git 子模块放到 Hugo 工程的 `content/`，只要 Hugo 读到的就是这个目录。

- 构建命令默认是 `hugo`，可以在设置的「内容仓库」页改（比如加 `--minify`），但不能带 `-D` / `--buildDrafts`：那会把私有文章构建进站点，SoloLog 不让保存这样的命令。
- 构建完、提交前检查一遍：每篇私有文章（包括私有目录里的）在部署仓库里都不能有页面，Book 主题的搜索数据里也不能有它的地址。有的话停下，不提交、不推送。
- Hugo 构建时不删旧文件：以前发布过、后来改成私有（或者移动、改名过）的文章，旧页面、旧 RSS、旧搜索数据还留在部署仓库里。SoloLog 会把它们找出来，可以一键删掉后重新发布。部署仓库是公开的，删掉的旧文件仍然在它的 git 历史里。

### 第一次用

1. 准备好：`git`；要发布的话再装 `hugo`（版本要求看 Book 主题的说明），准备一个能构建的 Hugo 工程，部署仓库 clone 到本机。内容仓库也 clone 到本机、设好远端分支（上传要用）。
2. 安装 SoloLog。安装包没有签名：Windows 上 SmartScreen 提示「已保护你的电脑」时，点「更多信息」→「仍要运行」；macOS 第一次打开时，到「系统设置 → 隐私与安全性」里点「仍要打开」。
3. 打开后选内容仓库的文件夹（里面要有 `_index.md` 和 `docs/`）。
4. 工具栏的「设置」→「内容仓库」页里填 Hugo 工程、部署仓库。
5. 写完点「上传」把内容仓库推到 GitHub，点「发布」更新博客。
6. 按需：设置里配图床（可以从 PicGo 导入）、选 AI 工具（要先装好、登录好 `claude`、`codex`、`dsh` 中的一个）、复制 MCP 的登记命令。

## 开发

- 做什么：[docs/features.md](docs/features.md)（功能编号如 `E-3` 都指它）
- 怎么做：[docs/architecture.md](docs/architecture.md)
- 重构的计划和进度：[docs/refactor-plan.md](docs/refactor-plan.md)
- [SoloBase 重构设计与审查记录](docs/proposals/workspace/README.md)（桌面和只读主题已接入阶段 6 的整站发布，纯旧文库可继续使用原发布流程）

Electron + TypeScript，要求 Node 24。

```bash
npm install
npm run dev        # 开发模式：改界面热更新，改主进程自动重启
npm run check      # 类型检查、ESLint、依赖方向检查
npm test           # 单元测试
npm run e2e        # 端到端测试（先构建，再启动应用；用临时目录里的仓库）
npm run build:mcp  # 打 MCP 的单文件（打安装包时会自动先打）
npm run mcp -- --vault <路径>   # 直接跑 MCP 服务的源码
npm run pack:win   # Windows 安装包（在 Windows 上打），打好放在仓库根目录的「安装包」文件夹，另有免安装的程序
npm run pack:mac   # macOS 安装包（在 Mac 上打），也放在「安装包」文件夹
```

Electron 45 安装时不会自己下载程序本体。第一次 `npm install` 之后（或者换了 Electron 版本之后），在仓库根目录跑一次：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
```

开发模式的数据目录是 `%APPDATA%\SoloLog-dev`（macOS 是 `~/Library/Application Support/SoloLog-dev`），和安装版分开；
环境变量 `SOLOLOG_DATA_DIR` 可以指定别的目录。开发时内容仓库请指向副本（`.local/dev-vault/`，不进 git），不要指向真实仓库。

测试：

- 单元测试、端到端测试都在临时目录里建仓库；上传、发布的测试用本地的裸仓库当远端，发布用一个假的 hugo（`packages/core/test/fixtures/fake-hugo.mjs`），不会碰到真实的远端。AI 工具、图床也都是假的（`packages/core/test/fixtures/` 里的假命令行、本机起的假 OSS），不花额度、不连外网。
- 设了环境变量 `SOLOLOG_TEST_VAULT`（指向真实仓库的副本）时，另外跑一遍 front matter 的往返测试：每个文件拆开再拼回逐字节不变。

Marko 编辑器的包放在 `vendor/`，更新用 `npm run marko:update`（要求同级目录有 `../Marko`）。

### 发布新版本

推版本号标签（如 `1.0.1`，不带 `v`）后，GitHub Actions 在 Windows、macOS 上各打一个安装包，连同校验文件发到 Releases。改版本号、写发布说明、打标签、核对的步骤见 `.harness/release/SKILL.md`。

### AI 编程工具

Claude Code 和 Codex 共用一份工作约定 `.harness/agent-protocol/working-agreement.md`：`CLAUDE.md` 用 `@import` 引入它，`AGENTS.md` 让 Codex 开工前先读它（Codex 不展开 `@import`）。

- 约定只改 `working-agreement.md`，两个入口文件不复制正文。
- 它每次会话都进上下文，只放 AI 自己推断不出、几乎每个任务都用得上的规则；做法细节写进 `docs/`，约定里只指路。新加一条前先问它是否仍然必要，过时就删。
- 所有代码实现自动遵循 [ub-mode](.harness/ub-mode/SKILL.md)，无需手动调用。质量工具的安装和用法见技能正文。
- 加技能（skill）时，正文放 `.harness/<名字>/SKILL.md`，在 `CLAUDE.md`、`AGENTS.md` 各加一条入口，两边不复制正文。发版、维护应用内 AI 和本机 Hindsight 的 Ollama 模型分别见 [release](.harness/release/SKILL.md)、[ai-assistant](.harness/ai-assistant/SKILL.md) 和 [local-memory](.harness/local-memory/SKILL.md)。

### 目录

```
packages/core   业务：设置、内容仓库、任务（上传、发布）、索引、图床、AI（不依赖 Electron）
packages/app    桌面应用：主进程、预加载、界面
packages/mcp    MCP 服务：让 AI 工具读写知识库
docs/           功能、架构、重构方案
vendor/         Marko 的包
.github/        CI、发版的工作流和发布说明
.harness/       Claude Code、Codex 共用的工作约定和技能
```


## 许可

[MIT](LICENSE)
