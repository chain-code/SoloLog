# AGENTS.md

本仓工作约定正文在 `.harness/agent-protocol/working-agreement.md`（与 Claude Code 共用）。Codex 不展开 `@import`，所以开始任务前先完整读一遍该文件，按其中约定执行。

只在该文件里修改约定，不往本文件复制正文。

以下入口与 Claude Code 共用同一份正文，动手前先完整读对应文件：

- 所有代码实现自动适用 [ub-mode](.harness/ub-mode/SKILL.md)，动手前必读并遵守。
- 用户说「发版」「发布新版本」「发 x.y.z」「打 x.y.z 的标签」「版本推送」「推版本」→ `.harness/release/SKILL.md`（改版本号、写发布说明、推 main 等 CI 和打包试跑、打标签触发发布、盯运行、核对 GitHub Release）。
- 用户说「AI 工具升级了」「核对 AI 工具」「AI 助手答得不对」「改 AI 的提示词」「录 AI 样本」→ `.harness/ai-assistant/SKILL.md`（不花额度核对 claude、codex、dsh 的拉起参数，录输出样本，调提示词和知识库约定的接法）。
- 用户说「记忆模型连不上」「Ollama 不通」「装 Ollama」「拉记忆模型」「换本机记忆模型」→ `.harness/local-memory/SKILL.md`（本机 Hindsight 的 Ollama 安装、模型拉取和 SoloLog 连接步骤）。
