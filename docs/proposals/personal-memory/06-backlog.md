# 06　个人记忆引擎选型记录

**已选定 Hindsight。** 实施范围以[本地 Hindsight 设计](08-hindsight-native.md)为准。以下保留选型前的版本、样本和对照依据，原待办已撤销。

## 早期候选对照

| 当时的评估方向 | 开源项目 | 值得复用的部分 | 采用前必须解决的问题 |
| --- | --- | --- | --- |
| 完整能力验证 · TypeScript | [Markgatcha/memos](https://github.com/Markgatcha/memos) · `@mem-os/sdk` 1.6.27 | 提取候选、图谱、时间关系、冲突、合并试算和反馈。先验证可否保留整套引擎，只做界面与必要的授权适配 | 这是 Markgatcha 的 SDK，与 MemTensor 的同名项目分开评估。写后通知无法代替写前核对。旧样本发现单独更新正文后摘要仍可能过期，重放可能恢复已忘记的内容。中文、原生 SQLite 依赖和内存占用须实测 |
| 检索对照 · TypeScript | [codersdfs/open-memory](https://github.com/codersdfs/open-memory) · `@franklinww/open-memory` 0.4.0-beta.2 | 本地 SQLite、关键词与向量混合检索、排序和上下文预算 | 测试中遗漏项目过滤会命中其他项目，普通删除后仍可读到旧行。显式限制范围并验证清理。检索后的自动强化不能作为本人认可 |
| 进程内检索备选 · Rust | [plugmem](https://github.com/m62624/plugmem) 0.12.0 | 原生 Node 接口、本地检索、时间条件。可单独比较候选排序 | 旧样本中跨项目标签的相近表述会干扰冲突判断。先验证物理隔离、删除和中文否定句，再考虑写入 |
| 完整流程备选 · Rust | [mem7](https://github.com/mem7ai/mem7) 0.3.3 | 提取、去重、更新流程 | 自动落库时机、重启后的状态与删除语义仍需复验，尤其要能在覆盖本人修订前拦截 |
| 允许按需子进程时 · Go | [Engram](https://github.com/Gentleman-Programming/engram) 3.8.0 | SQLite 全文搜索、按主题修订、MCP 标准输入输出 | 以独立可执行程序运行。旧样本重放同主题句子会改变当前值。首次启动还需排查旧库自动迁移对现有数据的影响 |
| 本地独立服务 | [Hindsight](https://github.com/hindsightai/hindsight) | 官方客户端集成、记忆查询与修改、原生备份和恢复 | 核对本机 Docker 容器升级及恢复路径 |

## 早期源码对照

| 项目 | 对 SoloBase 有直接价值的设计 |
| --- | --- |
| [LifeOS](https://github.com/danielmiessler/LifeOS) | 控制每次启动携带的信息量和谁能改写长期偏好。把交接摘要与本人原话区分开 |
| [OpenViking](https://github.com/volcengine/OpenViking) | 分开采集、提炼、检索与上下文组装。先提供简短结论和引用，按权限展开来源 |
| [GBrain](https://github.com/garrytan/gbrain) | 分开当前有效判断与历史修订，保留来源、更正、替代关系和条件例外 |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | 让实践经验经过独立验证再沉淀成方法，允许维护、替代和退役，防止模型引用自己的总结制造重复证据 |

四个项目的固定提交、关键文件和测试依据见[早期源码对照](01-source-review.md)。这些机制可以独立借鉴，无需整体迁移用户的助手、资料库或能力库。

## 隔离样本记录

此前 Windows 隔离实验使用 18 个相关中文问题和 3 个无关问题。相关问题包含片段、组合和改写各 6 个。首位命中指第一条返回结果正好对应预期记忆。下表只描述当时固定配置的小样，未使用真实个人会话或付费模型。

| 方案 | 相关问题首位命中 | 18 问合计返回条数 | 无关问题出现返回 |
| --- | ---: | ---: | ---: |
| SoloBase 当前检索 | 13 / 18 | 14 | 1 / 3 |
| Open Memory 默认配置 | 9 / 18 | 9 | 0 / 3 |
| Open Memory 阈值调至 0.35 | 15 / 18 | 36 | 2 / 3 |
| MemOS SDK 关闭向量或使用当时的本地哈希向量 | 0 / 18 | 0 | 0 / 3 |
| MemOS SDK 注入按样本词典生成的测试向量 | 15 / 18 | 36 | 2 / 3 |

调参后多命中两题，同时多返回 22 条候选。样本词典还使用了这批资料，不能据此推断对新项目的效果。这些结果没有测试 Hindsight。

复核线索留在原调研机器。三种语言的笔记位于 `.local/diagrams/research_notes/SoloBase 轻量记忆引擎选型/`，中文样本汇总见 `.local/ts-engine-research/smoke-zh-final.txt`。日志中的 `plugged` 指给 MemOS SDK 注入测试向量的配置，与 Rust 项目 plugmem 无关。这些临时材料不随仓库分发。
