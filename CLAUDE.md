# CLAUDE.md

本仓工作约定正文见下方引用文件（与 Codex 共用），只在那里修改，不往本文件复制正文。

@.harness/agent-protocol/working-agreement.md

以下入口的正文与 Codex 共用，动手前先 `Read` 对应文件，不要 `@import` 进来：

- 所有代码实现自动适用 [ub-mode](.harness/ub-mode/SKILL.md)，动手前必读并遵守。
- 用户说「发版」「发布新版本」「发 x.y.z」「打 x.y.z 的标签」「版本推送」「推版本」→ `.harness/release/SKILL.md`（改版本号、写发布说明、推 main 等 CI 和打包试跑、打标签触发发布、盯运行、核对 GitHub Release）。
- 用户说「AI 工具升级了」「核对 AI 工具」「AI 助手答得不对」「改 AI 的提示词」「录 AI 样本」→ `.harness/ai-assistant/SKILL.md`（不花额度核对 claude、codex、dsh 的拉起参数，录输出样本，调提示词和知识库约定的接法）。
- 用户说「记忆模型连不上」「Ollama 不通」「装 Ollama」「拉记忆模型」「换本机记忆模型」→ `.harness/local-memory/SKILL.md`（本机 Hindsight 的 Ollama 安装、模型拉取和 SoloLog 连接步骤）。
