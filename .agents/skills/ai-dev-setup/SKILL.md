---
name: ai-dev-setup
description: 换电脑、临时开发或重建个人 AI 环境时，按需配置 Codex、DeepSeek Harness、两端插件和本机 Hindsight。适用于核对旧机设置、只装某个插件或恢复双库记忆接入。日常写代码和项目依赖安装无需触发。
---

# 换机与临时开发

先看用户要用哪一个客户端、要不要记忆。只说「临时开发」时，优先用当前能工作的客户端。只问配置时给差异和步骤，明确要求配置时再操作。按下表选择范围，用到哪项才读相应文件。

| 需求 | 操作 |
|---|---|
| 临时用 Codex 或 DeepSeek Harness（DSH）写代码 | 做下方快速配置，能打开项目就停。无需 Docker、旧数据或全套插件 |
| 要在 DSH 里用 Codex，或要某类插件 | 读[插件清单](references/plugins.md)，只装所选功能需要的包 |
| 要沿用以前的记忆习惯 | 读[记忆接入](references/hindsight.md)，先确认服务和库，再接对应客户端 |
| 完整换机 | 核对两个客户端，按清单恢复可用插件和记忆接入。已停用和仅有缓存的插件保持原状。旧记忆另需官方备份 |

## 快速配置

1. 在目标机检查 Git、Node.js、npm 和所选客户端是否可用。旧机参考值为 Node.js 24.20.0、Codex CLI 0.180.0、DSH 0.3.0-rc.4。能用的版本优先保留。只在用户需要复现版本时固定版本。
2. 优先使用已安装的桌面端或 CLI。没有安装且用户只想临时使用时，可选下面一条从 npm 启动。首次运行可能联网下载。让用户在官方界面完成登录，不在聊天中收集密钥。

临时启动 Codex CLI。若指定复现旧机版本，改用包名 `@openai/codex@0.180.0`。

```sh
npx @openai/codex
```

临时启动 DSH 网页版。它使用 `web` 配置，桌面版的插件不会随之加载。

```sh
npx @deepseek-ai/dsh web
```

3. 选择账号实际可用的模型，打开目标项目。只为快速开发时不更改全局默认模型。需要还原旧机模型、插件、MCP 时查[插件清单](references/plugins.md)。
4. 完成后说明哪些已就绪、哪些需要登录或缺文件。通过版本、配置和插件状态检查，不发送真实开发任务来试运行。

## 使用边界

- 先识别新机的用户目录、`CODEX_HOME`、`DSH_HOME` 和 Node 路径。修改前备份涉及的文件，逐项合并，保留其他项目、钩子和权限。重复执行时跳过已匹配项。
- 本包的 `assets/` 只作可选安装材料。只在用户选定相应功能后使用。账号、第三方授权和钩子信任由本人在新设备确认。
- 配置快照日期为 2026-12-25。此 Skill 只放在本项目的 `.agents/skills/ai-dev-setup/`，不安装到用户级公共目录。换机时，若项目内已包含该目录，直接在项目里新开会话。若只有 ZIP，将其解压到项目根目录下的 `.agents/skills/`。临时使用也可直接阅读本文和相对路径指向的配套文件。

[Codex 使用说明](https://developers.openai.com/codex/cli) · [DeepSeek Harness 启动说明](https://github.com/deepseek-ai/DeepSeek-Harness#run) · [Codex 技能位置](https://developers.openai.com/codex/skills) · [DSH 技能位置](https://github.com/deepseek-ai/DeepSeek-Harness/blob/master/docs/subsystems/skills.md)
