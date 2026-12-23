# 工作状态

## 两批修复

[v1.2.67](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.67) 已包含下表的 38 条提交、后续 [70 条修复](https://github.com/haohaomin/cursor-byok/compare/b301e1f4...791d018a)和 [209 个 PR](pull-requests.md)。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/51097123731) 与[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/51102445686)均通过。20 个文件的大小与 SHA-256、7 份签名和 3 份更新清单已核验。[版本差异](https://github.com/haohaomin/cursor-byok/compare/v1.2.65...v1.2.67) · [Issue 清单](issues.md)

| 合入批次 | 交付内容 | 验证记录 |
| --- | --- | --- |
| [第一批，19 条提交](https://github.com/haohaomin/cursor-byok/compare/486a5017...a94349e1) | 接管恢复、桌面偏好、规则范围、编辑快照、实时输入与摘要期间的后台通知 | 64 个 Rust 测试目标共 1,228 项通过 |
| [第二批，19 条提交](https://github.com/haohaomin/cursor-byok/compare/a94349e1...b493e620) | 交接分支的后续代码和测试，另修复空角色目录影响规则文本及前端测试端口冲突 | 最终代码通过 1,626 项 Rust 测试、221 项插件测试、33 项桌面端测试、24 项脚本测试和 24 个浏览器场景 |

此前 [PR #130](https://github.com/haohaomin/cursor-byok/pull/130) 已于 12 月 10 日合入 [b13b58f0](https://github.com/haohaomin/cursor-byok/commit/b13b58f0)，同样晚于 v1.2.65。两批验证使用不同代码版本，不能把测试数量累加。第二批在 macOS 上通过格式检查、严格 Clippy、类型检查和桌面调试构建。浏览器测试使用隔离数据与模拟响应，覆盖 17 个压缩设置场景和 7 个模型选择场景。12 月 18 日这两批推送均跳过 CI。上表保留当时的本地验证结果。

### 按问题查找修复

| 用户遇到的问题 | 已合入 main 的处理 | 提交与回归 |
| --- | --- | --- |
| #172、#174、#337、#504 插话或断线后丢字、重复执行 | 保留部分文字和成功的工具结果，已确认的输入重传不再重复追加 | [文字保留](https://github.com/haohaomin/cursor-byok/commit/905c32c7) · [交接与恢复](https://github.com/haohaomin/cursor-byok/commit/b8a918ad) · [断线测试](../server/tests/issue172_repro/) |
| #244、#251、#477 角色切换或恢复后权限错误 | 保留挂载信息和只读约束。完整请求可以清空目录，选择规则时不会清空角色 | [Agent Store](https://github.com/haohaomin/cursor-byok/commit/40eddfb9) · [角色更新](https://github.com/haohaomin/cursor-byok/commit/2a0b53ad) · [角色测试](../server/tests/subagent_admission/custom_roles.rs) |
| #155、#300、#327 后台完成、终端退出或目标通知错序 | 摘要交接后继续处理已收到的通知，拒绝过期的目标变更，保留子任务终态 | [后台通知](https://github.com/haohaomin/cursor-byok/commit/a94349e1) · [目标归属](https://github.com/haohaomin/cursor-byok/commit/81ec0bde) · [任务输出](https://github.com/haohaomin/cursor-byok/commit/9ac6ddbd) |
| #296、#341、#464 重连后看不到编辑结果 | 恢复所选分支的快照和工具卡片，缺少原文时不虚构文件基线 | [编辑快照](https://github.com/haohaomin/cursor-byok/commit/54d680c0) · [中断恢复](https://github.com/haohaomin/cursor-byok/commit/95f81853) · [检查点](https://github.com/haohaomin/cursor-byok/commit/f79c69c6) |
| #139、#214、#373、#444 压缩后任务遗漏 | 保留计划、待办和追问。支持为手动摘要和自动压缩选择提示词文件 | [上下文](https://github.com/haohaomin/cursor-byok/commit/be49bf5a) · [提示词](https://github.com/haohaomin/cursor-byok/commit/2ed641c5) · [压缩测试](../server/tests/compaction/) |
| #55、#104、#123 规则被遮蔽、工作区或调试信息过期 | 保留同正文的全局和目录规则，实时刷新工具环境及调试配置 | [规则](https://github.com/haohaomin/cursor-byok/commit/5511bc21) · [运行环境](https://github.com/haohaomin/cursor-byok/commit/1ca5fff3) |
| #102、#110、#126、#379、#389 工具参数缺失、截断或错误重试 | 区分拒绝、截断、上下文超限及可重试错误，校验流式参数 | [审批](https://github.com/haohaomin/cursor-byok/commit/28df766f) · [协议适配](https://github.com/haohaomin/cursor-byok/commit/fd387753) · [插件](https://github.com/haohaomin/cursor-byok/commit/8a2d30d0) |
| #45、#111、#467 检索或代理异常 | 接入本地仓库索引，保留已成功的搜索结果，扩展外连跟随系统代理 | [索引](https://github.com/haohaomin/cursor-byok/commit/6664e666) · [检索](https://github.com/haohaomin/cursor-byok/commit/301640a0) · [代理](https://github.com/haohaomin/cursor-byok/commit/9cfc9d43) |
| #119、#283、#371 换端口丢失偏好或退出接管覆盖设置 | 保存主题和同版本更新提醒状态，仅恢复仍由本地接管持有的设置及账号 | [提醒](https://github.com/haohaomin/cursor-byok/commit/9bca248e) · [接管](https://github.com/haohaomin/cursor-byok/commit/9dab205b) · [主题](https://github.com/haohaomin/cursor-byok/commit/a8c02b52) |
| #99、#122、#314、#317 桌面操作异常 | 修复模型编辑与发现、退出时序，增加图片保存目录和按对话查看图片 | [桌面设置](https://github.com/haohaomin/cursor-byok/commit/fcfe41b8) · [图片](https://github.com/haohaomin/cursor-byok/commit/43e43dda) |

### 仍需验收

优先按 [Issue 复测表](issues.md#优先复测)验证真实客户端的后台通知、只读角色、断线恢复、回滚和长会话。个人仓库 [#131 与 #132](pull-requests.md#2026-12-18-核对结果) 仍开放。原始调查报告和交接资料仅用于追溯，交接分支中的发布工作流改动没有进入主线。

## 历史交付记录

以下各项保留当时的验证版本、平台和未覆盖范围。后续合入情况以上表为准。

**2026-12-06 Issue #244 跨连接交接：**跨连接接管时已接受输入丢失、旧请求准备完成后反向取消新连接的两个失败场景已补修；八项新增回归、1089 项本地工作区、Clippy 和格式检查通过。PR #130 已合入 fork main（合并提交 `b13b58f`），PR 最新 Linux/macOS/Windows/Frontend/Docker 检查通过；本地验证完成，按低频策略未触发主线 CI 或发布，本轮真实 Cursor UI/外部模型未验收，#244 保持部分完成。[报告与证据](history/issues/2026-12-06-issue244-transport-handoff.md)。

**2026-12-05 Issue #244 实时上下文续修：**运行中普通消息和 InjectContextAction 的完整上下文、原子交付及 Run 结束/替换已补修，包含迟到注入拒绝、重放确认和替代 Run 交付；19 项新增回归、本地 1081 项工作区与最终跨平台 CI/Docker 通过。PR #128 已合入并随 v1.2.65 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor UI、外部模型及跨传输交接仍待验，#244 保持部分完成。[报告与证据](history/issues/2026-12-05-issue244-live-context.md)。

**2026-12-05 Issue #244 会话 Hook 续修：**会话 Hook 和手动摘要新上下文遗漏已修复；八项新增回归、1062 项本地工作区、最终跨平台 CI 和 Docker 检查通过，PR #127 已合入并随 v1.2.64 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor + 本地脚本 Provider 的会话/读取/编辑/失败 Hook 对照通过；手动摘要续修仅自动化验收。运行中完整上下文注入已在后续 PR #128 补修交付；客户端省略 Hook 的快照语义及跨传输边界继续保留。[报告与证据](history/issues/2026-12-05-issue244-session-hooks.md)。

**2026-12-05 Issue #244 写入保护实机验收：**真实 Cursor 3.33.23 + 当前后端 + 本地脚本 Provider 的正常写入、外部修改后拒绝覆盖、重读后恢复三项通过。原始客户端结果确认内部读取看到了新内容，但没有消除旧版本冲突；磁盘保留外部修改。环境已恢复，本轮仅补齐证据；真实模型、Agent Store/多代理并发及其他平台仍待验。[报告](history/issues/2026-12-05-issue244-real-write-guard.md)。

**2026-12-05 Issue #139 实机验收：**真实 Cursor 3.33.23 + 当前后端 + 本地脚本 Provider 下，创建计划、同路径/同 inode 修改正文、Plan 拒绝源码、显式切换 Agent 后写入四项通过；原始协议确认 Plan 标记及拒绝时零 Exec。真实模型自主选择、Build/ExecutePlan、文件权限审批和远程路径仍待验收。环境已恢复，本轮仅补齐文档，原修复已随 v1.2.19 发布。[报告与证据](history/issues/2026-12-05-issue139-real-plan.md)。

**2026-12-05 Issue #155 实机验收：**真实 Cursor 3.33.23 + 当前后端 + 本地脚本 Provider 下，审批等待后批准、Skip 拒绝、输出进度/最终通知、摘要先结束后任务退出四项通过；任务在摘要生成期间退出时，客户端暂存完成通知，摘要成功后超过 132 秒仍无恢复请求。#155 保持部分完成，真实供应商与其他交叉边界未覆盖，不测 20 分钟。正式代理已逐字节恢复，隔离服务已停止；本轮仅更新文档。[报告](history/issues/2026-12-05-issue155-real-approval.md)。

**2026-12-05 Issue #244 用户 Hook：**已修复普通/前置/运行中消息的 Hook 丢失，以及手动摘要入口丢失 Hook 的问题；摘要失败后可恢复且重试不重复。六项输入专项、48 项压缩回归、66 个原生纯函数对照及最终 1054 项本地全量回归、Clippy 通过，最终分支/PR/主线 CI 与 Docker 检查通过。PR #126 已合入，v1.2.63 已发布，四平台及 20 项资产、7 份签名、三个更新清单核验通过；真实 Cursor Hook/共享存储待验收。[记录](history/issues/2026-12-05-issue244-user-hooks.md)。

**2026-12-05 PR #193 插件 WebSocket：**已新增明确可选的 Codex WebSocket Provider，共用现有账号，支持同一 Run 的连接复用与增量输入，并补齐结构化错误状态、取消和未完整响应的续传边界。120 项宿主插件、187 项 Deno 与 Clippy 通过；最终分支/PR/主线/Docker CI 通过，PR #124 已合入并随 v1.2.61 发布，四平台及 20 项资产、7 份签名、三个更新清单核验完成。真实账号/Cursor 和性能仍未验收。[实现与交付](history/pull-requests/2026-12-04-pr193-plugin-websocket.md)。

**2026-12-05 PR #193 MCP 网关：**已独立实现并交付 Rust 网关和桌面管理页，支持多后端目录、精确路由、连接测试与独立密钥；PR #125 首轮审查已修复配置竞态、重复轮换、取消顺序和网络边界；15 项 MCP 回归、1045 项工作区测试、Clippy、前端检查与十组浏览器流程通过。最终分支/PR/主线/Docker CI 通过，PR #125 已合入并随 v1.2.62 发布，四平台及 20 项资产、7 份签名、三个更新清单核验通过；真实 Cursor/用户后端与端口转发仍未验收。[实现记录](history/pull-requests/2026-12-05-pr193-mcp-gateway.md) · [采用前失败基线](history/pull-requests/2026-12-05-pr193-mcp-audit.md)。

**2026-12-04 Issue #146 Docker：**已修复构建输入缺失和运行用户主目录不可写，PR #123 已合入并随 v1.2.60 发布。Linux ARM64/x86_64 完整镜像、非 root 启动、Web 页面、管理隔离、重建持久化与正常退出通过；最终分支/PR/主线 CI、四平台发布及全部资产、签名、更新清单核验通过。Docker 需从源码构建，未发布预构建镜像；Docker Desktop、真实供应商及宿主机 Cursor 接管未验收。[记录](history/issues/2026-12-04-issue146-docker.md) · [部署说明](docker.md)。

**2026-12-04 Issue #244 调查中的写入保护缺口：**已复现模型读取后文件被外部修改、整份 Write 未启用原生已读版本检查的问题；补齐 Exec 字段 58/59，隐藏读取保留模型已读记录，局部编辑保留原有竞态关联。五项专项、十二项原生代码/临时文件对照、1002 项工作区回归、Clippy 与格式通过；最终分支/PR/主线 CI 全部通过，PR #121 已合入，v1.2.58 已发布，四平台构建及 20 项资产、7 份签名、三个更新清单核验通过；12-05 三项真实 Cursor/文件验收通过（脚本 Provider），真实模型和共享存储仍待验。[实现](history/issues/2026-12-04-issue244-unread-write.md) · [实机验收](history/issues/2026-12-05-issue244-real-write-guard.md)。

**2026-12-04 PR #194 渠道续修：**独立渠道、空渠道、发布范围、排序/移动、批量推理、目录测速和版本 2 备份已由 [PR #120](https://github.com/haohaomin/cursor-byok/pull/120) 合入并随 v1.2.57 发布。缓存子代理选择的审查意见已复现并补修；最终分支/PR/主线 CI、四平台发布、20 项资产、7 份签名和三个更新清单核验通过。真实 Cursor/供应商未验收。[实现与状态](history/pull-requests/2026-12-04-pr194-channel-management.md) · [使用说明](model-channels.md)。

**2026-12-04 PR #193：**旧补丁的 IPv6 回环识别、普通 Responses 输出预算丢失已用原函数隔离复现，1 项对照通过、2 项失败；不整体采用。当前代理 IPv4/IPv6 HTTP 流及 CONNECT 两项探针通过，SQLite 替代旧统计文件路径；原生 Responses WebSocket 已独立实现：1024 项工作区回归通过，外部 API 补修后另通过 52 项入口回归，前端/桌面构建和六项浏览器验证通过；最终分支/PR/主线 CI 全部通过，PR #122 已合入，v1.2.59 已发布并完成 20 项资产、7 份签名和三个更新清单核验；插件 WebSocket 及 MCP 网关续修已分别随 v1.2.61/v1.2.62 交付，见上方记录；真实服务验收仍待完成。[本轮实现](history/pull-requests/2026-12-04-pr193-responses-websocket.md)。[审查记录](history/pull-requests/2026-12-04-pr193-network-audit.md)。

**2026-12-04 PR #194：**模型发现的循环分页、超大响应及重定向已复现并本地修复，11 项发现模块、23 项管理 API 回归包含在 982 项工作区通过结果中，Clippy 与格式检查通过；最终分支/PR CI 和 Codex 审查通过，PR #119 已合入，主线 CI 与 v1.2.56 四平台发布通过，20 项资产、7 份签名和三个更新清单已核验。该版本不包含完整渠道管理；后续实现见上方续修，真实供应商/UI 未验收。[范围和证据](history/pull-requests/2026-12-04-pr194-discovery-bounds.md) · [使用说明](model-discovery.md)。

**2026-12-04 PR #492：**已复现并本地修复插件普通辅助请求抢占模型调用日志，详细模式会保存刷新正文；970 项工作区、49 项额外插件生命周期、Clippy 和格式检查通过。Claude 订阅 OAuth 插件不采用；PR #118 已合入，最终跨平台 CI 与 v1.2.55 发布通过，20 项资产、7 份签名、三个更新清单已核验。[修复范围](history/pull-requests/2026-12-04-pr492-auxiliary-recording.md)。

**2026-12-04 PR #196 / Issue #36：**当前 Cursor 3.31.15 的 Ctrl/Cmd+K 已重定向到 Agent，不采用旧 Go/Vue 快改补丁。12 项隔离原生函数和两项选区传输合成测试通过；真实快捷键与模型未验收，独立快改/终端生成仍未实现，#36 保持未完成。本轮仅更新审查记录。[采用决策](history/pull-requests/2026-12-04-pr196-current-cmdk.md)。

更新：2026-12-06；最新公开并完整核验版本为 v1.2.65（20 项资产、7 份签名、3 个更新清单），#97–#100、#103–#128 已交付。PR #117 的最终分支/PR/主线 CI 和四平台发布通过；官方生图默认关闭，真实账号、客户端文件审批及图片卡片仍待验收。逐项见 [Issue 清单](issues.md)、[PR 清单](pull-requests.md)和 [历史资料](history/README.md)。

**2026-12-04 Issue #480 / #122：**PR #116 的失败隔离已随 v1.2.53 交付。PR #117 新增默认关闭的官方生图：传输身份/开关快照、客户端参考图读取、官方模型与生图 RPC、客户端二进制保存、原生预览、并发与取消；本地 968 项工作区、Clippy、前端/桌面和浏览器验证通过，首轮 CI 的测试时序断言已修正。最终分支/PR/主线 CI 通过，已随 v1.2.54 发布并完成全部资产、签名与清单核验。真实官方账号、客户端文件权限与图片卡片未验；批量下载、选择目录和轮播仍未实现。[实现与证据](history/issues/2026-12-04-issue480-official-images.md) · [使用说明](official-images.md)。

**2026-12-04 Issue #478 / #121 / #203 / #192 / #415 复核：**官方与自定义模型的两项混合名单合成测试通过，目录与按请求路由已核对，真实多模型 Review 和双窗口并行仍待验；代码引用截图缺少完整围栏、路径及点击结果，保留待复现；#192 的补丁脚本截图缺少模型和原始工具轨迹，不能确认编辑工具故障；#415 需核对 Customize 点击前后的本地/远程 URI。没有新增生产代码，也不将这些项标为已解决。[模型共存](history/issues/2026-12-04-issue478-model-review-check.md) · [代码跳转](history/issues/2026-12-04-issue203-code-links-check.md) · [工具选择](history/issues/2026-12-04-issue192-tool-choice-check.md) · [技能空白](history/issues/2026-12-04-issue415-skills-ui-check.md)。

**2026-12-04 需求范围：**#311 已支持按配置选择子代理模型，自动按价格选模型未实现；#191 的插件账号额度与重置/冷却时间已有交付，真实账号及所需供应商范围待确认。本轮仅核对已有能力。[覆盖表](history/issues/2026-12-04-feature-coverage-check.md)。

**2026-12-04 Issue #104：**已复现并修复多根目录上下文只取首个目录的问题，完整目录列表和客户端 cwd 进入追加式上下文；948 项工作区、53 项编译、99 项关联回归、Clippy 与格式通过。PR #115 已合入，最终分支/PR/主线 CI 与四平台发布通过；v1.2.52 的 20 项资产、7 份签名和三个更新清单已核验。原生 Set up workspace UI、真实模型与远程访问仍待验收。[记录](history/issues/2026-12-04-issue104-workspace.md)。

**2026-12-04 Issue #123：**Windows Cursor 3.31.15 原生日志服务十项隔离检查通过，原截图的启动失败未复现；另复现并本地修复恢复/自动压缩时调试地址、日志路径和会话 ID 丢失。三项基线失败及本地 head 去重缺口已修复，943 项工作区、Clippy、格式及十项最终 context 检查通过；[PR #114](https://github.com/haohaomin/cursor-byok/pull/114) 已补齐显式清空语义并合入，最终 943 项全量、分支/PR/主线 CI 全部通过，v1.2.51 已发布并核验 20 项资产、7 份签名和三个更新清单；真实 Debug 对话和远程工作区未验收。[记录](history/issues/2026-12-04-issue123-debug.md)。

**2026-12-04 Issue #251 续修：**模式提示词编辑已由 [PR #113](https://github.com/haohaomin/cursor-byok/pull/113) 合入并随 v1.2.50 发布核验：默认关闭、公共前缀、七模式完整覆盖、恢复默认、UTF-8 校验及按 Run 快照。936 项工作区、67 项定向回归、11 组浏览器流程、Clippy、前端与桌面构建通过；最终 CI 和四平台发布通过，20 项资产、7 份签名和三个更新清单核验完成。真实 Cursor/供应商仍待验收。[记录](history/issues/2026-12-04-issue251-prompt-editor.md)。

**2026-12-04 PR #483：**CodeBuddy CN 已由 [PR #111](https://github.com/haohaomin/cursor-byok/pull/111) 接入，[PR #112](https://github.com/haohaomin/cursor-byok/pull/112) 补齐独立服务端实际版本加载、能力声明及旧缓存升级；全部最终 CI、自动发布及 v1.2.49 的 20 项资产、7 份签名和三个更新清单核验通过。180 项内置插件 Deno、113 项宿主和八组浏览器流程通过；真实 CodeBuddy 账号及原生 UI 仍待验收。[实现](history/pull-requests/2026-12-04-pr483-codebuddy.md) · [宿主版本补修](history/pull-requests/2026-12-04-codebuddy-host-version.md)。

**2026-12-04 PR #208：**逐模型系统提示词已复现缺口并独立实现，支持开关、前后位置、32 KiB 校验、备份和模型组来源配置；工具续答与摘要保持同一 Run 快照。本地 924 项工作区回归、25 项前端测试、11 组浏览器流程、Clippy 和桌面构建通过，最终分支/PR/主线 CI 通过，[PR #110](https://github.com/haohaomin/cursor-byok/pull/110) 已合入，v1.2.48 已发布并完成 20 项资产、7 份签名和三个更新清单核验；真实 Cursor/供应商待验收。[记录](history/pull-requests/2026-12-04-pr208-model-system-prompts.md)。

**2026-12-03 PR #343 续修：**复现并修复手动/自动压缩的文件来源与模型名占位符不一致，新增文件损坏后保留历史并恢复的集成回归。已提交 [PR #108](https://github.com/haohaomin/cursor-byok/pull/108)；审查另复现读取错误绕过已接收消息的保存，补修后 908 项工作区回归、Clippy 与格式检查通过，最终分支/PR CI 已通过并合入；#109 已对齐 macOS 镜像，主线 CI 与四平台发布通过，v1.2.47 已完成全部资产、签名和更新清单核验。按维护者最终说明，默认文件创建和配置 UI 不在范围内；[记录](history/pull-requests/2026-12-03-pr343-compaction-runtime.md)。

**2026-12-03 PR #353：**已独立实现自动压缩预留空间设置：留空使用现有 10%，固定值另扣模型输出预算；新 Run 读取一次，配置超出窗口或摘要仍过大时保留历史并报错。22 项定向、904 项工作区回归、十组合成浏览器流程、Clippy、前端及桌面构建通过；[PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 已合入，最终 PR 与主线 CI 通过，v1.2.46 已发布并完成 20 项资产、7 份签名和三个更新清单核验。[实现与证据](history/pull-requests/2026-12-03-pr353-compaction-reserve.md)。

**2026-12-03 PR #510：**按当前 API 2 独立接入 GitHub Copilot 内置插件，包含设备码授权、模型发现、Responses/Chat 路由、token 续期、重试和额度冷却；补充 Copilot 上下文溢出标识。24 项 Deno、内置插件无源码加载和 18 项压缩回归通过，已由本 fork [PR #105](https://github.com/haohaomin/cursor-byok/pull/105) 合入并随 v1.2.44 发布，20 项资产、7 份签名和三个更新清单已核验。真实账号、Cursor UI、付费模型和安装包交互仍待验收。[记录](history/pull-requests/2026-12-03-pr510-copilot.md)。

**2026-12-03 PR #496 已交付：**按当前架构独立实现模型组存储、输出前故障切换、Run 独占绑定、预算/实际来源用量、管理 UI 和调用统计；补齐并发冷却和单选键盘操作回归。[PR #106](https://github.com/haohaomin/cursor-byok/pull/106) 已合入，最终分支/PR/主线 CI、浏览器 15 组流程及桌面构建通过；v1.2.45 已发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor/供应商和原生桌面待验收。[实现与发布证据](history/pull-requests/2026-12-03-pr496-alias-audit.md)。

**2026-12-03 PR #491：**本机 Agent 管理接口已按当前架构独立实现，默认关闭，只在回环监听开放；可选 Bearer/X-Api-Key，保存后不回显密钥，保留原生插件安装审批。9 项新增回归包含在 858 项工作区通过结果中，前端和合成浏览器检查通过，已由 [PR #104](https://github.com/haohaomin/cursor-byok/pull/104) 合入，完整分支和主线 CI 通过；v1.2.43 已发布并完成资产/签名/清单核验。[实现与验证](history/pull-requests/2026-12-03-pr491-app-api.md)。

**2026-12-03 PR #512 / Issue #389：**原补丁三类审批边界问题已复现，不原样采用。已独立实现完整动作审查、严格裁决、取消和原生人工重试；15 项 Transport、8 项生命周期/预算/原始 HTTP 流回归通过，849 项工作区回归、Clippy、格式和文档链接检查通过。PR #103 已合入，最终分支/PR/主线 CI 全部成功，v1.2.42 已发布，20 项资产、7 份签名和三个更新清单实际下载核验通过，中文发布说明已回读。插件模型暂保留原生审批；真实 Cursor、Hook 和真实模型仍待验收。[实现与限制](history/issues/2026-12-03-issue389-auto-review.md) · [原补丁审查](history/pull-requests/2026-12-03-pr512-auto-review-audit.md) · [客户端静态契约](history/pull-requests/2026-12-03-pr512-native-contract.md)。

**2026-12-03 上游 PR #497 续修：**#90–#95 已随 v1.2.36/37 发布核验；#96 重置卡到期/消费确认已合入（`6dc41d59`）并随 v1.2.38 发布核验。#97 管理页打开自动刷新已合入（`e9f0d60b`），九组浏览器场景、23 项状态测试、前端与桌面构建，以及最终分支/PR/主线跨平台 CI 通过；v1.2.39 发布失败后，已由 v1.2.40 交付。最近到期展示已独立实现，本地 817 项工作区、86 项宿主插件、47 项 Codex 测试及中英文浏览器检查通过，[PR #99](https://github.com/haohaomin/cursor-byok/pull/99) 已合入，最终分支和主线 CI 通过，已随 v1.2.40 发布核验；[记录](history/pull-requests/2026-12-03-pr497-card-expiry-display.md)。账号偏好与输出前自动切换已由 [PR #100](https://github.com/haohaomin/cursor-byok/pull/100) 合入，完整 PR/主线 CI 通过，已随 v1.2.41 发布核验；[实现与边界](history/pull-requests/2026-12-03-pr497-account-choice.md)；真实账号验收仍待处理。[采用表](history/pull-requests/2026-12-02-pr497-current-audit.md) · [发布故障与修复](history/releases/2026-12-03-single-draft.md)。

**2026-12-02 上游 PR #466 额度窗口：**当前 API 2 已独立实现 5 小时/每周额度，并修复手动刷新与令牌轮换提前解除推理冷却。七项窗口基线和一项令牌轮换基线失败均已修复；53 项 Google、75 项宿主插件测试及 Clippy 通过，真实账号和桌面 UI 未验收。[PR #89](https://github.com/haohaomin/cursor-byok/pull/89) 已合入（`c8891e0`），审查补齐部分窗口、禁用状态和登录/导入取消；最终分支/PR/主线跨平台 CI 通过，v1.2.35 已发布，20 项资产、7 份签名和 3 个更新清单核验通过。[记录](history/pull-requests/2026-12-02-pr466-quota-buckets.md)。

**2026-12-02 PR #378 复核收尾：**当前主线 49 项压缩、预算及重复压缩回归通过，代码采用范围已评估完毕。三项核心缺口已由 PR #71/#72/#73 修复并发布，不重复合入旧补丁；固定参数与有损摘录兜底不采用。Issue #373 仅保留真实 Cursor/供应商验收项，本轮无生产或测试代码变更。[逐项对照](history/pull-requests/2026-12-02-pr378-current-audit.md)。

**2026-12-01 Hook 通知续修：**客户端附加上下文丢失及 Shell 退出后尾部通知遗漏均已复现并本地修复；普通结果、编辑衔接、去重、取消和错误路径专项通过，806 项工作区回归、Clippy、格式检查、分支/PR 跨平台 CI 和 Codex 审查通过，PR #88 已合入（`5066957`），主线 CI 已通过，v1.2.34 已发布并完成 20 项资产、7 份签名和 3 个更新清单核验。真实 Hook 与 Agent Store 冲突未验收。[记录](history/issues/2026-12-01-issue244-hook-context.md)。

**2026-12-01 Issue #244：**已复现并修复 Agent Store 挂载元数据未进入模型上下文，七项专项、794 项本地工作区回归、Clippy 和格式检查通过；PR #87 已合入（`f5718e5`），主线 CI 为 1068 passed / 31 ignored / 0 failed，并随 v1.2.33 发布核验。真实挂载、冲突通知和跨代理路由仍未完成。[记录](history/issues/2026-12-01-issue244-agent-stores.md)。

**2026-12-01 Shell 审批复核：**上游 #293 的旧计时故障在当前 Rust 链路未复现；新增六项协议回归与相关 55 项测试通过，PR #86 已合入（工作区 785 项、最终分支/PR CI 与 Codex 审查通过），主线 CI 全部通过，并随 v1.2.32 发布核验；不移植旧 Go 补丁。该日真实 Cursor 审批尚未验收；2026-12-05 已补齐短时等待/批准/拒绝，摘要重叠故障仍保留。[协议记录](history/pull-requests/2026-12-01-pr293-shell-approval.md) · [实机续验](history/issues/2026-12-05-issue155-real-approval.md)。

**2026-11-30 OAuth 轮询续修：**明确拒绝被当成等待、HTTP 错误 token 被接受的三项失败已复现并独立修复，Codex 插件 26 项、宿主插件 72 项及 Clippy 通过，PR #85 已合入 main；完整 PR CI 和 Codex 审查通过，重复分支 macOS 检查因运行器容量不足取消，主线 CI 最终通过，v1.2.31 已发布并完成资产、签名与更新清单核验。取消后额外重试的上游方案不采用；真实账号与 UI 未验收。[记录](history/pull-requests/2026-11-30-pr360-oauth-boundaries.md)。

**2026-11-30 上游 PR #437：**原补丁的账号限流/鉴权回归已复现，不整体采用；当前静态目录补录三项失败已独立修复，38 项 Google、70 项宿主插件测试、类型检查及 Clippy 通过，PR #83 已合入，最终分支/PR CI 和 Codex 审查通过，主线 CI 与 v1.2.29 发布均已完成核验；20 项资产、7 份签名和三个更新清单通过。思考档位路由、额度桶和真实账号仍待验，见 [记录](history/pull-requests/2026-11-30-pr437-account-regressions.md)。

**2026-11-30 上游 PR #360 复核：**head 更新为 `efffe39`，范围扩大到 462 文件；已复现通用 OAuth 回调缺少 state 仍消费授权等待，当前 fork 同一回归通过。更新地址和公钥改动明确排除，未合入整包，其他新增接入仍需拆分评估。插件连接复用已另行复现并独立修复，72 项插件、2 项代理集成、9 项网络专项及 Clippy 通过，PR #84 已合入并随 v1.2.30 发布核验；[连接复用记录](history/pull-requests/2026-11-30-pr360-plugin-pooling.md)。[本轮记录](history/pull-requests/2026-11-30-pr360-scope-audit.md)。

**2026-11-30 上游 PR #229 补修：**原实现已通过 PR #21 合入；本轮复现并修复空白闭合标签被前置判断跳过。三项基线失败转绿，779 项工作区回归、Clippy 和格式检查通过；PR #82 已合入，最终分支/PR/主线 CI 与 Codex 审查通过，v1.2.28 已发布，20 项资产、7 份签名和三个更新清单实际下载核验通过。真实 Cursor/供应商未验收，标签处理不代表完整的提示词注入防护。[记录](history/pull-requests/2026-11-30-pr229-whitespace-tags.md)。

**2026-11-30 上游 PR #447：**首次 Agent 请求上传被后续心跳超越时误报 400 已复现并修复。[PR #81](https://github.com/haohaomin/cursor-byok/pull/81) 已合入（`7dcbf338`），随 v1.2.27 发布；五项专项、776 项工作区、Clippy、最终跨平台 CI 与 Codex 复审通过，20 项资产、7 份签名、三个更新清单核验完成。真实 Cursor、供应商和 CLI 未验收。[记录](history/pull-requests/2026-11-30-pr447-bidi-startup.md)。

**2026-11-30 上游 PR #483：**原有 25 项隔离测试和类型检查通过，补充三项用例复现令牌轮换后遇到 503 丢失新凭据的返回路径；当前 API 1 补丁不能直接用于 API 2。后台签到按资源类型而非账号记录日期等宿主边界仍待重做。未加入生产插件，[审查记录](history/pull-requests/2026-11-30-pr483-credential-failure.md)。

**2026-11-30 上游 PR #479：**免费服务部分不采用：官方限制第三方调用，隔离用例复现占位工具和多轮请求 ID 问题。通用界面修复由 [PR #80](https://github.com/haohaomin/cursor-byok/pull/80) 合入（`7fafffe`），随 v1.2.26 发布；空目录同步、失败重试、模型启停和中英文入口通过，跨平台 CI/Codex 复审及 20 项资产、7 份签名、三个清单核验完成。原生桌面与真实第三方插件未验收。[审查与界面修复](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)。

**2026-11-30 上游 PR #495 安装功能：**目录安装、确认替换、账号保留、活跃调用保护和原生选择器票据已实现。本 fork [PR #79](https://github.com/haohaomin/cursor-byok/pull/79) 已合入 main（`b5408cb8`），并随 v1.2.25 发布。68 项插件专项、771 项工作区回归、Clippy、前端检查、macOS debug 构建、分支/PR/主线跨平台 CI 通过；Codex 最终复审无未解决发现。20 项资产、7 份签名与三个更新清单已下载核验；原生目录选择与第三方真实账号尚未验收。[修复记录](history/pull-requests/2026-11-29-pr495-custom-plugin-install.md) · [发布核验](history/releases.md#v1225)。

**2026-11-29 上游 PR #466 限流续修：**已复现 RetryInfo/复合时长误用 60 秒，以及 HTTP 429 仍立即请求三个端点；修复后 26 项 Google 插件测试、53 项宿主插件测试（含内置安装/升级加载）、Clippy 与格式检查通过。[PR #76](https://github.com/haohaomin/cursor-byok/pull/76) 最终分支/PR CI 与 Codex 复审通过，已合入 main（`5458edd`），已随 v1.2.23 发布，主线 CI 和全部资产/签名/更新清单核验通过；五小时/每周配额桶及真实 OAuth 账号未验收，见 [记录](history/pull-requests/2026-11-29-pr466-google-retry.md)。

**2026-11-29 上游 PR #466 账号部分：**复现并修复无可用账号时误选失效/冷却账号；加入持久化启停、调用前后检查和全停用后的管理入口。768 项工作区回归、52 项插件专项、Clippy、前端检查与桌面构建通过，浏览器合成账号启停流程已验证。[PR #75](https://github.com/haohaomin/cursor-byok/pull/75) 已合入（`efa6ce2`）并随 v1.2.22 发布，跨平台 CI 及全部资产/签名/清单核验通过；Google 配额桶和真实 OAuth 账号验收仍待完成，见 [记录](history/pull-requests/2026-11-29-pr466-account-availability.md)。

**2026-11-29 输出预算续修：**已复现普通模型调用未为输出保留空间，补齐默认值、JSON 覆盖和插件元数据的调用前解析；六组本地 HTTP/SSE、插件元数据及失败/取消边界通过，760 项工作区回归、Clippy 和格式检查通过。[PR #73](https://github.com/haohaomin/cursor-byok/pull/73) 最终分支/PR 跨平台 CI 全部通过，已合入 main（`c581c5e`）；主线 CI 和 v1.2.21 发布通过，全部资产/签名/更新清单核验完成，真实 Cursor 或供应商未验收，见 [记录](history/pull-requests/2026-11-29-pr378-output-budget-investigation.md)。

**2026-11-29 PR #378 用量续修：**已在真实 CallRecorder + 临时数据库中复现 Resume 和新用户 Start 误用摘要用量、重复压缩；改为持久化请求前缀指纹后复用，删除从调用统计猜测上下文的旧查询。两项基线失败已转绿；数据库升级、清理、模型切换、746 项工作区测试及 Clippy 通过，最终分支/PR CI 全部通过、Codex 审查无发现；[PR #72](https://github.com/haohaomin/cursor-byok/pull/72) 已合入 main（`7290180`），主线 CI 已通过，v1.2.20 已发布并完成 20 项资产、7 份签名与三个更新清单核验，[记录](history/pull-requests/2026-11-29-pr378-context-usage.md)。

**2026-11-29 PR #70 已合并：**Plan 已有文件编辑及 URI 校验补修通过 740 项工作区测试、Clippy、最终分支与 PR 跨平台 CI，已合入 main（`e49afaf`）；主线 CI 与 v1.2.19 发布核验完成。12-05 补齐四项真实 UI/文件验收，真实模型、Build 和文件审批仍待验，见 [修复](history/issues/2026-11-28-issue139-plan-fix.md) · [最新验收](history/issues/2026-12-05-issue139-real-plan.md)。

**2026-11-29 PR #378 / Issue #373 补修：**已复现自动压缩后的模型立即失败时，摘要检查点尚未发布给 Cursor；修复使发布完成后才解除屏障。基线两项断言失败，修复后恢复组 4 项通过，工作区 719 项、Clippy 和格式检查通过，[PR #71](https://github.com/haohaomin/cursor-byok/pull/71) 已通过最终跨平台 CI 并合入 main（`ec4520f`），v1.2.18 已发布，20 项资产、7 份签名和三个更新清单实际下载核验通过。跨 Run 用量已由 PR #72 修复并随 v1.2.20 发布，真实 UI 和供应商仍待验收，见 [修复记录](history/pull-requests/2026-11-29-pr378-checkpoint-publication.md)。

**2026-11-28 Issue #244 项目消息已发布：**已复现根项目缺少 SendMessage 并接通文本输出、原生卡片、根身份和步骤索引；重启、压缩、显式/后台续跑和角色边界已验证，718 项工作区回归及 Clippy 通过。PR #69 已合入 main（`c512727`）；最终提交 `78d3d5e` 的分支、PR 与主线 CI 全部通过，Codex 审查无发现。v1.2.17 已发布，20 项资产、7 份签名和三个更新清单实际下载核验通过；真实项目 UI、SendToAgent 和 Agent Store 未完成。[记录](history/issues/2026-11-28-issue244-project-messages-check.md)。

**2026-11-28 Issue #244 Await 已发布：**已复现工具缺失并接通 Shell、子代理和纯等待三个分支；协议往返与新用户消息中断、707 项工作区回归及 Clippy 通过；PR #68 已合入 main（`46affbc`）；最终提交 `84e9b5d` 的分支、PR 与主线 CI 全部通过。v1.2.16 已发布，20 项资产、7 份签名与三个更新清单实际下载核验通过。[实现与边界](history/issues/2026-11-28-issue244-await-fix.md)。

**2026-11-28 Issue #244 后续：**已修复子代理完成后仍显示后台状态、record-only 不保存状态、旧检查点覆盖完成/待操作通知的问题；新增会话内运行记录和原子更新，保留历史、压缩及取消/失败时的呈现。34 项通知、688 项工作区回归、Clippy 与独立复核通过；PR #67 已合入 main（`a8037b0`），最终提交 `dbbede7` 的分支、PR 与主线 CI 全部通过；v1.2.15 已发布，20 项资产、7 份签名与三个更新清单实际下载核验通过。真实 Cursor/完整项目编排仍待验收。[状态修复](history/issues/2026-11-27-issue244-subagent-state-fix.md)。

**2026-11-27 Issue #244 / 上游 PR #245：**不采用旧编排补丁；继续调查已复现并修复当前 Cursor 新通知 reason 3–6 被拒绝、record-only 误唤醒以及新消息排序问题。25 项通知与 671 项工作区回归、Clippy 及跨平台 CI 通过；PR #66 已合入，v1.2.14 发布及资产核验完成。完整现代 Await、项目协调器通信和 Agent Store/原生通知状态同步仍待实现及实机验收。[通知修复](history/issues/2026-11-27-issue244-notifications-fix.md)；[旧补丁审查](history/issues/2026-11-27-issue244-orchestration-check.md)。

**2026-11-27 Issue #327：**目标模式已在隔离协议测试中实现创建、续跑、完成、暂停/恢复和清除；补齐并发、延迟通知与压缩恢复保护。13 项目标测试、子代理续跑测试、664 项工作区回归及 Clippy 通过；PR #65 已合入 main，审查补齐延迟通知对最新计数的保留，最终 PR 与主线 CI 全部通过，v1.2.13 已发布并完成 20 项资产、7 份签名和三个更新清单核验；真实 Cursor 自动通知/原生 UI 与供应商尚未验收。[验证记录](history/issues/2026-11-27-issue327-goal-mode.md)。

**2026-11-27 Issue #251：**角色正文漏传修复已由 [PR #64](https://github.com/haohaomin/cursor-byok/pull/64) 合入 main，已随 v1.2.12 发布并完成全部资产、签名和更新清单核验。审查补齐清空正文、删除定义和取消选择时的明确停用状态；五项定向测试、650 项工作区回归、Clippy 及跨平台 CI 通过。真实 Cursor/模型未验收，提示词编辑面板仍待评估。[验证记录](history/issues/2026-11-27-issue251-custom-subagent-role.md)。

**2026-11-13 进展：**#150/#417 的逐模型 Token 定价已通过 [PR #39](https://github.com/haohaomin/cursor-byok/pull/39) 合入 `main`（合并提交 `e53e97e`）；原 #35 是合入已先落地的 #34 分支，未直接进入主线，已由 #39 在当前主线基线上重新集成。设置页按 `model_hash` 保存输入、输出、缓存读取和缓存写入单价；首页总计与按模型明细按覆盖价计算，未配置覆盖时使用全局价格。当前主线联合回归为 293 个服务端单测通过、0 失败、14 忽略，桌面检查、Clippy 和生产构建通过。插件模型暂使用全局价格，真实供应商和发布版本仍待验收，见 [定价验证记录](history/issues/2026-11-13-issue150-model-pricing.md)。

**当前结论：**#123 的 Debug 配置恢复/压缩/去重和清空修复已由 #114 合入并随 v1.2.51 发布核验，Windows 原生日志服务十项通过，真实 Debug UI 和远程工作区仍待验收。CodeBuddy CN 已由 #111/#112 合入并随 v1.2.49 发布核验，真实账号仍待验收。逐模型系统提示词已由 #110 合入并随 v1.2.48 发布核验；#251 的模式提示词编辑与完整覆盖已由 #113 合入并随 v1.2.50 发布核验，真实验收仍待完成。本轮 #108 压缩提示词续修与 #109 CI 镜像对齐已合入并随 v1.2.47 发布核验；#107 自动压缩固定预留设置已随 v1.2.46 交付。#100 账号选择已随 v1.2.41 交付，#497 保持部分完成。#512 原补丁有已复现的审批边界缺口，不原样采用；独立实现由 #103 合入并随 v1.2.42 发布，真实自动审批仍待验收。#104 本机管理 API 已随 v1.2.43 交付；#105 已按当前 API 2 独立实现 Copilot 插件并随 v1.2.44 发布；#496 模型组已由 #106 合入并随 v1.2.45 发布核验。真实 Cursor/供应商验收仍按各项记录保留，#155 保持“完成一半”且不测 20 分钟任务。

**2026-11-13 进展：**上游 PR #433 已按当前 Rust/Tauri 架构选择性重实现：非 Tab 的 Cursor host 请求进入本地路由，CONNECT 隧道保持原始 authority；硬编码云端 400/404 短路和 `custom-protocol` feature 未采用。定向代理测试、Clippy、桌面检查和工作区回归通过，真实代理网络与 Cursor UI 待验，见[验证记录](history/pull-requests/2026-11-13-pr433-proxy-routing.md)。**

**2026-11-13 进展：Issue #505 的多个 reasoning signature 修复已通过 fork PR #12 合入 `main`（合并提交 `21f0b3c`），已随 v1.2.1 发布；`cursor-server --all-targets` 通过（465 通过、14 忽略）。真实 Cursor 与原网关仍未验收，不能据此宣称所有供应商都已覆盖。**

**2026-11-13 进展：Issue #463/#184 已增加 Google Gemini OpenAI 兼容预设，使用完整 `v1beta/openai/chat/completions` 地址和现有 Bearer 鉴权；前端类型检查、构建与浏览器配置验证通过，已通过 [PR #36](https://github.com/haohaomin/cursor-byok/pull/36) 合入 `main`。原生 `generateContent` 协议和真实 Gemini Key 尚未验收，见 [验证记录](history/issues/2026-11-13-issue463-gemini-openai-compat.md)。**

**2026-11-24 Issue #102：**工具 ID 混用在当前历史回放链路未复现。补充 Chat → Responses 和 Responses 自身回放两项自动化，相关回归共 36 项通过；未改生产代码，原作者旧历史与真实客户端仍待验，见 [复测记录](history/issues/2026-11-24-issue102-check.md)。

**2026-11-23 Windows 验证：**有效 CA 的普通用户安装/检测/移除闭环已通过，补齐了[初测](history/issues/2026-11-21-windows-ca-check.md)使用过期证书的边界。完整生产模块五种状态对照通过；桌面手动安装后为 Ready，Windows 默认 TLS 客户端的 HTTPS 成功、错误主机名被拒绝，移除后恢复 Untrusted 并拒绝连接。v1.2.1 安装包的 CA 初始化和 Cursor 接管 UI 也已通过；真实 Agent 验收尚未完成：提交与 provider 存活未可靠确认，账号 401 和空日志不足以定位根因（2026-11-24 更正）。临时私钥、目录、任务及快捷方式已清理，见 [CA 记录](history/issues/2026-11-23-windows-ca-valid-check.md) 和 [Agent 记录](history/issues/2026-11-23-windows-cursor-agent-acceptance.md)。

**2026-11-24 Issue #444：**自动压缩丢弃早期轮次及失败兜底丢失历史已有失败复现；分批摘要、失败保留和中断处理已通过 [PR #51](https://github.com/haohaomin/cursor-byok/pull/51)；合入 main；审查补充后本机 597 项回归、Clippy 和最终跨平台 CI 通过，已随 v1.2.4 发布并完成下载/签名核验。真实 Grok 未验收，见 [记录](history/issues/2026-11-24-issue444-compaction-retention.md)。

**2026-11-24 PR #493：**选择性修复经 fork PR #50 合入，跨平台 CI 与 v1.2.3 发布核验通过。修复 Cursor 代理 HTTP/2 协商和响应取消后上传未释放；其他网关保持 HTTP/1.1。[测试与范围](history/pull-requests/2026-11-24-pr493-http2-relay.md)。

**2026-11-24 PR #485 Todo：**完成回包只保留 patch、压缩后无客户端检查点丢失 Todo 已修复；[PR #52](https://github.com/haohaomin/cursor-byok/pull/52) 已合入 main，548 项服务端回归和最终跨平台 CI 通过。已随 v1.2.5 发布核验，原生 Cursor 卡片 UI 未验收，见 [记录](history/pull-requests/2026-11-24-pr485-todo-state.md)。

**2026-11-24 PR #485 团队配置：**两个无团队配置接口的本地路由已复现并修复，[PR #53](https://github.com/haohaomin/cursor-byok/pull/53) 合入 main。309 项单元测试、Clippy 和最终跨平台 CI 通过，已随 v1.2.6 发布核验；未扩大 Windows Agent 与真实团队账号验收结论，见 [记录](history/pull-requests/2026-11-24-pr485-team-metadata.md)。

**2026-11-26 PR #485 DeepSeek 初审：**跨 Responses/Chat 续写缺少原生明文 reasoning、最终快照 reasoning 丢失，以及 Chat 显式空 reasoning 被过滤的问题已在隔离 HTTP 服务中复现并独立修复。修复只跨协议转发完整明文 `reasoning_text`，保留原生 Chat 状态和显式空值；摘要、加密或不完整内容不会伪造。该修复已由 fork [PR #57](https://github.com/haohaomin/cursor-byok/pull/57) 合入并随 v1.2.7 发布；未做真实 DeepSeek 账号或 Cursor 原生 Agent UI 验收，见 [记录](history/pull-requests/2026-11-24-pr485-deepseek-review.md)。

**2026-11-26 PR #485 DeepSeek 发布：**fork [PR #57](https://github.com/haohaomin/cursor-byok/pull/57) 已合入，Pull Request CI 的 Linux、Windows、macOS、前端和 Sourcery 检查全部通过；v1.2.7 已完成 20 项资产、7 个签名和三个更新清单核验。真实 DeepSeek 账号和 Cursor 原生 Agent UI 仍待验收，见 [记录](history/pull-requests/2026-11-24-pr485-deepseek-review.md) 与 [发布核验](history/releases.md#v127)。

**2026-11-26 本 fork PR #55：**二进制 BidiAppend 被拒绝已复现并修复，经 [PR #59](https://github.com/haohaomin/cursor-byok/pull/59) 合入；原 #55 已标记合并，Issue #54 已关闭。560 项服务端回归、Clippy、跨平台 CI 及 v1.2.8 发布核验通过。真实 Cursor UI/供应商待复测；压缩超时设置由 #56 单独评估，共用 HTTP 入口的大请求上限是独立待办，见 [验证记录](history/pull-requests/2026-11-26-pr55-binary-append.md)。

**2026-11-27 本 fork PR #56：**已在 `codex/pr56-compaction-settings` 采用并补齐自动压缩时限设置，本地工作区 629 项、Clippy、前端构建及演示 UI 保存验证通过。默认 180 秒，支持 30–3600 秒；下一次自动压缩生效。已通过 PR #60 合入 main，原 #56 标记合并；跨平台 CI 与 Codex 云端审查通过，v1.2.9 已发布核验，见 [验证记录](history/pull-requests/2026-11-27-pr56-compaction-timeout.md)。

**2026-11-27 本 fork PR #61：**已通过 PR #62 合入 main，原 #61 标记合并；摘要输出设置、模型/上下文预算及每批有限重试已补齐。635 项回归、最终跨平台 CI 通过，v1.2.10 已发布并完成 20 项资产、7 份签名和三个更新清单核验。见 [验证记录](history/pull-requests/2026-11-27-pr61-compaction-output-cap.md)。

**2026-11-27 HTTP 大请求限制：**经 PR #63 合入并随 v1.2.11 发布；压缩前后各限 64 MiB，健康检查立即返回，Tab/文件上传保持流式传输。最终 645 项回归、Clippy、跨平台 CI、20 项资产/7 份签名/三个更新清单核验通过，真实 Cursor 超限 UI 待验；[验证记录](history/issues/2026-11-27-cursor-request-body-limit.md)。

## 1. 已发布的成果

近期新增 v1.2.36 取消写盘保护、v1.2.35 Google 额度窗口、v1.2.34 Hook 上下文、v1.2.33 Agent Store 挂载上下文、v1.2.32 Shell 审批协议回归、v1.2.31 OAuth 轮询边界和 v1.2.30 插件连接复用；各版资产、签名与更新清单核验见 [发布记录](history/releases.md)。真实账号和客户端边界仍按各项记录保留。

v1.2.15 修复子代理运行状态保存、旧检查点覆盖与结束补发（[发布核验](history/releases.md#v1215)）；v1.2.14 修复新类型子代理通知接收、去重与顺序（[发布核验](history/releases.md#v1214)）；v1.2.13 新增目标模式与续跑协议（[发布核验](history/releases.md#v1213)）；v1.2.12 新增自定义子代理角色传递与明确停用（[发布核验](history/releases.md#v1212)）；v1.2.11 新增 HTTP 请求体与解压大小限制（[发布核验](history/releases.md#v1211)）；v1.2.10 新增摘要输出上限及每批有限重试（[发布核验](history/releases.md#v1210)）；v1.2.9 新增自动压缩时限设置及本地管理接口边界（[发布核验](history/releases.md#v129)）；v1.2.8 新增二进制 BidiAppend 修复（[发布核验](history/releases.md#v128)）；v1.2.7 新增 DeepSeek 跨协议 reasoning 回放修复（[发布核验](history/releases.md#v127)）；v1.2.6 新增本地身份团队配置路由（[发布核验](history/releases.md#v126)）；v1.2.5 新增 Todo 完整列表与压缩恢复（[发布核验](history/releases.md#v125)）；v1.2.4 新增自动压缩修复（[发布核验](history/releases.md#v124)）；v1.2.3 新增 HTTP/2 代理修复（[发布核验](history/releases.md#v123)）；v1.2.1 已涵盖 v1.1.0 之后的模型备份、批量添加、逐模型定价、Windows 用户级 CA、上下文和终端修复，见 [发布与资产核验](history/releases.md#v121)。发布没有扩大真实账号、客户端审批等未完成场景的验收范围。

| 工作 | 已完成部分 | 保留的边界 |
| --- | --- | --- |
| Responses 文字缺失、子代理启动及结果交付 | #410、#477、#340 的具体缺口已修复，分别有自动化或真实 Cursor 验证，进入已有版本 | 不代表所有供应商、Windows 原环境和后台 Shell 边界都覆盖 |
| 子代理模型选择与中断历史 | #449 模型名单/选择已获用户验收；#172 中断后的文字与已完成工具保留修复已由 `2e2193a` 合入 v1.0.13，并保留在当前 main | #172 相关真实 Cursor UI、网络断流和客户端崩溃边界继续以原记录为准 |
| #155 后台命令结束后不续答 | 普通后台与去重已有交付；2026-12-05 真实 UI + 本地脚本 Provider 的审批等待/批准/拒绝、输出通知、摘要先结束场景通过 | 仍部分完成：任务在摘要生成期间退出时，客户端暂存通知未自动释放；真实供应商/官方转入等另验，不做 20 分钟测试。[证据](history/issues/2026-12-05-issue155-real-approval.md) |

## 2. 已合入 main 的近期工作

2026-11-21 通过 GitHub API 与 Git 核对：远端 `main` 为 `68c4dfbc99bcba8f5e56d6e0535b4f2c92a584de`。本 fork 没有开放 PR。源码合入状态不能替代安装包发布状态。

| 工作 | main 中的结果 | 证据 |
| --- | --- | --- |
| #511 SQLite 清理后文件不缩小 | 临时库复现后修复空间回收、并发及失败恢复；PR #1 已合入 | [修复与测试](history/issues/2026-10-27-issue511-storage-fix.md)；原作者大库的增长来源尚未定位 |
| #504 重复用户消息中断工具 | 同一消息 ID 在排队前去重，新 ID 的相同文字仍作为新输入；PR #2 已合入 | [修复与边界](history/issues/2026-10-27-issue504-input-redelivery-fix.md)；不声称原报告全部症状都解决 |
| #337 排队消息、子代理思考参数 | 补充协议与实际 HTTP 请求回归；PR #3 已合入 | [调查记录](history/issues/2026-10-27-issue337-check.md)；仅测试与文档，受控场景未复现，无新生产修复 |
| #373 压缩失败后继续对话 | PR #5 最初补充失败恢复测试；后续 PR #71/#72/#73 已修复检查点发布、用量和输出预算并发布 | [当前对照](history/pull-requests/2026-12-02-pr378-current-audit.md)；真实 Cursor/供应商仍待验收 |
| 上游 PR #515 子代理消息身份方案 | 保留候选实验和三项失败证据，未采用原补丁；本 fork PR #7 已合入记录 | [评审记录](history/pull-requests/2026-10-28-pr515-check.md)；不是合入上游 #515 的代码 |

其他此前已进入源码的修复（系统代理缓存、SQLite 事务恢复、缓存键、MCP schema 等）继续见 [维护状态](maintenance-status.md)，本轮不改写它们的验收结论。

## 3. 2026-11-04 合入的实现

按维护者要求完成源码合并。#8 先合入；#4 同步新 main、解决文档迁移冲突后合入；#6 同步 #4 并改为以 main 为目标，随后合入。生产源码没有产生需要手工选择的合并冲突。以下实现已随 v1.1.0 发布。

| PR | 合并提交 | 已合入内容 | 仍待验证 |
| --- | --- | --- | --- |
| [PR #8](https://github.com/haohaomin/cursor-byok/pull/8) | `07f9951` | 远程采集、忽略规则、分页、Python 导入隔离 | 独立终端审批卡片补丁已通过 #13 合入并随 v1.2.1 发布；真实批准/拒绝和 Windows Cursor UI |
| [PR #4](https://github.com/haohaomin/cursor-byok/pull/4) | `e24eddf` | Grok 自动/手动续期、凭据轮换、插件 API 2、详细日志认证重试 | 真实 Grok 账号；API 1 外部插件需适配 API 2 |
| [PR #6](https://github.com/haohaomin/cursor-byok/pull/6) | `91db826` | GPT/Google 续期、有限重试、冷却、旧凭据保护、Google 手动配额刷新 | 真实 GPT/Google 账号 |

本轮合并记录与 CI 见 [集成记录](history/2026-11-04-branch-integration.md)。OAuth 详细记录已进入当前文档目录：[Grok](history/issues/2026-10-27-issue445-check.md)、[GPT/Google](history/issues/2026-10-28-issue481-check.md)。这些源码已进入 v1.1.0 安装包；合入、构建及自动化通过不等于真实账号或客户端验收。

## 4. 审批修复已合入，真实 UI 待验收

[PR #13](https://github.com/haohaomin/cursor-byok/pull/13) 已于 2026-11-19 合入，提交 `d3fdc07`，已随 v1.2.1 发布。下述 2026-10/11 调查与测试保留原日期，未提交状态已被这次合并取代；真实批准/拒绝仍未验收。

真实 Cursor **3.27.22** 的 SSH 测试已发出一次 SembleSearch。BYOK 收到的唯一 Exec 事件是 `rejected: Review cancelled or failed`，没有 Start/Exit。用户没有点击拒绝，因此这次不能算“拒绝验收通过”。请求与两次模型调用均正常结束，见 [脱敏证据](history/issues/2026-10-30-issue469-approval-evidence.json)。

代码检查发现：Semble 显示为 MCP 卡片，内部采集 Shell 却复用其调用 ID；安装客户端的终端审查路径只为终端卡片创建 review model。新增回归在基线确实失败，候选修复后通过。静态分析支持这一原因，但修复后真实 Cursor 是否完整展示审批仍须实测。

```text
server/src/cursor/
├── tools/semble/collection.rs       # 新增：每次采集的独立终端卡片与执行请求
├── tools/semble.rs                  # 采集阶段推进，只生成一次父搜索结果
├── tools/runtime.rs                 # 执行所有权；取消时终止采集并关闭卡片
├── tools/codec/response.rs          # 多条客户端呈现事件与断流处理
├── tools/tool_call_dispatch/search.rs # 启动时先发终端卡片，再发 Exec
├── tools/mod.rs                     # 传递取消产生的呈现事件
├── conversation/runtime.rs          # 向 Cursor 发送执行和卡片事件
├── conversation/output.rs           # 输出与中断路径的收尾
└── tools/semble/tests.rs            # 审批身份、拒绝、取消、重复事件回归
server/tests/tool_round.rs            # 断流错误结果的回归适配
```

这部分包含 **8 个生产代码文件、2 个测试文件**，已通过 #13 进入 main 和 v1.2.1；不再是本地未提交候选。终端卡片先于 Shell 请求，ID 与 MCP 卡片不同；采集分页、完成、拒绝、取消和断流都有收尾；原始源码采集正文不额外进入模型工具结果。没有设置跳过审批，没有修改 Cursor 安装文件。

## 5. 已有测试结果

以下结果核对于 2026-11-01，取自当时保留的实际执行日志。2026-11-02 仅整理文档，没有重新运行程序测试。

| 检查 | 实际结果 | 能证明的范围 |
| --- | --- | --- |
| 新增审批身份回归，修复前 | 1 项失败，原因是 Shell 与 MCP 调用 ID 相同 | 已有代码缺口，不是凭推测加改动 |
| `cargo test --workspace` | **522 通过、0 失败、1 忽略** | 当前候选的工作区自动化 |
| 单独执行忽略的真实嵌入模型测试 | **1 通过**；普通及相关搜索两阶段采集、过滤均通过 | 真正运行主机命令和缓存嵌入模型，未经过 Cursor 审批 UI |
| `cargo clippy --workspace --all-targets -- -D warnings` | 通过 | Rust 静态检查 |
| `cargo fmt --all -- --check`、`git diff --check` | 2026-11-01 重新执行，通过 | 当时工作区的格式、差异有效性 |
| 修复后 Cursor 点击批准 / 拒绝 | **未完成** | 后续界面工具报 ScreenCaptureKit `-3812`；不能用自动化代替 |

本节的 522 项结果属于当时 remote-semble 的本地审批候选，不能移作 OAuth 分支的测试证据。2026-11-04 合并版本的独立 CI 计数与日志见 [集成记录](history/2026-11-04-branch-integration.md)，这些历史 CI 不覆盖当时尚未合入的审批补丁。

## 6. 环境收尾与剩余事项

以下环境状态核对于 2026-11-01；2026-11-02 文档整理未再次操作 Cursor 或远端测试环境。

- 本机 Cursor 设置已按原始字节恢复，当时重新核对 SHA-256 与原备份记录一致。
- 远端临时 `cursorAgentHost.remoteInferenceRoute=always` 已撤销，Machine 设置恢复为原本不存在；当时 SSH 只读核对通过。
- 隔离服务已经停止，50745/50746 两个端口关闭；正式后端健康检查为 204。
- 已清理测试期间含凭据的临时数据库副本、设置备份、服务日志和重复 example；脱敏证据、测试日志及合成远端工作区保留用于复核。
- 测试时临时移除的 Command Allowlist `python3` 项：**尚无恢复确认**。它不保存在上述 settings.json 中，不能用设置文件摘要宣称已恢复。
- 审批补丁已通过 #13 合入 main，并包含在 v1.2.1 安装包中。

后续顺序：确认允许列表恢复情况 → 在可操作的 Cursor 中验收已合入的审批修复（批准后只执行一次、拒绝不执行、等待不超时）。v1.2.1 发布及资产核验已完成。OAuth 实现已合入，真实账号验收等待可用测试账号；#155 的未覆盖边界独立保留，不以 #469 的搜索测试代替。
