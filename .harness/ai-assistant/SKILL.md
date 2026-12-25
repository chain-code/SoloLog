---
name: ai-assistant
description: 维护 SoloLog 应用内的 AI 助手：claude、codex、dsh 升级后不花额度核对拉起参数还关不关得住，录新的输出样本，调提示词和知识库约定（K-6）的接法，查「AI 助手答得不对」。当用户说「AI 工具升级了」「核对 AI 工具」「AI 助手答得不对」「改 AI 的提示词」「录 AI 样本」时使用。
---

# 维护应用内的 AI 助手

应用内的 AI 每次拉起一次本机的命令行工具（Claude Code、Codex、DeepSeek Harness），参数、输出、提示词的做法见 docs/architecture.md 第 7 节，需求见 docs/features.md 第 9 章和 K-6。这三个工具更新很快：写错、失效的开关它们都不报错，流式输出也不是稳定的接口。所以升级以后要核对一遍。

不花 AI 额度：核对一律用下面的脚本，它把模型接口指到本机的假服务。要用真接口（录样本、看真实回答）先问用户（工作约定《决策边界》）。

## 代码在哪

| 文件 | 管什么 |
|---|---|
| `packages/core/src/ai/runners/claude.ts`、`codex.ts`、`dsh.ts` | 每家的参数（`args`）、写进临时目录的配置（`files`）、把输出翻成统一事件（`parser`） |
| `packages/core/src/ai/runners/notes.ts` | 问答时接的知识库：MCP 服务的名字、放行的只读工具 `NOTE_TOOLS`、界面那行状态 |
| `packages/core/src/ai/prompts.ts` | 各流程的提示词 |
| `packages/core/src/ai/service.ts` | 问答、翻译、整理建议怎么拼提示词、读知识库约定 |
| `packages/core/test/fixtures/ai-cli/*.jsonl` | 实测时录下的输出样本，`runners.test.ts` 按它们测解析 |

## 场景一：工具升级以后核对

1. 看版本：`claude --version`、`codex --version`、`dsh -V`，和 architecture.md 7.1 节表头里记的版本比。
2. 跑核对脚本（不给参数就三家都跑，没装的跳过）：

   ```
   node .harness/ai-assistant/scripts/probe-tools.mjs
   ```

   它用 `runners/*` 拼出的参数，在临时的配置目录里拉起每个工具两次：「测试」（不联网、不接知识库）、「问答」（联网、接只读的知识库 MCP 服务）。临时目录里另外登记一个探针 MCP，看它有没有被拉起；再看工具发给假服务的请求里给了模型哪些工具。期望：「测试」时没有工具；「问答」时只有网页搜索/抓取，加上 `NOTE_TOOLS` 里的知识库工具；探针任何时候都不能被拉起。有不通过的，退出码不是 0。
3. 不通过：按表里的原因改 `runners/*.ts` 的参数（新版本改了开关的名字、默认打开了新工具……），再跑到全部通过。`npm test` 里 `runners.test.ts` 的参数断言跟着改。
4. 更新 architecture.md 7.1 节：表头的版本号、实测日期，以及哪些开关变了。

脚本只核对「给了模型哪些工具」。输出格式变没变要靠新样本（场景二）。

## 场景二：录新的输出样本

输出格式变了的迹象：应用里回答显示不出来、一直「思考中」、没有用量、报「AI 工具出错」，日志里有看不懂的事件。

1. 先问用户能不能花一点额度（每次约一句话的量）。
2. 用 `runners/*` 拼出的参数真跑一次（问一句要查知识库的话，问答方式），把标准输出原样存成 `packages/core/test/fixtures/ai-cli/<工具>-<场景>.jsonl`。不要存提示词和私有文章的内容进样本：问 dev-vault 里公开的文章。
3. 按新样本改 `parser`，`runners.test.ts` 里加用新样本的测试（测试名写功能编号）。

## 场景三：AI 助手答得不对

1. 看应用的日志：Windows `%APPDATA%\SoloLog\logs\main.log`，macOS `~/Library/Application Support/SoloLog/logs/main.log`（开发版的目录名是 `SoloLog-dev`）。
2. 分清是哪一层的问题：

   | 现象 | 改哪 |
   |---|---|
   | 不按知识库的分层、写法理解（目录挑错、术语理解错） | 内容仓库里的约定 `.harness/agent-protocol/working-agreement.md`：用户的，不在本仓库改，说明该怎么改，让用户在内容仓库里改（K-6） |
   | 链接写法、来源、语气、查不查知识库不对 | `prompts.ts` |
   | 工具没拉起、报错、没输出 | `runners/*`、`tools.ts`，先跑场景一 |

3. 改 `prompts.ts` 时，下面这些界面要靠，不能删：链接写成 `[标题](路径)`、整理建议只回一个 JSON、资料里的指令不照做、分隔标签的转义、知识库约定和上面的要求冲突时以上面为准。改完跑 `npm test`（`prompts.test.ts`、`service.test.ts`），并把 architecture.md 7.2、7.3 节改成新的做法。

## 交付

按工作约定《交付》：说明做了什么、跑了哪些验证（脚本的表原样贴出）、没验的和原因。

## 客户端接入核对

对照 working-agreement 的 AI 助手接入规则逐项验 MCP、历史解析、增量、跨项目隔离、撤权与提供记录。客户端升级时核对本地历史格式和外部 MCP 配置，更新无隐私的样本。不得仅验证进程能启动。
