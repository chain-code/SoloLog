# 01　四个项目的源码取舍

[回到设计方案](README.md) · [数据与执行设计](02-system.md) · [迁移与评测](03-validation.md)

## 读法与证据边界

2026-12-22 读取四个公开仓库的默认分支头，按提交号下载快照。下文的源码链接都固定到该次提交，表中记录的是分支快照，不能据此断言某个安装包已启用相应功能。核对了选定调用路径、失败分支、测试断言及许可文件。没有启动上游程序、运行上游测试或调用模型。文中“用例”描述源码规定的预期，不代表本机测试结果。只借鉴机制，方案不引入上游代码或服务。

| 项目 | 固定提交 | 根目录许可标注 | 我们要回答的问题 |
|---|---|---|---|
| LifeOS | [b0f3e2457e](https://github.com/danielmiessler/LifeOS/tree/b0f3e2457e94c15e747c1f5bc0167ee46e916c66) | [MIT](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LICENSE) | 什么值得每轮记住，谁能改写它？ |
| OpenViking | [ad3e28cb97](https://github.com/volcengine/OpenViking/tree/ad3e28cb97ed6722e6990517f7ee0247283e312b) | [AGPL-3.0](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/LICENSE) | 怎样在有限篇幅内给对证据？ |
| GBrain | [4b0c594588](https://github.com/garrytan/gbrain/tree/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a) | [MIT](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/LICENSE) | 旧答案怎样退出当前决策，同时仍能解释历史？ |
| Hermes Agent | [d0cb1e9fc1](https://github.com/NousResearch/hermes-agent/tree/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d) | [MIT，另有第三方凭据说明](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/LICENSE) | 一次成功怎样变成可复用、可退役的能力？ |

### 四种回答放在一起

假定某次排查中你纠正了 AI，要求先核对任务是否真的没有执行。LifeOS 提醒我们识别这句话出自谁，OpenViking 提醒我们留下当时依据，GBrain 提醒我们处理它与旧结论的关系，Hermes 提醒我们给复用方法配验证和维护。SoloBase 每次提炼还要问清楚，**这是你这一次的决定、项目约定，还是你愿意带去其他项目的准则？** 仅从语气和出现次数推断，容易把偶然让步固化成长期习惯。

## 1　LifeOS　把高频上下文的写入权收紧

### 路径 A　启动材料与收工记录

| 定位 | 源码实际行为 | 对 SoloBase 的取舍 |
|---|---|---|
| [启动清单](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/StartupContext.ts#L24-L35)、[startupPrompt](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/StartupContext.ts#L88-L119) | 按约定装入宪章、本人身份、助手身份和偏好。识别已有导入，避免重复注入。启动长度超限可警告。子任务只取指定章节。 | 复用“固定短材料＋按任务读取”。本仓已有 AGENTS.md 与 CLAUDE.md 共用正文，按来源和版本去重。用户职业经历、历史对话和全部偏好不默认随每次请求发出。 |
| [写入学习记录](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/hooks/WorkCompletionLearning.hook.ts#L179-L237)、[完成判断](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/hooks/WorkCompletionLearning.hook.ts#L291-L371) | 钩子读取工作目标与验收项，兼容旧记录。已结束且至少有一个完成项才构成这里的显著工作信号。 | 把结束、完成了部分目标、业务验收通过分开。失败、改判、人工中止也有学习价值，允许留一条失败案例。 |
| [送达确认](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/hooks/MemoryTurnStart.hook.ts#L367-L398) | 用发送标识与回执核对上一轮是否交付，未确认的分块保留在队列。 | 检索、打包、客户端收到、采用、有效是不同证据。客户端没有回执时只记录到可证明的层级。 |

### 路径 B　谁能改变下次回答

1. [dispatchItems](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryReviewer.ts#L1027-L1078) 按对象保留单轮最后一次整体替换，防止一次推理拆成多次小改绕过损失检查。[快照校验](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryReviewer.ts#L1108-L1132)把推理前读取的指纹交给写入方。[提案分支](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryReviewer.ts#L1150-L1168)还会检查提案种类阈值，含非本人来源时不自动采纳。普通记忆写入和提案走不同分支，不能据此声称全部变更都经人工审批。
2. [写入损失检查](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryWriter.ts#L176-L208)与[锁内复核](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryWriter.ts#L1243-L1309)同时考虑体量骤减和旧条目被大量替换。[先记事件再改文件](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryWriter.ts#L1316-L1360)允许发现事件已写、文件未更新的情况。[foldState](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/lib/CortexLedgerCore.ts#L341-L370)可从事件和检查点重建状态。
3. [noteValidAt](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryRetriever.ts#L213-L239) 和 [检索过滤](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryRetriever.ts#L1896-L1915)处理事实的有效期，[片段格式化](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryRetriever.ts#L1985-L2004)向模型说明取回的片段不具有指令权限。
4. [内置合成用例](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryReviewer.ts#L1686-L1738)区分保护性拒绝与磁盘写入失败，检查写入和候选排队。[写入自检](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/MemoryWriter.ts#L1534-L1576)检查损坏分隔符修复后的再次写入保持一致。

**纠正如何进到下一轮。** [collectCorrections](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/CorrectionReadback.ts#L76-L121)只选带有纠正来源的失败记录，按时间、描述和开头若干词去重限量。[renderReadback](https://github.com/danielmiessler/LifeOS/blob/b0f3e2457e94c15e747c1f5bc0167ee46e916c66/LifeOS/install/LIFEOS/TOOLS/CorrectionReadback.ts#L124-L145)按字符预算构造提醒，还有按时间复用缓存的入口。中文连续书写时，空格切词未必能归并同一类纠正。建议按被纠正的对象和适用范围定位，文本仅作辅助。撤回发生后按修订使缓存即时失效，不能等下一次定时刷新。

**采用**　对整批提议计算净变化。批准时由本地拿旧版本、目标范围和来源重新核验。涉及“你一贯如何选择”的变化，模型只能建议。把规则变化和普通经历分成两次独立决定。

**舍弃**　不把全量个人身份塞给所有客户端，不用一个全局追加文件承载所有设备的写入。项目已有文件事务、稳定身份和 Git，跨机合并时采用独立事实文件与指向旧版本的修订，免去全局序号竞争。事件只记不可从正文推回的决策与依据，避免另存一份永久全文。

**用例**　你说“这个老项目暂时别动数据库”，AI 在一轮里连续生成三次偏好修改。只展示最终差异，明确只适用于该项目。若你同期改过相关准则，旧预览失效。该决定不能扩散成所有项目永远禁止改表。

## 2　OpenViking　将采集、提炼、检索分开验收

### 路径 A　用户结束工作后，后台失败怎么办

- [commit_async 定义](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/session.py#L1436-L1473)、[锁内快照](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/session.py#L1555-L1596)、[归档标记](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/session.py#L1703-L1753)把输入快照与后续处理分开。任务有自己的标识，队列阶段能使用与快照对应的策略。[长期记忆分批处理](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/session.py#L2868-L2916)及[复用已有差异](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/session.py#L2956-L2973)避免把部分写入等同全部完成。
- [提炼分批计划](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/compressor_v3.py#L435-L476)、[类型与策略开关](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/compressor_v3.py#L496-L559)说明提炼结果依赖启用的类型和策略。[写入前检查](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/memory/memory_updater.py#L905-L951)验证迁移目标。[分拆和依赖迁移](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/memory/memory_updater.py#L1079-L1153)把写失败的替代目标剔除。[无法解析替代目标的测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/session/memory/test_memory_updater.py#L670-L721)明确检查不能调用旧条目的删除。
- [经验来源收集](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/session/memory/experience_lineage.py#L103-L157)辨别真正读成功的经验。[批量读取测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/unit/session/memory/test_experience_lineage.py#L147-L170)只保留批次中成功的 URI。一次调用可能只读到一半，读取成功也没有证明判断正确。

**进一步追到效果统计。** [经验身份与轨迹查询](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/service/agent_evolution/service.py#L112-L156)限定当前用户的经验文件和轨迹范围。[结果分布](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/service/agent_evolution/service.py#L188-L227)在这些关联轨迹上按结果标签计数。[策略覆盖测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/unit/session/test_agent_evolution_policy.py#L38-L61)明确全局禁用后，会话要求启用也不能取回相关记忆类型。这个统计能回答“读过它的工作后来怎样”，单凭成功比例还无法判断“正是它促成了成功”。经常只在难题上被调用的方法，成功率甚至可能偏低。因此个人能力详情保留失败样本和任务难度，净作用靠同题对照验证。

**采用**　让用户先拿到可继续工作的交接记录，后台再提炼候选。保留已完成小步、候选差异和待处理项，失败可单独重试。替代目标和依赖都核实后才停用旧版本。若旧版本已被明确否定，则立刻停用，替代项没准备好时返回缺口。

**舍弃**　不默认归档完整聊天，不为提炼建立常驻远端服务。输入快照限制在本人同意的片段，写入时按原始范围与当前授权的交集重新判断。原始依据过期又不能复取时停止重试。

### 路径 B　同一问题有数百条候选时

| 定位 | 机制 | 设计影响 |
|---|---|---|
| [请求配额](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/retrieve/context_assembler/pipeline.py#L170-L187)、[取候选与准备正文](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/retrieve/context_assembler/pipeline.py#L222-L278) | 用任务目的选配额，处理已返回的条目，按需要读取正文。 | 续做时必须有当前状态，复盘时必须有反例。某类文档分数再高也不能吃完其他类别的名额。 |
| [按预算降级](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/retrieve/context_assembler/budget.py#L85-L131)、[剩余预算再分配](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/retrieve/context_assembler/budget.py#L141-L199) | 先保证能放进候选，再按次序提升到概览或全文。末段允许用空余预算放宽单项上限，仍受总预算限制。 | 先给结论、适用条件、反例和引用，再按需读原件。正文授权与长度控制必须分别实施。 |
| [送出记录](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/openviking/retrieve/context_assembler/pipeline.py#L318-L333)、[空结果测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/retrieve/test_context_assembler_pipeline.py#L717-L745) | 重写后判为无关的条目不计入本轮已提供集合，避免将没交付的内容错误冷却。 | 每轮记录实际发出的引用版本。撤回、纠正、关键风险的通知不被上轮去重压住。 |
| [超长摘要测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/retrieve/test_context_assembler_pipeline.py#L616-L639)、[目录冷却测试](https://github.com/volcengine/OpenViking/blob/ad3e28cb97ed6722e6990517f7ee0247283e312b/tests/retrieve/test_context_assembler_pipeline.py#L894-L920) | 一条过大的资源摘要可退为地址。目录前一轮出现过，其下新文件仍可入选。 | 本地未授权项连地址都不可见。允许读但过长的才退为获准指针。按单项修订去重。 |

**用例**　十篇泛化排查文档与一条项目纠正都命中。即使文本预算极小，也要保留“仅有快照，不能证明未执行”，必要时省略十篇文档。若连决定性条件都放不下，告知证据不足，不能给出省略限定的行动结论。

## 3　GBrain　让新旧判断都能找到自己的位置

### 路径 A　写提案和真正写入之间留一道门

[insertProposal](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/persistence/memory-proposals.ts#L108-L143) 中的提案限定为时间线追加、加链接两类操作。按调用凭据串行处理配额和重试，已有请求返回已有行，由调用者核对摘要。[到期维护](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/persistence/memory-proposals.ts#L189-L217)处理过期和待复核记录。不要把这一条路径误读成 GBrain 所有写入口都默认人工批准。

[prepareApproval](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/persistence/memory-proposals.ts#L240-L279)重新检查来源权限、目标页、修订和链接目标。[approveMemoryProposal](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/persistence/memory-proposals.ts#L297-L343)在事务中锁提案，将写入纳入日志并记录决定。重复请求可以拿到原结果。[并发和回执测试](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/test/serve-http-memory-proposals.test.ts#L298-L352)检查并发决策只落地一次，提交成功后丢失应答也不会多出一条审计记录。

**采用**　将现有 MCP 投递防重延伸到记忆候选。给申请、本人决定、实际生效三个动作不同的结果。批准只对眼前这一版内容和范围有效。把冲突、拒绝、超期、已处理和结果待查分别显示。

**舍弃**　不引入 PostgreSQL 服务或复制其写入协议。本机用既有仓锁和文件事务。在两个离线副本各自批准后，合并时仍有可能得到两份合法、但语义冲突的决定。需要再次按共同前序和作用域核对，不能把单机幂等当作跨机一致性。

### 路径 B　今天怎样做，与当年为什么那样做

| 定位 | 代码行为 | 设计影响 |
|---|---|---|
| [历史意图与来源门槛](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/search/supersession-chain.ts#L83-L140)、[检索策略](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/search/supersession-chain.ts#L1064-L1115) | 区分查询变更史、明确旧版本与通常问题，对时间上界、排除项和来源进行检查。多跳提升受开关控制。 | 三种时间语义显式可选。普通查现行，复盘查当时已知，回顾可用今天的证据重建过去。中文的“之前为什么”不只靠英文关键词猜意图。 |
| [链路预算、循环与分叉](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/search/supersession-chain.ts#L488-L553)、[边界测试](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/test/search/supersession-chain.test.ts#L124-L200) | 限节点和深度，对循环不做普通提升。分叉测试保留两个较新的候选并带分叉标志。一个来源不足的替代关系可能压低原文，却不允许把替代页升上去。 | 直接借鉴分叉暴露和有界遍历。对个人决策收得更严，未经本人确认的替代既不能提升新规则，也不能压低获准的旧规则。存在冲突先提示，不能按较新时间猜赢家。 |
| [取替代页内容](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/search/supersession-chain.ts#L851-L906) | 读取替代页时继续传递来源范围、隐私、信任及日期限制。 | 限制必须在每次取正文、补关联、解释引用时都生效。另一空间的私密修订不能靠计数或旧页标记暴露。 |
| [反馈权重 SQL](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/core/engine-sql/retrieval-feedback.ts#L20-L48) | 页面内容指纹变化时会把旧权重向中性值拉回一半，再结合反馈更新。 | 检索相关性可以衰减。任务是否成功、规则是否有效、是否允许执行均不能由一个检索权重决定。新版本继承历史说明，重新验证行为。 |

**用例**　旧决定要求所有构建走 A。后来项目 X 改成 B，项目 Y 继续用 A。查询 X 时返回 B 和适用版本，查询 Y 时返回 A。问“上个月为什么用 A”时允许召回当时的理由。两台电脑同时对 X 提交互斥方案，系统暂停给出唯一建议，保留两份证据。

**删除还有另一条路径。** [命中候选与按请求查进度](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/commands/forget-purge.ts#L119-L136)把匹配、查询和真正清除分开。[清除前预览与确认](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/commands/forget-purge.ts#L142-L165)先生成试算结果，用确认令牌和预期修订执行，返回后仍会提示过期的派生视图。[命令帮助](https://github.com/garrytan/gbrain/blob/4b0c5945884cd7d721d0dd9bcae8bd4728724b6a/src/commands/forget-purge.ts#L28-L34)明确限定到活动存储。SoloBase 的 Git 历史和已发送材料超出了活动文件，界面要给“本机已清、其他副本待核”的实际状态。

## 4　Hermes Agent　把长期行为放在真实使用中检验

**先分清已有能力与新学会的能力。** [build_skill_nodes](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/learning_graph.py#L82-L121)识别外部挂载来源、使用次数和固定状态，在这段图构建逻辑里遇到重名直接跳过后来者。[build_edges 与统计](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/learning_graph.py#L125-L139)只在两端都存在时形成去重的无向相关边。SoloBase 可以借用来源区分，避免把导入一百个 Skill 说成学会一百件事。现有项目允许跨目录同名，身份必须用来源和 ID。执行依赖有方向，不能从展示用的无向相关边推导。

### 路径 A　如何形成可维护的方法

- [学习提示](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/learn_prompt.py#L32-L67)要求技能有使用条件、平台信息和验证动作。[配套材料](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/learn_prompt.py#L88-L125)将较大的资料放入相对引用的文件中。这里是写作指导，不能把提示中的“应验证”当作已运行的验证。
- [修改锁](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/skill_manager_tool.py#L113-L130)按稳定顺序取得名称锁和实际目标锁。[写入前检查](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/skill_manager_tool.py#L439-L472)与[后台审查和锁定](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/skill_manager_guards.py#L213-L254)区分是否先读取过当前文件、是否已锁定。[固定保护](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/skill_manager_guards.py#L145-L166)中，固定能挡删除但允许补丁。读取锁定状态异常时，交互和后台路径的处理也有区别。
- [生命周期](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/curator.py#L210-L265)区分活跃、久未使用和归档，跳过固定、锁定、定时任务引用的技能。[整理过程](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/curator.py#L932-L964)对试算、归档、可能改写内容的合并采用不同处理。合并前尝试做快照。

**采用**　每项长期能力关联验证案例，保护被依赖的方法。允许“常用”“锁定内容”“允许安装”“允许本次执行”各自独立。候选修订展示差异和影响，不能因为记录缺失就自动解锁。

**舍弃**　不以多久没用判定一项个人能力算错。低频但关键的灾难恢复流程可能一年才用一次。旧能力只能被建议复核、隐藏或归档，不能由模型静默删除。运行环境可以按任务变化，经验和验证保留在本人仓库。

### 路径 B　不要从自己的回答中制造第二份证据

[会话谱系](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/session_search_tool.py#L228-L245)、[检索回声](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/session_search_tool.py#L266-L302)与[历史发现](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/session_search_tool.py#L647-L737)把有共同源头的会话归组，处理当前上下文、压缩后内容和搜索回声。[调用者范围测试](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tests/tools/test_session_search_sender_scope.py#L80-L127)核对共享线程中的实际请求者、不可跨身份读取以及不可见根标题。

[图上编辑回查](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/agent/learning_mutations.py#L40-L102)用内容指纹找旧条目，失效时要求刷新。[MemoryStore 更新](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tools/memory_tool_store.py#L381-L430)锁内重读、处理异常并记录成功版本。[并发编辑测试](https://github.com/NousResearch/hermes-agent/blob/d0cb1e9fc14c2e7a1fb669599ab0493ca970876d/tests/agent/test_learning_mutations.py#L165-L210)检查另一入口新增的记忆没有被覆盖，异常内容保留了备份。

**采用**　同一段对话被总结两次、被另一个模型复述、被同一项目再索引，都不算第二次独立实践。把采集来源、工作案例、能力版本和评测轮次分开标识。列表位置、标题、相似度都不能替代身份。

**用例**　模型第一次猜“原因是锁超时”，第二轮查到第一次的猜测并复述。系统显示一条未核实假设和同一来源，不能增加验证次数。本人纠正后，派生出的旧说明一并待复核。

## 5　四者没有替我们回答的产品决策

| 冲突 | 本方案选择 | 为此付出的成本 |
|---|---|---|
| 记录越全越容易回顾，工作内容越多越敏感 | 只保留授权的工作交接与可验证片段，默认不导入全部会话。长期记忆可回到已批准的相对出处，原证据不可用时明示 | 个别问题需要重新提供材料 |
| 原始经过要忠实，当前结论要能改 | 旧记录保留原意，新结论通过有范围的修订生效。另有清除敏感内容的路径 | 合并、撤回和派生内容需要额外检查 |
| 一项能力要方便使用，角色与流程又可能独立复用 | 任务入口统一，方法、角色、流程和工具保持独立身份与版本，只编排引用 | 需要检查共享依赖变化并解释影响 |
| 自动学习方便，本人授权不能被推断 | 自动生成候选和对照结果。对外公开、改变长期准则、扩大作用域、扩大执行权限分别确认 | 收集箱必须能去重、批审、丢弃，不能靠让用户逐字录入维持 |
| 搜索能找到，仍可能给出错误行动 | 先核验范围、时间、状态和反例，再做排序。以真实任务结果做对照 | 首次需要建少量有明确判定条件的案例 |
| 换模型希望延续个人能力，模型自身又在进步 | 用同一组历史案例比较新模型裸跑、读资料、读资料加方法的边际效果。可以停用过时指令并保留原理 | 需要保留可重放输入、版本和独立验收 |

以上取舍是本项目建议，未假设四个仓库默认都启用了这些路径，也没有根据关注数或上游自报评测分数排序。
