# 客户端配置与插件

2026-12-25 的 Windows 个人配置。版本用于比对。下文的 `~` 指新机用户目录，设置过客户端主目录时以实际目录为准。

## Codex

- 旧机 `~/.codex/config.toml` 使用 `model = "gpt-6.3-astra"`、`model_reasoning_effort = "max"`、`service_tier = "default"`。新账号没有这个模型时保留可用模型。
- 本机 MCP 包括 `node_repl`、`goland`、`chatcut`。需要时由对应宿主重新接入。另有两个记忆服务，见[记忆接入](hindsight.md)。个人技能 `social-media-source-download` 需要时另行带走。
- 在插件界面或下面的命令里核对已安装和已启用状态。按需在对应市场补装。内置项随客户端提供，版本可能变化。第三方应用要重新登录。

```sh
codex plugin list --json
```

网络查询慢时，分别核对两个本地市场。

```sh
codex plugin list -m openai-bundled --json
```

```sh
codex plugin list -m openai-primary-runtime --json
```

| 旧机确认启用的 12 项 | 版本 | 来源 |
|---|---|---|
| codex-app-tools、browser、chrome、computer-use、unified-computer-use | 26.1218.51550 | openai-bundled |
| plan | 0.45.2 | openai-bundled |
| visualize | 1.1.1 | openai-bundled |
| documents、pdf、spreadsheets、presentations、template-creator | 26.1123.11515 | openai-primary-runtime |

**仅有缓存，按需核对。** 旧机查询 `openai-curated-remote` 超时。以下 12 项不能据此认定已启用，勿批量安装。`visualize` 在两个来源中都有记录。另一个市场的 `gopls-lsp` 1.0.0 也仅见缓存。

| 类别 | 缓存版本 |
|---|---|
| 媒体与设计 | audiogen 1.0.24、chatcut-desktop 1.12.2、figma 28.0.0、video-tool 0.3.6 |
| 工作区 | cloud-environment 0.2.12、pages 0.1.50、sites 1.1.7、openai-templates 0.1.1 |
| 其他 | plugin-management 0.1.2-proactive.1、finances 0.1.5、visualize 1.1.1、work-pets 0.1.10 |

## DeepSeek Harness

在 `~/.dsh/profiles/<名称>/` 核对 `package.json` 的 `dependencies`、`dsh.profile.bundles` 加载顺序和 `cordis.patch.yml` 覆盖项。用目标客户端自带的插件管理器按需安装。装完核对实际加载项，保留内置组件和其他设置。不要把 `node_modules` 搬到新机。

**只想在桌面版里用 Codex** 时，只需处理下列几项。

1. 安装并登录本机 Codex CLI，先打开一次 DSH 桌面版完成初始化，然后退出桌面版。确认 `dsh` 命令来自该桌面版本。
2. 把随包的 [dsh-external-agents-0.3.2.tgz](../assets/dsh-external-agents-0.3.2.tgz) 留在稳定目录，例如 `~/.dsh/profiles/desktop/local-packages/`。核对 SHA-256 为 `A5C03635394C294CADC2D9EF913B74621F748DFF12050787DC489AEAB1F12D0F`。在该目录中执行一次安装。

```sh
dsh plugin --profile desktop add "$PWD/dsh-external-agents-0.3.2.tgz"
```

3. 在 `desktop` 的 `dsh.profile.bundles` 中核对 `dsh-external-agents`，缺少时通过插件管理器启用或把包名追加一次。此插件会查找 `codex-acp`，找不到时尝试用 npx 获取 `@agentclientprotocol/codex-acp@2.6.0`。临时使用通常无需路径覆盖。
4. 要复现旧机固定路径时，在上述 `local-packages/codex-acp/` 单独安装该版本。把 `desktop/cordis.patch.yml` 的 `external-agents → config.commandOverrides.codex.command` 设为新机 Node 绝对路径，`args` 只放新安装的 `node_modules/@agentclientprotocol/codex-acp/dist/index.js` 绝对路径。
5. 重启桌面版，打开模型菜单的「外部 Agent → Codex」重新检测。随包版本会为它启动的 Codex 进程关闭 Hooks。需要独立 Codex 的个人召回和补记时，直接启动 Codex。

### 桌面版 desktop

旧机 15 项直接依赖中，以下 12 项按加载顺序排列，排在自带的 `dsh-base`、`dsh-web-app` 和 `dsh-desktop-host` 之后。按用途选择，临时开发不必全装。

| 包 | 版本 | 用途 |
|---|---|---|
| @tt-a1i/archify-dsh | 1.2.0 | 架构图技能 |
| @deepseek-harness-tui/dsh-tui | 0.20.2 | 终端交互 |
| dsh-panel-dock | 0.4.0 | 侧栏面板，来源为 [v0.4.0 归档](https://github.com/Awenforever/dsh-panel-dock/archive/refs/tags/v0.4.0.tar.gz) |
| dsh-external-agents | 0.3.2 | 调用本机 Codex 等，安装方法见上文 |
| dsh-mole | 0.1.10 | 电脑清理工具，配置时不执行清理 |
| dshmarket | 1.88.8 | 插件市场 |
| @xmanrui/dsh-im | 5.14.1 | 即时通信接入，需另行授权 |
| dsh-composer-predictions | 1.3.4 | 输入预测，启用后可能调用模型 |
| @michengai/dsh-archive-manager | 1.10.3 | 会话归档与恢复 |
| dsh-chat-search | 1.3.3 | 搜索聊天记录 |
| dsh-oh-my-claude | 1.8.1 | 通过已登录的 Claude Code 提供模型 |
| dsh-workbench-plus | 0.9.27 | 工作台、终端与预览增强 |

另外三项未直接列入启动配置。`@andrecgoncalves/dsh-balance` 0.4.3 和 `dsh-mobile` 0.9.7 有禁用设置，`dsh-notify-me` 1.28.13 只确认已安装。保留原状态。

旧机桌面模型提供方为 `claude-code`，模型为 `claude-opus-5-5`，推理强度 `max`。只使用外部 Codex 时无需为此安装其他模型提供方。聊天视图为 standard，用量显示 compact，链接新标签打开。输入预测延迟 1 秒，最多 220 tokens、10 条消息、8000 字符、3 条建议、6 条工具说明，超时 20 秒，未单独指定模型。

### 终端版 dsh-tui 和其他入口

终端版在 `@deepseek-ai/dsh-base` 后加载 `@deepseek-harness-tui/dsh-tui` 0.20.2、`@deepseek-ai/dsh-subagent-codex` 0.2.2-rc.5。后者提供 Codex 子代理，旧机的 `subagent-codex` 模型为 `gpt-6-astra`。这是独立于桌面版的配置。`headless` 和 `web` 无额外直接依赖。

[Codex 插件配置](https://developers.openai.com/plugins/build/plugins) · [DSH 的配置与加载顺序](https://github.com/deepseek-ai/DeepSeek-Harness/blob/master/docs/architecture.md)
