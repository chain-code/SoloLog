# 06　OpenKnowledge 架构研究

[返回提案](README.md) · [模块和工程约束](02-architecture.md) · [上传和发布详规](03-delivery.md)

**研究范围**　目标产品 SoloBase 沿用 SoloLog 的本地技术栈。目标是让同一份资源在写作、查找、复用、上传和公开展示时都能追溯到来源。本轮借鉴 OpenKnowledge 拆分职责和核对变化的办法，继续采用本地文件、单窗口、三个工作区包。上游证据固定到下述快照，右侧为本次目标设计的取舍。功能范围以 [01](01-product.md) 为准，工程落点见 [02](02-architecture.md) 和 [08](08-engineering.md)。现有实现见[架构文档](../../architecture.md)。

## 比较范围

已有两张调研图标注 v1.0.2，可用于理解本地编辑、AI 查改与云端协作三条路径。本次固定到 [OpenKnowledge 提交 2f6560e](https://github.com/inkeep/openknowledge/tree/2f6560ea80083f1f6472cec2823d8372233b848e)，与上一轮编辑器对照相同。未确认旧图对应此提交。表中链接均锁定该快照，目录以仓库根为起点，源码路径省略 `packages/`。

上游的[本地库和云端库](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/docs/content/reference/core-concepts.md#L68-L73)有不同的存储方式。[文件夹同步](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/docs/content/features/folder-sync.mdx#L7-L23)维护云端库的本地副本。[网页发布](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/docs/content/teams/share-a-page.mdx#L28-L44)另有公开副本、更新和撤下操作。**SoloLog 同样将上传源仓库与发布站点分开。** 单一资料源 Git 上传、六类资源按字段公开、Hugo 新主题和整站部署是本项目的设计。

## 1. 程序按职责组装，首页按资源组织

OpenKnowledge 的 `core` 提供共享能力，许多业务逻辑在 `server`。SoloLog 的 `core` 已负责业务。迁移时对照每段逻辑的调用者和写入权限，避免仅凭包名拆包。

| 上游机制和源码 | SoloBase 的采用范围 | 实现时验证 |
|---|---|---|
| [node-sqlite-host/src/boot.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/node-sqlite-host/src/boot.ts#L225-L354) 组装存储和运行时。[server/src/brain-application.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/brain-application.ts#L193-L245) 接收持久化、会话和读取依赖，再组织业务。 | 保留 `createCore` 装配入口。按业务域提供明确的读接口和写操作。桌面端组合各域的结果，各域不导入桌面端界面或互相修改文件。 | 用临时仓库和注入的假服务，脱离 Electron 仍能生成同一份上传清单和发布预览。 |
| [desktop/src/preload/index.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/desktop/src/preload/index.ts#L1689-L1697) 暴露桌面桥。[core/src/brain-tool-schemas.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/brain-tool-schemas.ts) 集中导出工具输入输出约定。 | Vue 只经预加载和 tRPC 调用主进程。主进程校验参数，MCP 保留 stdio。两端调用相同业务规则，独立决定开放哪些操作。不引入本机 HTTP 服务。 | 在 MCP 只读模式下，桌面端仍可编辑。即使界面隐藏按钮，外部调用也不能绕过只读规则或获得发布能力。 |
| [core/src/resource-id-format.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/resource-id-format.ts#L10-L36) 区分库、文档、绑定、公开页、快照和任务。[cli/src/mcp/brain/federated-brains.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/cli/src/mcp/brain/federated-brains.ts#L573-L623) 处理同名库与无法核实的别名。 | 资源引用带来源和类型。源文件版本、公开地址、发布批次各有用途，标题只供展示。来源换绑后旧计划失效。不得向文章强加专用字段。 | 两个项目都有「发版」时，按来源定位。旧目标不可用时提示重选，不能静默改用另一个同名项。 |
| [server/src/brain-action-authority.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/brain-action-authority.ts#L14-L50) 区分项目和指定文档范围，并在[变更时复核授权](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/brain-action-authority.ts#L95-L100)。 | 核心层针对具体操作、来源、对象和目标判断权限。可发现、可读、可改、可执行、可交给模型、可上传、可公开各自判断。 | 仅把工具说明关联到文章，不能运行工具、外发脚本或公开脚本。确认之后若权限收窄，执行前终止。 |

## 2. 文件、索引与版本各管什么

| 上游机制和源码 | SoloBase 的采用范围 | 实现时验证 |
|---|---|---|
| [sqlite-storage/src/brain-storage.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/sqlite-storage/src/brain-storage.ts#L349-L369) 提供历史、变更信号、技能导入与同步记录。[local-brain/src/file-sync.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/local-brain/src/file-sync.ts#L169-L225) 单独处理磁盘变化。 | 文章继续由内容仓库保存，只经 `core/vault` 写入。其他五类与待办由各自模块解释，同一资料根仍统一经 vault 写入。全文索引和推导出的反链可重建。手动关联和公开地址须有可备份的权威记录。沿用现有索引技术。 | 清空索引再重建，搜索和反链恢复，手动关联与发布选择不变。缺少公开基线不能推断访客站点状态。 |
| [server/src/conditional-documents.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/conditional-documents.ts#L58-L100) 按文档和名称空间取得独占访问并复核对象。[server/src/mutation-gate.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/mutation-gate.ts#L22-L50) 关闭时拒绝新写入并等待在途写入。 | 同一目标由一个模块负责写。沿用跨进程锁、版本校验与原子写。任务按实际占用的仓库和目标互斥。切换来源前完成保存，停用旧来源的监听和任务入口。 | 在预览后由另一进程改文，保存和还原均须报告冲突。切换来源时，不得把延迟到达的结果写到新来源。 |
| [server/src/cc1-broadcast.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/cc1-broadcast.ts#L174-L230) 按频道、接收范围合并通知。[node-sqlite-host/src/local-file-change-relay.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/node-sqlite-host/src/local-file-change-relay.ts) 在接收端就绪前去重暂存路径。 | 写入成功后通知受影响的来源、对象和版本。索引、关系、未上传标记和公开差异各自刷新。事件只提示变化，不传完整正文，不直接触发发布。 | 启动期间发生修改、同一修改收到两次通知、切库后收到旧通知，都能回到当前文件状态。无法判断时重扫该来源。 |
| [core/src/search/brain-search.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/search/brain-search.ts#L262-L322) 按 ID 增量替换，旧基线、重复 ID 或大量变化触发重建。另有 [sqlite-storage/src/search-query.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/sqlite-storage/src/search-query.ts) 的查询预算。 | 复用中文分词、MiniSearch 和索引 worker。先限定来源，再按名称导航或内容相关性排序。公开站从公开产物单独建索引。 | 私有命中不影响站点结果总数、补全、摘要和排名。切断来源后，旧缓存不能继续返回标题。 |
| [server/src/link-graph-index.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/link-graph-index.ts#L599-L660) 替换文档出链时先移除旧反链，再记录来源位置。 | 标准 Markdown 引用、用户手动关联、工作流运行依赖分别解释。手工关联及原因仅本人可见，正文链接和直接依赖须两端公开且关系获准才能展示。运行依赖不能被普通链接满足。 | 删除正文链接后相应反链消失，手动关联保留。工作流缺少依赖时阻止执行，网站只展示已审核的说明。 |
| [app/src/editor/TiptapEditor.tsx](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/app/src/editor/TiptapEditor.tsx#L281-L340) 绑定协作文档。[时间线分组](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/sqlite-storage/src/history/timeline-grouping.ts#L61-L107) 与[三方合并](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/bridge/merge-three-way.ts#L17-L48) 分别处理历史归并和内容保留。 | 复用现有 Marko 的 Tiptap / ProseMirror 与 Book 分列，不再引入第二套编辑依赖。区分手动编辑、工具写回和恢复。还原生成一次新修改。删除与改写冲突时由用户决定。 | 用同一原文分别测试修改不同段、修改同一段、一侧删除另一侧改写。历史预览不能自行保存或覆盖新版本。 |

## 3. 复用、上传、公开各有自己的确认

| 上游机制和源码 | SoloBase 的采用范围 | 实现时验证 |
|---|---|---|
| [技能分组](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/skills-catalog/dedup.ts#L41-L85) 结合范围、名称和[全包摘要](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/skills-catalog/bundle-hash.ts#L7-L23)。[server/src/skill-reimport-plan.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/server/src/skill-reimport-plan.ts#L16-L54) 依据记录的来源与文件清单识别上游删除。 | 采用整包摘要、文件清单和作用域，分别校验资料源与安装副本。三方更新仅保留研究结论，不纳入本轮。 | 仅脚本变化也使旧计划失效。同名安装不覆盖，不顺带更新其他项目。 |
| [core/src/agent-registry/fold.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/agent-registry/fold.ts#L13-L61) 区分探测状态、前置条件和需确认事项。[apply.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/src/agent-registry/apply.ts#L107-L136) 通过注入的执行函数应用集成计划，前置步骤失败时跳过依赖项。 | 将这种分工用于工具、Agent 和工作流。定义描述用途，运行前核对本机可用性、输入版本与授权，本轮显示每步结果，中断后凭最小回执核实，核实后清理。工作流编排是 SoloLog 的扩展。 | 能搜索到某 Agent 且已安装客户端，仍可能缺少所需工具。指出缺失项和受阻步骤，不能暗中安装、执行或发布。 |
| [daemon/src/review-snapshot.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/daemon/src/review-snapshot.ts#L923-L972) 重查绑定、根目录身份、策略、本地及远端状态。[approved-batch.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/daemon/src/approved-batch.ts#L27-L57) 区分过期、中断和失败。 | 全局上传固定到当前单一资料仓库。展示工作区差异、已暂存内容和待推提交。执行前重验目标、分支和内容。源仓上传和部署推送分开确认，回执互不代替。 | 源仓已提交、推送时失联，先核对远端再决定重试。部署仓与项目安装目录始终不进入源仓上传清单。 |
| [app/src/lib/publish/site-api.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/app/src/lib/publish/site-api.ts#L18-L57) 分开查询公开页和构建快照。[publish-attempt-state.ts](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/app/src/components/publish/publish-attempt-state.ts#L121-L207) 核对发布批次，区分失败与结果未确认。 | 全局发布从获准内容生成站点输入，隔离构建、检查并交付同一批产物。桌面端由任务推送状态。区分源版本已上传、部署仓库已推送、线上已核实。 | 部署推送后断联，先查远端再决定是否重试。旧回执不覆盖新任务。未验证线上站点时不得显示「已上线」。 |
| [官方网页发布说明](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/docs/content/teams/share-a-page.mdx#L28-L42) 描述再次发布、撤下和地址保留。[已发布列表](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/app/src/settings/sections/BrainPublishedPagesSection.tsx#L46-L75) 单独管理公开状态。 | 公开站沿用桌面视觉与阅读结构，Hugo 只拿允许公开的字段和资源。文章可显示正文，其他五类仅展示允许的说明或卡片字段。撤下时保留地址归属，防止旧链接指向无关内容。 | 改为私有后明确提示线上旧版尚在。撤下后检查页面、附件、导航、反链、搜索、RSS 与站点地图。历史提交和外部缓存不能承诺抹除。 |

## 4. 一条端到端验收路径

以「校验安装包」工具为例。文章引用其说明，Skill 引用该工具，工作流要求其通过校验才能继续。

1. 只改本地脚本。工具版本变化，依赖它的运行计划需复核。已审核的公开说明没有变化时，网站不应提示正文更新。
2. 在工作流页打开全局上传。只推送同一资料源中已核对的内容。成功后检查网站，线上版本保持不变。
3. 改写工具公开简介。发布预览显示简介和相关文章之间的公开链接。脚本本体、绝对路径、私有 Skill 名称与任务日志均不可见。
4. 确认之前将文章目录改为私有。原批次必须停下。重新生成时列明文章撤下、工具页链接变化和派生文件变化。
5. 用本地测试仓库模拟部署响应丢失。先核对部署仓库的实际提交，再单独确认公开页是否更新。重新打开桌面端后不得因缺少回执自动再推一次。

## 5. 把模块边界变成可检查的约定

上游用 [子路径导出](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/packages/core/package.json#L1102-L1107) 明示可用入口，用 [结构快照检查](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/scripts/check-schema-snapshot-clean.sh) 和 [工具契约检查](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/scripts/check-cloud-tool-contract.sh) 发现意外变化。SoloBase 沿用现有工程工具，按下表逐项落实。

| 变更点 | 工程文档必须写明 | 拟增加的验证 |
|---|---|---|
| 新模块或跨域调用 | 功能归属、唯一写入方、允许依赖、公开入口、禁止访问的内部目录 | 在现有 dependency-cruiser 上限制跨域深层引用。准备一个违规导入样例，确认检查会失败。 |
| 命令、事件或 MCP | 调用者、参数和结果、版本条件、副作用、错误、取消及兼容范围 | 对现有工具清单和参数做兼容性回归。覆盖只读、撤权、重复调用、迟到回执。 |
| 新资源类型 | 权威来源、识别方式、可检索字段、关联类型、上传资格、公开字段、执行能力 | 对未声明的能力默认拒绝。用同一资源样例核对桌面详情、搜索、模型输入、上传清单与公开产物的差别。 |
| 公开模板或导出字段 | 允许公开的字段、旧地址处理、主题兼容、预览和撤下规则 | 在私有标题、脚本和日志放入不同测试标记，逐项检查生成文件及文件名。单独验证 Hugo 旧文章、分列和中文锚点。 |

同一 Git 根的目录布局、资料与本机项目的区分、外部 MCP 授权、私有祖先、安装范围和公开站的基线策略，均来自[本项目的决定](09-review.md)。上游源码用于说明机制，不能代替本仓对既有协议、客户端及旧站的回归验证。

**证据边界**　 本文依据锁定源码、公开说明和本仓设计约束。未运行上游云端、桌面协作或真实站点部署。上游[包清单](https://github.com/inkeep/openknowledge/blob/2f6560ea80083f1f6472cec2823d8372233b848e/package.json#L1-L6)标明 GPL-3.0-or-later。本提案只借鉴机制与测试思路，未引入上游实现、依赖或素材。
