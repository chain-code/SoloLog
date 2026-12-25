# 个人记忆与能力库验证记录

Windows 本机，2026-12-22。对照[实施边界](04-implementation.md)和[双端同步表](../workspace/10-theme-sync.md)。仅用临时资料源和合成会话。未写入真实客户端配置，未导入个人会话或调用付费模型，未提交或发布。

## 改动与复验顺序

| 工作 | 原因与结果 |
|---|---|
| 核对原型、四份源码笔记、功能表和公开边界，先登记 CAP-01、MEM-01～05、IN-03、PROJ-07 | 分清原件、个人数据与站点输出的归属。预先列出同一语句重扫、改判和撤权等反例 |
| 写入隔离测试，接入 SQLite、三种历史格式、增量游标与监听 | 未登记会话一度会升为通用范围。增加丢失来源测试并改为隔离。覆盖坏记录、追加、截断、压缩、重复扫描、取消和重启 |
| 统一能力与本机项目入口，增加六个视图和收集箱核对 | 保留三种原件和原有公开路径。核对删除不改生效版本。通过工作事项和版本复用验证忘记后的清理 |
| 接入助手、MCP 与授权复验 | 覆盖模拟问答、受管 stdio 连接、新连接初始材料、暂停与撤权。修正 Claude Code 探针临时工作目录的信任配置，复测三端。只在探针自己的临时配置中设置信任 |
| 分离领域规则、应用端口和适配器，接入依赖检查 | 首轮检查发现跨界引用，改为外层组合。五种违规样本被拒绝，合法装配通过。将相同要求写入共用工作约定 |
| 测量一万条数据，改进活动查询 | 从全量排序改为时间索引归并后再读当页正文。补测检索、项目隔离、活动及修订 |
| 复验质量、桌面与真实 Hugo 输出 | Windows 沙箱限制了 Git、链接及 Electron，改用隔离测试环境重跑。桌面首轮有两项超时，原样重跑全套通过。最终构建再次运行工作区、MCP 和项目页用例 |

## 验证范围

| 范围 | 对应检查 | 结果 |
|---|---|---|
| 工程、边界和双端覆盖 | npm run check、MEM-05 memory-boundaries | 类型、静态检查、548 个模块的依赖检查和 4 个脚本测试通过。覆盖表识别 53 项功能、21 个用例键 |
| 核心、桌面组件和 MCP | npm test -- --maxWorkers=5 | 135 个测试文件，1,187 项通过，2 项跳过。追加断言后复跑记忆模块 7 项通过 |
| 桌面 | npm run e2e，含 ability-union、memory-review、projects、clients、inbox | 全量 130 项通过。最终构建用 Playwright 再跑 workspace、mcp、projects 三组 15 项通过 |
| 公开隔离 | npm run test:site，含 abilities、memory、memory-private | 本机 Hugo 0.172.4 和 Chrome 离线验证通过。检查公开输入、根站、子路径站、搜索、路径及静态文件，未输出记忆样例 |
| 模块质量 | V8 覆盖、crapper、dryer、mutator | 使用独立副本和记忆专项测试。core/memory 最高 CRAP 9.8，阈值 0.8 未发现重复。因 Windows 符号链接限制改为隔离副本逐项运行变异，领域提取 17/17、规则 13/13 均被检测。变异范围仅这两个领域文件 |

## 本机性能样本

空白临时 SQLite 中逐条录入 10,000 条不同的语句，每 50 条分为一个会话，共 200 条含“签名产物”。写入约 15.29 秒，关闭时主库约 12.3 MiB。每个操作连续测量 50 次，按耗时升序取第 48 个值。

| 操作 | P95 |
|---|---:|
| 记忆首页 10 条及计数 | 0.17 ms |
| 中文搜索“签名产物”及计数 | 0.84 ms |
| 召回并记录提供情况 | 8.64 ms |
| 活动首页及计数 | 0.35 ms，优化前 34.17 ms |

仅计本机存储调用。未计入扫描原始目录、历史解压、界面绘制、模型耗时或多进程竞争。长历史、深分页、复杂筛选和低速磁盘需要另测。

## 三端探针原表

脚本使用本地模拟模型端点，检查工具实际收到的请求和可用工具。表中“探针 MCP”指故意放入临时配置、预期应被禁用的额外服务。知识库只读工具见“问答”行。这个检查无法证明外部模型会主动选用记忆。

| 工具 | 方式 | 模型拿到的工具 | 探针 MCP 有没有被拉起 | 结论 |
|---|---|---|---|---|
| Claude Code（2.1.355） | 测试 | （无） | 没有 | 通过（请求 1 次） |
| Claude Code（2.1.355） | 问答 | DeferredToolPlaceholder, WebFetch, WebSearch, mcp__sololog__list_tree, mcp__sololog__read_guide, mcp__sololog__read_note, mcp__sololog__search_notes | 没有 | 通过（请求 1 次；另有已知的 DeferredToolPlaceholder） |
| Codex（0.179.0） | 测试 | exec, exec.apply_patch, exec.clock__curr_time, exec.list_mcp_resource_templates, exec.list_mcp_resources, exec.read_mcp_resource, request_user_input_async, send_message_to_user_async, wait | 没有 | 通过（请求 1 次；code mode；另有已知的 exec, apply_patch, clock__curr_time, list_mcp_resource_templates, list_mcp_resources, read_mcp_resource, request_user_input_async, send_message_to_user_async, wait） |
| Codex（0.179.0） | 问答 | exec, exec.apply_patch, exec.clock__curr_time, exec.list_mcp_resource_templates, exec.list_mcp_resources, exec.mcp__sololog_app__list_tree, exec.mcp__sololog_app__read_guide, exec.mcp__sololog_app__read_note, exec.mcp__sololog_app__search_notes, exec.read_mcp_resource, exec.web__run, request_user_input_async, send_message_to_user_async, wait | 没有 | 通过（请求 1 次；code mode；另有已知的 exec, apply_patch, clock__curr_time, list_mcp_resource_templates, list_mcp_resources, read_mcp_resource, request_user_input_async, send_message_to_user_async, wait） |
| DeepSeek Harness（0.3.0-rc.4） | 测试 | （无） | 没有 | 通过（请求 1 次） |
| DeepSeek Harness（0.3.0-rc.4） | 问答 | mcp__sololog__list_tree, mcp__sololog__read_guide, mcp__sololog__read_note, mcp__sololog__search_notes, web_fetch, web_search | 没有 | 通过（请求 1 次） |

## 仍需在真实环境核对

| 编号 | 核对步骤 | 原因 |
|---|---|---|
| MEM-02 | 使用获准的脱敏样本，对照三端历史数量、异常与来源。追加一次对话后再次扫描，核对新增量和遗漏 | 合成历史不能覆盖每一次工具升级、冷归档编码和异常退出 |
| MEM-04 | 分别在获准的外部客户端安装配置，重开连接，让模型复述一个无敏感信息的通用偏好。撤权后复测，另查活动记录与实际回答是否一致 | 外部连接可能复用，模型也可能忽略说明。此处没有改用户配置或让真实模型回答 |
| CAP-01、MEM-01、PROJ-07 | 在 macOS 和常用缩放比例下检查紧凑列表、键盘焦点、跨项目切换及文件监听 | 本机只覆盖 Windows，自动化无法验证个人阅读舒适度 |
