# Hindsight 记忆接入

临时开发可以完全跳过。本包保留了 2026-12-25 的客户端配置与两个原脚本，没有记忆正文、数据库、模型密钥或历史会话。

## 1. 确认服务和数据

- 旧机使用 Docker 镜像 `images.hindsight.ai/hindsight:1.4.1`，命名卷挂载到 `/home/hindsight/.pg0`。API 和管理台分别绑定 `127.0.0.1:8888` 与 `127.0.0.1:9999`。记忆模型为 OpenAI 兼容服务的 `Qwen4-35B-A3B`。在新机重新配置服务和凭据。远端模型会收到需要处理的内容。
- 先核对已有实例，使用 `/health/ready` 和管理台检查。没有实例、用户需要记忆时，可走 SoloBase「设置 → 个人记忆」部署或绑定。只要同样的规则，可以新建空库，不需要旧数据。
- **要找回旧记忆**，先从旧机「上传 → 个人记忆」取得官方 `hindsight.zip`，核对校验值。只在用户明确要求恢复数据时，按备份所用版本准备独立空实例，核实目标后使用官方 `hindsight-admin restore`。恢复会清空目标数据库架构，不能用它合并两台机器的记忆。先检查库和已知条目，再接入助手。[官方恢复说明](https://hindsight.ai/oss/developer/admin-cli)
- 个人库为 `soulmate`，项目默认取 `coding-agent::{gitProject}`。例如旧机项目目录 `SoloLog` 对应 `coding-agent::SoloLog`，主工作树目录改名要先核对映射。启用自动采集前先确认目标仓库与库名。

## 2. 只安装所选助手的官方接入

[Hindsight Coding Agents](https://hindsight.ai/oss/sdks/integrations/coding-agents) 旧机版本为 0.10.1。先备份涉及的配置文件。已装好的接入先核对，避免重复注册。以下命令适用于两个客户端都要安装的场景。只需要一端时，仅保留对应的 `codex` 或 `dsh` 参数。端口根据新机调整。

```sh
npx @vectorize-io/hindsight-coding-agents@0.10.1 install codex dsh --server self-hosted --api-url http://127.0.0.1:8888
```

在首次启动项目会话前，将以下文件放到新机 `~/.hindsight/`。已有配置时合并相应设置，保留新机有效地址和其他客户端的配置。安装器生成的 `coding-agents/dist/` 由官方管理。

| 随包文件 | 作用 |
|---|---|
| [coding-agent.json](../assets/coding-agent.json) | 全局默认值、两个客户端各自的设置和分库提示。检查 `apiUrl` 使用 `http://127.0.0.1:端口`，个人脚本只在这个地址格式下启用 |
| [personal.mjs](../assets/personal.mjs) | 两端主会话的个人偏好召回。DSH 另提供 `hindsight_personal_retain`。仅将明确、稳定的跨项目偏好写入个人库 |
| [codex-review.mjs](../assets/codex-review.mjs) | 独立 Codex 的记忆检查和漏记补查，按需读取本机相应会话片段。只在使用 Codex 时需要。回执保存在新机，不复制旧机的 `codex-review/` |

## 3. 合并各端设置

**独立 Codex** 在 `~/.codex/hooks.json` 检查下面的命令。文件名要换成新机带引号的绝对路径，由 Node 运行。保留无关钩子，只调整下述 Hindsight 项。

| 事件 | 按顺序核对 | 超时 |
|---|---|---|
| SessionStart | 官方 `coding-agents/dist/codex-sessionstart-hook.js` | 30 秒 |
| UserPromptSubmit | 官方 `coding-agents/dist/codex-hook.js`，再运行 `personal.mjs` | 各 65 秒 |
| Stop | 确认本地脚本已就位后，将官方 `codex-stop-hook.js` 对应项改成 `codex-review.mjs`，避免两者并存 | 8 秒 |

在 `~/.codex/config.toml` 保留官方 `mcp_servers.hindsight`，由 Node 启动 `~/.hindsight/coding-agents/dist/mcp-server.js`，环境变量 `HINDSIGHT_MCP_HARNESS=codex`。个人库单独登记如下。新机端口变化时同步修改。

```toml
[mcp_servers.hindsight_personal]
url = "http://127.0.0.1:8888/mcp/soulmate/"
enabled_tools = ["retain"]
```

**DSH** 在全局 `~/.dsh/cordis.patch.yml` 保留官方 `hindsight` 条目，指向 `~/.hindsight/coding-agents/dist/dsh.js`。在官方管理的区块外增加一次下面的个人库条目。把示例地址改成新机 `personal.mjs` 的绝对文件 URI，目录前缀可参照官方条目。DSH 直接使用原生工具，不在各个 profile 里重复注册。

```yaml
- insert:
    - id: hindsight-personal
      name: "file:///C:/Users/example/.hindsight/personal.mjs"
```

## 4. 核对是否复现

| 项目 | 原机行为 |
|---|---|
| 独立 Codex 项目库 | 首轮 Reflect，备用 Recall 只取 `observation`，预算 1400 tokens，注入超时 60 秒。启用自动初始化和官方库配置管理，Git 采集 `message`，不采集完整差异 |
| DSH 项目库 | 每轮 Recall，类型不限，预算 1400 tokens。关闭自动初始化、Git 采集和库配置接管 |
| 个人库 | 与项目召回分开，每次用当前输入前 160 个字符检索个人偏好，最多 600 tokens。Codex 个人库 MCP 只开放 `retain` |
| 共同设置 | 项目接入要求 Git 仓库。关闭代码库调查、整段会话与动作采集、Sessions API 和自动更新 |

核对端口、脚本路径、重复注册和工具权限，重启所选客户端，由用户在本机确认钩子信任。没有实际核验到首轮召回时报告「配置已核对，实际召回待验证」。无需为验收写入测试记忆。
