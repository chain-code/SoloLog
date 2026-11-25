# SoloLog

Hugo 博客（Book 主题）的写作发布平台，也是个人知识库。Windows、macOS 桌面应用，Electron + TypeScript。

- 做什么：[docs/features.md](docs/features.md)（功能编号如 `E-3` 都指它）
- 怎么做：[docs/architecture.md](docs/architecture.md)
- 重构的计划和进度：[docs/refactor-plan.md](docs/refactor-plan.md)

## 能做什么

- **阅读、写作**：左边是内容仓库的目录树，中间是正文（Marko 编辑器），右边是大纲和属性。默认阅读模式，切到编辑模式才能改正文、改属性、新建 / 重命名 / 移动 / 删除文章和目录。front matter 只改动到的那个字段，其余一字不动。
- **外部改动自动跟上**：在 Typora 里改了、`git pull` 了，目录树和正在看的文章自动刷新；正在改的文章被外面改了时弹冲突窗口，不会覆盖。
- **上传**：一键把内容仓库 `git pull`、`add`、`commit`、`push`；上传前可以看「未上传的改动」和每个文件的差异。
- **发布**：在 Hugo 工程里构建，检查私有文章（`draft: true`）没有进站点，再把部署仓库提交、推送。以前发布过、后来改成私有的文章，旧页面和旧搜索数据会被找出来，可以一键删掉再发布。
- **备份**：把内容仓库整个复制一份（含 `.git`）。
- 每个任务都有阶段条和实时日志，可以取消。

要用到的程序：`git`（上传、发布）、`hugo`（发布；构建命令可以在设置里改）。发布假定 Hugo 的输出目录就是部署仓库。

## 开发

要求 Node 24。

```bash
npm install
npm run dev        # 开发模式：改界面热更新，改主进程自动重启
npm run check      # 类型检查、ESLint、依赖方向检查
npm test           # 单元测试
npm run e2e        # 端到端测试（先构建，再启动应用；用临时目录里的仓库）
npm run pack:win   # Windows 安装包（在 Windows 上打，输出在 packages/app/release/）
npm run pack:mac   # macOS 安装包（在 Mac 上打）
```

Electron 45 安装时不会自己下载程序本体。第一次 `npm install` 之后（或者换了 Electron 版本之后），在仓库根目录跑一次：

```bash
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node node_modules/electron/install.js
```

开发模式的数据目录是 `%APPDATA%\SoloLog-dev`（macOS 是 `~/Library/Application Support/SoloLog-dev`），和安装版分开；
环境变量 `SOLOLOG_DATA_DIR` 可以指定别的目录。开发时内容仓库请指向副本（`.local/dev-vault/`，不进 git），不要指向真实仓库。

测试：

- 单元测试、端到端测试都在临时目录里建仓库；上传、发布的测试用本地的裸仓库当远端，发布用一个假的 hugo（`packages/core/test/fixtures/fake-hugo.mjs`），不会碰到真实的远端。
- 设了环境变量 `SOLOLOG_TEST_VAULT`（指向真实仓库的副本）时，另外跑一遍 front matter 的往返测试：每个文件拆开再拼回逐字节不变。

Marko 编辑器的包放在 `vendor/`，更新用 `npm run marko:update`（要求同级目录有 `../Marko`）。

## AI 编程工具

Claude Code 和 Codex 共用一份工作约定 `.harness/agent-protocol/working-agreement.md`：`CLAUDE.md` 用 `@import` 引入它，`AGENTS.md` 让 Codex 开工前先读它（Codex 不展开 `@import`）。

- 约定只改 `working-agreement.md`，两个入口文件不复制正文。
- 它每次会话都进上下文，只放 AI 自己推断不出、几乎每个任务都用得上的规则；做法细节写进 `docs/`，约定里只指路。新加一条前先问它是否仍然必要，过时就删。
- 加技能（skill）：正文放 `.harness/<名字>/SKILL.md`，在 `CLAUDE.md`、`AGENTS.md` 各加一条入口（用户怎么说 → 读哪个文件），两边不复制正文。

## 目录

```
packages/core   业务：设置、内容仓库、任务（上传、发布、备份）、索引、AI（不依赖 Electron）
packages/app    桌面应用：主进程、预加载、界面
docs/           功能、架构、重构方案
vendor/         Marko 的包
.harness/       Claude Code、Codex 共用的工作约定
```

旧版（Tauri）的代码在 M3 删掉了，要看的话在 git 历史里（标签 `v0.1.0-tauri`）。
