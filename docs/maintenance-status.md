# 维护状态与上游问题处理

12 月 30 日的[合并记录](pull-requests.md#2026-12-30-本仓库合并)包含 160 个本仓库 PR 和 85 个本地提交。升级前请查看[行为变化](issues.md#升级前须知)和[上游问题复测](issues.md#本轮修复与验证)。安装包见 [GitHub Releases](https://github.com/haohaomin/cursor-byok/releases)。下文保留各次核验时的版本和结果。

## 2026-12-18 发布与主线

截至 12 月 18 日，已发布版本为 [v1.2.65](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.65)。[PR #130](https://github.com/haohaomin/cursor-byok/pull/130) 于 12 月 10 日合入。之后的两批修复已进入 [b493e620](https://github.com/haohaomin/cursor-byok/commit/b493e620)，当日尚未发包。

| 范围 | 状态 |
| --- | --- |
| v1.2.65 安装包 | 包含 [PR #128](https://github.com/haohaomin/cursor-byok/pull/128) 的运行中上下文修复，发布核验记录见下文 |
| 主线新增代码 | 包含跨连接输入、角色权限、编辑恢复、摘要通知、工具参数、桌面设置等修复。[查看差异](https://github.com/haohaomin/cursor-byok/compare/v1.2.65...b493e620) |
| 仍需跟进 | 真实 Cursor 消息交接、原生回滚、供应商长会话等按 [Issue 清单](issues.md#优先复测)验收。未改发布配置或推送版本标签 |

## 历史版本与验证

v1.2.65：运行中普通消息和 InjectContextAction 的完整上下文、原子交付及 Run 结束/替换已补修，包含迟到注入拒绝、重放确认和替代 Run 交付；19 项新增回归、本地 1081 项工作区与最终跨平台 CI/Docker 通过。PR #128 已合入并随 v1.2.65 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor UI、外部模型及跨传输交接仍待验，#244 保持部分完成。[实现与交付](history/issues/2026-12-05-issue244-live-context.md)。

v1.2.64：会话 Hook 和手动摘要新上下文遗漏已修复；八项新增回归、1062 项本地工作区、最终跨平台 CI 和 Docker 检查通过，PR #127 已合入并随 v1.2.64 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor + 本地脚本 Provider 的会话/读取/编辑/失败 Hook 对照通过；手动摘要续修仅自动化验收。运行中完整上下文注入已在后续 PR #128 补修交付；客户端省略 Hook 的快照语义及跨传输边界继续保留。[实现与交付](history/issues/2026-12-05-issue244-session-hooks.md)。

2026-12-05 补齐 [#139 Plan 实机验收](history/issues/2026-12-05-issue139-real-plan.md)：真实 Cursor + 本地脚本 Provider 下，创建、同一计划文件修改、Plan 拒绝源码及显式 Agent 写入四项通过。真实模型、Build/ExecutePlan、文件权限审批与远程边界仍待验；原修复已随 v1.2.19 发布，本轮没有新代码或版本。

v1.2.63 修复用户消息及手动摘要入口的 Hook 上下文丢失，摘要失败可恢复且重试不重复；PR #126、最终跨平台 CI、四平台发布及 20 项资产、7 份签名、三个更新清单核验通过。真实 Cursor Hook/共享存储仍待验收。[实现与交付](history/issues/2026-12-05-issue244-user-hooks.md)。

v1.2.62 新增独立 MCP 网关与桌面管理页，支持多后端目录、精确调用、连接测试、凭据和配置导出；补齐配置并发、密钥轮换及取消清理边界。PR #125、最终跨平台 CI、四平台发布及 20 项资产、7 份签名、三个更新清单核验通过；真实 Cursor、用户实际后端与端口转发仍待验收。[使用说明](mcp-gateway.md) · [实现与交付](history/pull-requests/2026-12-05-pr193-mcp-gateway.md)。

v1.2.58 补齐 Cursor 原生已读版本写入保护：模型读取后若文件被他人修改，整份 Write 交由客户端拒绝覆盖；内部读取不会冒充模型已读到新内容。PR #121、最终跨平台 CI、四平台发布及全部资产核验通过；12-05 真实 Cursor + 脚本 Provider 的正常写入、冲突拒绝和重读恢复三项通过。真实模型、权限审批和 Agent Store 同步仍待验收。[实机验收](history/issues/2026-12-05-issue244-real-write-guard.md) · [实现与边界](history/issues/2026-12-04-issue244-unread-write.md) · [发布记录](history/releases.md#v1258)。

v1.2.57 已交付独立渠道、空渠道、发布范围、排序/移动、批量推理、目录测速和版本 2 备份。PR #120、最终跨平台 CI、发布资产与签名核验完成；真实 Cursor/供应商仍待验收。[使用说明](model-channels.md) · [实现记录](history/pull-requests/2026-12-04-pr194-channel-management.md)。

v1.2.65 的发布与资产核验已于 2026-12-06 记录。维护者为 haohaomin。

原仓库 [leookun/cursor-byok](https://github.com/leookun/cursor-byok) 已归档。这个 fork 继续收集原仓库的问题和候选补丁，复现后修复，并保留原作者与贡献者署名。它不是 Cursor 官方项目，也不是原作者指定的继任仓库。

- 安装：[最新稳定版本](https://github.com/haohaomin/cursor-byok/releases/latest)。
- 反馈：[本仓库 Issues](https://github.com/haohaomin/cursor-byok/issues)。请附原 Issue/PR 编号、操作系统、Cursor/BYOK 版本、模型协议、复现步骤和脱敏错误。
- 贡献：[本仓库 Pull Requests](https://github.com/haohaomin/cursor-byok/pulls)。

v1.2.56 修复模型发现的循环分页、超大响应和重定向问题，保留本机/局域网、自定义头及路径前缀。PR #119 已合入，982 项工作区、最终跨平台 CI、四平台发布与全部资产核验通过。完整渠道管理已随 v1.2.57 交付，真实供应商和 Cursor UI 未验收。[使用说明](model-discovery.md) · [发布记录](history/releases.md#v1256)。

v1.2.55 修复插件认证、额度等普通辅助请求抢占模型日志的问题，保留后续模型流记录和请求头省略规则。PR #118 已合入，最终跨平台 CI、四平台发布及 20 项资产、7 份签名、三个更新清单核验通过。未接入 Claude 订阅 OAuth 插件；真实账号、原生 UI 和安装包交互未验收。[实现记录](history/pull-requests/2026-12-04-pr492-auxiliary-recording.md) · [发布记录](history/releases.md#v1255)。

v1.2.54 新增默认关闭的 Cursor 官方生图：在同一 BYOK Agent 对话中，批准后读取参考图、使用官方模型生成并由客户端保存，再返回预览与文件路径。PR #117 已合入，968 项工作区、最终跨平台 CI、四平台发布及全部资产/签名/清单核验通过；真实账号、客户端文件审批和图片卡片尚未验收，多图批量下载及轮播未实现。[使用说明](official-images.md) · [发布记录](history/releases.md#v1254)。

v1.2.53 修复生图执行器不可用时整轮对话被中断的问题，返回明确的图片工具错误并保留其他工具与模型续答。PR #116 已合入，最终跨平台 CI、四平台发布及 20 项资产、7 份签名和三个更新清单核验通过。v1.2.53 没有新增官方生图能力；官方执行器由 PR #117 随 v1.2.54 另行发布，真实云端和客户端图片保存尚未验收。[实现记录](history/issues/2026-12-04-issue480-image-executor.md) · [发布记录](history/releases.md#v1253)。

v1.2.52 修复多项目工作区仅首个目录进入模型上下文的问题，保留完整根目录与独立客户端工作目录，目录变化通过追加上下文表达。PR #115 已合入，948 项工作区回归、最终跨平台 CI 及 20 项资产、7 份签名和三个更新清单核验通过；原生 Set up workspace UI、真实模型选择和远程文件访问仍待验收。[实现记录](history/issues/2026-12-04-issue104-workspace.md) · [发布记录](history/releases.md#v1252)。

v1.2.51 修复 Debug 日志配置在对话恢复和自动压缩中丢失、相同上下文重复追加及显式清空不明确的问题。PR #114 已合入，943 项最终工作区回归、跨平台 CI 和 20 项资产、7 份签名、三个更新清单核验通过；Windows 原生日志服务十项隔离测试通过，真实 Debug UI 与远程工作区仍待验收。[实现记录](history/issues/2026-12-04-issue123-debug.md) · [发布记录](history/releases.md#v1251)。

v1.2.50 新增 Cursor 模式提示词编辑面板，支持公共前缀、七种模式完整覆盖、默认关闭与逐文档恢复；每份文档最多 64 KiB UTF-8，同一 Run 保持配置快照。PR #113 已合入，最终 CI、四平台发布、20 项资产、7 份签名和三个更新清单核验通过；真实 Cursor/供应商与原生桌面仍待验收。[使用说明](cursor-prompts.md) · [发布记录](history/releases.md#v1250)。

v1.2.49 接入 CodeBuddy CN，包含浏览器授权、凭据导入、动态目录、额度、流式聊天和每日签到；先保存轮换凭据再执行请求，保留系统指令与输出预算，提供按账号失败重试和全账号批量操作。PR #111/#112 已合入，最终 CI、四平台发布及 20 项资产、7 份签名和三个更新清单核验通过；真实 CodeBuddy 账号和原生 Cursor/Tauri 仍待验收。[使用说明](plugins.md) · [发布记录](history/releases.md#v1249)。

v1.2.48 新增逐模型附加系统提示词，支持开关、前后位置、32 KiB UTF-8 校验、持久化与备份；同一 Run 固定配置，摘要预算和检查点使用生效指令，自动审批保持独立。PR #110 已合入，最终 CI、四平台发布及全部资产/签名/清单核验通过；真实 Cursor/供应商与原生桌面仍待验收。[使用说明](model-system-prompts.md) · [发布记录](history/releases.md#v1248)。

v1.2.47 统一手动/自动压缩的自定义提示词来源与模型名替换，并在自动压缩读取错误时保存已接收的排队消息；CI 的 macOS 检查与 ARM 发布使用同一镜像。#108/#109 已合入，主线跨平台 CI、四平台发布及 20 项资产、7 份签名和三个更新清单核验通过；真实 Cursor/供应商与安装包交互仍待验收。[使用说明](compaction-prompts.md) · [发布记录](history/releases.md#v1247)。

v1.2.46 新增可选固定自动压缩预留空间；留空沿用上下文 10% 默认值，另保留模型输出额度。下一轮任务生效，设置或压缩结果超限时保留历史并明确报错。PR #107 已合入，最终 PR/主线 CI、20 项资产、7 份签名及三个更新清单通过；真实 Cursor/供应商和原生桌面交互仍待验收。[实现与边界](history/pull-requests/2026-12-03-pr353-compaction-reserve.md) · [发布记录](history/releases.md#v1246)。

v1.2.45 新增可命名、排序的 API/插件模型组，支持输出前故障切换、同一 Run 输出后的模型绑定、可取消测试和实际目标统计；并发冷却与键盘操作回归已补齐。PR #106 已合入，最终跨平台 CI、20 项资产、7 份签名和三个更新清单核验通过；真实 Cursor/供应商账号和原生桌面仍待验收。[使用说明](model-groups.md) · [发布记录](history/releases.md#v1245)。

v1.2.44 新增 GitHub Copilot 内置插件，支持设备码授权、账号模型发现、Responses/Chat 调用、token 续期和额度冷却，并补充上下文溢出识别。PR #105 已合入，分支/主线 CI、20 项资产、7 份签名和三个更新清单核验通过。真实 GitHub/Copilot 账号、付费模型、Cursor UI 和安装包交互仍未验收；非官方接入的使用边界见 [实现记录](history/pull-requests/2026-12-03-pr510-copilot.md)与[发布记录](history/releases.md#v1244)。

v1.2.43 新增默认关闭的本机管理 API，可选 Bearer/X-Api-Key 验证，支持密钥生成、复制、轮换和清除，保存后不回显正文；同时修复设置卡片行高变化触发的 ResizeObserver 循环告警。主线跨平台 CI、20 项资产、7 份签名和三个更新清单均已核验；原生窗口、剪贴板与真实 Agent 尚未验收。[使用说明](app-api.md) · [发布记录](history/releases.md#v1243)。

v1.2.42 新增明确开启 Auto-review 时的独立工具审查，严格检查完整输入、正常响应结束、取消和人工审批重试；原上游 PR #512 不原样采用。实现支持配置的 OpenAI Chat、OpenAI Responses 和 Anthropic 模型，插件模型保持原生审批；审查会增加模型请求和费用。849 项本地回归及最终跨平台 CI 通过，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor、Hook、人工审批和真实模型判断仍待验收，[实现与边界](history/issues/2026-12-03-issue389-auto-review.md)。近期 v1.2.36–41 的取消写盘保护、账号刷新、重置卡日期和持久化账号选择见[发布记录](history/releases.md#v1241)。

源码与安装包分别标记。近期 v1.2.18–v1.2.35 补齐压缩检查点发布、Plan 编辑、恢复时的用量依据、输出预算、插件账号启停、Google 限流重试、自定义插件安装、无账号插件模型管理、首次 Agent 上传乱序处理、结构标签空白变体处理、账号模型目录同步、插件连接复用和 Codex OAuth 轮询边界；具体内容与资产核验见 [发布记录](history/releases.md#v1235)；未复现、部分通过或缺少原环境的条目不会标记为彻底解决。

v1.2.32 补充 Shell 审批与终态回归，生产运行逻辑与 v1.2.31 相同；主线 CI 和全部资产核验通过。2026-12-05 已在当前主线后端补齐真实短时审批等待/批准/拒绝，使用本地脚本 Provider；[验收范围](history/issues/2026-12-05-issue155-real-approval.md)。

v1.2.33 修复 Cursor 已报告的 Agent Store 挂载上下文丢失：路径、类别、别名和只读标记进入可持久化 request-context，挂载变化、卸载、重启与自动压缩保持正确；实际挂载权限、冲突通知和云端跨代理仍未实现。[发布记录](history/releases.md#v1233)。

v1.2.34 修复 Hook 附加上下文在工具结果和 Shell 流尾部丢失的问题；PR #88 已合入。v1.2.35 继续修复 Google 5 小时/每周额度窗口、部分端点合并、禁用窗口、取消登录/导入和推理冷却保护；PR #89 已合入，主线 CI 与四平台发布成功，20 项资产、7 份签名和 3 个更新清单已核验。真实 Google 账号、Cursor UI、Hook、Agent Store 冲突产生、权限执行和跨代理编排仍未验收。[发布记录](history/releases.md#v1235)。

PR #13、#43–#49 已于 2026-11-19 合入 main，并随 v1.2.1 发布。其中包括 Windows 用户级 CA、模型备份、批量添加模型、上下文上限与终端文件提示。Windows 普通用户下，有效 CA 的安装、生产 Ready 状态、系统信任 HTTPS、错误主机名拒绝及移除后拒绝连接均已实测通过；临时信任和私钥等已清理。BYOK 安装包的 CA 初始化和 Cursor 接管 UI 已通过；真实 Agent 验收尚未完成：提交与 provider 存活未可靠确认，账号 401 和空日志不足以定位根因（2026-11-24 更正），见 [CA 记录](history/issues/2026-11-23-windows-ca-valid-check.md) 与 [Agent 记录](history/issues/2026-11-23-windows-cursor-agent-acceptance.md)。

## 文档入口

[工作状态](work-status.md)记录已做/未做、分支和未提交修改；[Issue 清单](issues.md)与 [PR 清单](pull-requests.md)逐项维护；日期化测试和发布证据统一放在 [历史资料](history/README.md)。

## 已有修复与验证边界

| 上游问题 / PR | fork 中的处理 | 可用范围与证据 |
| --- | --- | --- |
| [PR #360](https://github.com/leookun/cursor-byok/pull/360)：Codex 设备授权错误/取消边界 | 明确拒绝不再继续等待，HTTP 错误响应不接受 token，取消后不继续交换或重试 | PR #85 已合入并随 v1.2.31 发布核验；26 项 Codex 契约、779 项主线工作区、三平台各 72 项宿主测试通过。真实 OAuth/UI 待验。[记录](history/pull-requests/2026-11-30-pr360-oauth-boundaries.md) |
| [PR #360](https://github.com/leookun/cursor-byok/pull/360)：插件连接复用 | 共用客户端缓存与代理变化检测，保留请求凭据隔离与正在接收的响应 | 本 fork PR #84 已合入并随 v1.2.30 发布核验；779 项主线工作区、三平台各 72 项插件专项及 Codex 审查通过。真实 OAuth/UI 和性能基准未验收。[记录](history/pull-requests/2026-11-30-pr360-plugin-pooling.md) |
| [PR #437](https://github.com/leookun/cursor-byok/pull/437)：Google 模型目录混入静态模型 | 按当前账号发现接口同步真实目录，失败/空目录保留现有目录和启停状态 | 本 fork PR #83 已合入并随 **v1.2.29 发布核验**；38 项 Google 测试、三平台各 70 项宿主插件测试及主线 CI 通过。真实 Google OAuth、模型生成和 Gemini 3.8 可用性仍待验收。[记录](history/pull-requests/2026-11-30-pr437-account-regressions.md) · [发布证据](history/releases/2026-11-30-v1.2.29-evidence.json) |
| [PR #229](https://github.com/leookun/cursor-byok/pull/229)：正文空白闭合标签跳过现有转换 | 修复 Rust 前置判断，保持普通内容和历史前缀 | PR #82 已合入并随 **v1.2.28 发布核验**；779 项本地工作区回归及最终 CI 通过，真实 Cursor/供应商未验收，不代表完整提示词注入防护。[记录](history/pull-requests/2026-11-30-pr229-whitespace-tags.md) |
| [PR #447](https://github.com/leookun/cursor-byok/pull/447)：首次上传与后续心跳乱序 | 经本 fork PR #81 合入，后续消息最多等待 30 秒后按首次请求路由继续 | v1.2.27 已发布核验；五项专项、776 项工作区、跨平台 CI/复审通过，真实客户端与 CLI 未验收。[记录](history/pull-requests/2026-11-30-pr447-bidi-startup.md) |
| [PR #479](https://github.com/leookun/cursor-byok/pull/479)：无账号插件无法重试模型同步 | 免费服务不采用；通用界面修复经本 fork PR #80 合入，空目录保留模型管理与同步入口 | v1.2.26 已发布并核验全部资产；前端/桌面构建、中英文合成交互和跨平台 CI/复审通过，真实插件未验收。[记录](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md) |
| [PR #495](https://github.com/leookun/cursor-byok/pull/495)：自定义插件目录安装 | 经本 fork PR #79 合入；独立暂存、同 ID 替换确认、账号保留、活跃流保护与原生选择器票据 | v1.2.25 已发布并核验全部资产；68 项插件专项、771 项工作区回归和最终 CI/审查通过；原生目录选择与真实账号未验收。[记录](history/pull-requests/2026-11-29-pr495-custom-plugin-install.md) |
| [PR #466](https://github.com/leookun/cursor-byok/pull/466)：Google 额度窗口 | PR #89 分别展示 5 小时/每周额度，保留禁用属性，刷新/令牌轮换不提前解除冷却 | v1.2.35 已发布核验；53 项 Google、三平台各 75 项插件与完整主线 CI 通过，真实账号/UI 未验收。[记录](history/pull-requests/2026-12-02-pr466-quota-buckets.md) |
| [PR #466](https://github.com/leookun/cursor-byok/pull/466)：Google 限流时长和端点重试 | 经本 fork PR #76 合入，解析 RetryInfo/复合时长并阻止限流时立即重试其他端点，补齐内置打包模块 | v1.2.23 已发布核验；26 项 Google 测试、53 项本地宿主测试和最终跨平台 CI 通过；真实账号和配额桶未验收。[记录](history/pull-requests/2026-11-29-pr466-google-retry.md) |
| [PR #466](https://github.com/leookun/cursor-byok/pull/466)：账号启停和无可用账号保护 | 经本 fork PR #75 合入，保留健康状态及并发轮换凭据 | v1.2.22 已发布核验；768 项工作区、52 项插件测试、合成账号浏览器流程通过；真实账号待验，Google 配额桶与限流续修不在此版本。[记录](history/pull-requests/2026-11-29-pr466-account-availability.md) |
| [Issue #327](https://github.com/leookun/cursor-byok/issues/327)：缺少目标模式工具 | 经本 fork PR #65 合入目标创建/完成、检查点保存及续跑动作；处理暂停/恢复/清除、压缩与通知并发 | v1.2.13 已发布；13 项目标测试、子代理续跑回归、664 项工作区回归、跨平台 CI 和资产核验通过；真实 Cursor/供应商待验；[记录](history/issues/2026-11-27-issue327-goal-mode.md) |
| [本 fork PR #63](https://github.com/haohaomin/cursor-byok/pull/63)：大请求与解压无上限 | 已合入；消费正文的接口在解压前后各限 64 MiB，健康检查及流式传输独立处理 | v1.2.11 已发布；645 项回归、跨平台 CI、签名和清单核验通过；真实 Cursor 超限 UI 待验收；[记录](history/issues/2026-11-27-cursor-request-body-limit.md) |
| [本 fork PR #61](https://github.com/haohaomin/cursor-byok/pull/61)：摘要输出截断 | 经 #62 合入，可设输出上限并按模型/上下文限制；每批最多三次缩小输入重试 | v1.2.10 已发布；635 项回归、跨平台 CI、演示 UI 与资产核验通过；真实 Cursor/原网关待验收；[记录](history/pull-requests/2026-11-27-pr61-compaction-output-cap.md) |
| [本 fork PR #56](https://github.com/haohaomin/cursor-byok/pull/56)：自动摘要固定时限过短 | 经 #60 整合，可设 30–3600 秒，默认 180；补齐读写/UI/监听边界 | v1.2.9 已发布；629 项工作区回归、跨平台 CI、演示交互和发布核验通过；真实 Cursor/供应商待验收；[记录](history/pull-requests/2026-11-27-pr56-compaction-timeout.md) |
| [本 fork Issue #54](https://github.com/haohaomin/cursor-byok/issues/54)、[PR #55](https://github.com/haohaomin/cursor-byok/pull/55)：二进制 Agent 消息被返回 400 | 经 #59 整合，支持明确的二进制载荷并拒绝双字段歧义 | v1.2.8 已发布；560 项服务端回归、跨平台 CI 和资产核验通过，真实 Cursor UI 待复测；[记录](history/pull-requests/2026-11-26-pr55-binary-append.md) |
| [PR #424](https://github.com/leookun/cursor-byok/pull/424)：Steer 后子代理结果丢失 | 已修复，保留执行并交付完成结果 | v1.0.4 起；[真实 Cursor 验证](history/pull-requests/2026-09-29-pr424-fix-result.md) |
| [PR #423](https://github.com/leookun/cursor-byok/pull/423)：Anthropic 拒绝后执行工具或反复重试 | 已修复，拒绝时不执行工具、不重试 | v1.0.5 起；[真实 Cursor + 模拟 SSE 验证](history/pull-requests/2026-09-30-pr423-fix-result.md)，没有冒充真实供应商拒绝测试 |
| [PR #421](https://github.com/leookun/cursor-byok/pull/421)、[Issue #410](https://github.com/leookun/cursor-byok/issues/410)：Responses 文字缺失 | 按输出项补齐文字，并读取最终快照中的缺失后缀 | v1.0.6 / v1.0.7 起；[验证记录](history/issues/2026-10-02-issue410-fix.md)。原作者网关的所有问题并未得到确认 |
| [Issue #477](https://github.com/leookun/cursor-byok/issues/477)、[PR #484](https://github.com/leookun/cursor-byok/pull/484)：子代理卡在 Planning next moves | 已修复不完整父任务头、子代理缺少消息 ID 的入口拒绝 | v1.0.8 起；[自动化及 Mac UI 验证](history/issues/2026-10-02-issue477-fix.md)，未现场覆盖 Windows 原环境 |
| [Issue #340](https://github.com/leookun/cursor-byok/issues/340)：后台子代理完成后父对话不继续 | 已修复完成通知交付，普通/Fast 模式各一轮真实链路通过 | v1.0.9 起；[验证范围](history/issues/2026-10-03-issue340-fix.md)，不等同于所有后台 Shell 边界都已通过 |
| [Issue #449](https://github.com/leookun/cursor-byok/issues/449)：子代理模型名单与设置 | 使用客户端模型信息和实际选择，保留 Cursor 设置的优先级 | v1.0.12 起；[修复及用户验收记录](history/issues/2026-10-08-issue449-fix.md) |
| [Issue #509](https://github.com/leookun/cursor-byok/issues/509)、[PR #420](https://github.com/leookun/cursor-byok/pull/420)：MCP schema 的 minLength 变成 1.0 | 源码已规范化整数约束，并保留大整数精度、空对象及 required 修复 | 已在 **v1.1.0 发布**；[合入与回归](history/pull-requests/2026-10-19-branch-integration.md)，原 Cursor 工具尚未实测 |
| [PR #514](https://github.com/leookun/cursor-byok/pull/514)：所有会话使用固定缓存键 | 按会话生成稳定键，连通性测试省略缓存键 | 源码修复 [`fe192c8`](https://github.com/haohaomin/cursor-byok/commit/fe192c8)，**v1.1.0 已发布**；[复现与验证记录](history/pull-requests/2026-10-27-pr514-fix.md)。不承诺命中率或延迟改善 |
| [PR #513](https://github.com/leookun/cursor-byok/pull/513)：事务失败后后续会话写入失败 | 修复 SQLite 自动回滚后残留 SQLx 事务深度的连接池污染 | 源码修复，**v1.1.0 已发布**；[7 项故障恢复及 446 项全工作区回归](history/pull-requests/2026-10-27-pr513-recovery.md)，原作者机器未现场复测 |
| [Issue #508](https://github.com/leookun/cursor-byok/issues/508)、[PR #474](https://github.com/leookun/cursor-byok/pull/474)：切换系统代理后请求继续走旧地址 | 检测代理配置变化，重建三种缓存 HTTP 客户端，保留现有响应流 | 源码修复，**v1.1.0 已发布**；[隔离路由和认证回归](history/issues/2026-10-27-issue508-fix.md)，系统设置 UI 切换待实测 |
| Semble 共享索引层：`.cursorignore` 未生效，热缓存绕过新增规则 | 独立 Cursor 过滤；普通与相关查询先重新检查规则，保留未变向量 | 源码修复，**v1.1.0 已发布**；[真实嵌入模型三组对照及 469 项回归](history/issues/2026-10-27-semble-cursorignore-fix.md)。不等同于远程 Semble 已解决 |
| Grok / GPT / Google OAuth 续期（#445 / #481） | 宿主管理凭据轮换、有限重试与手动刷新，插件 API 升到 2 | PR #4 与 #6 已合入 main，**v1.1.0 已发布**；真实账号待验收。API 1 外部插件需适配，见 [合并与验证](history/2026-11-04-branch-integration.md) |

## 尚未解决的重点

- [#244](https://github.com/leookun/cursor-byok/issues/244)：现有 Task 已支持新建/恢复后台参数；旧 [PR #245](https://github.com/leookun/cursor-byok/pull/245) 不采用。新类型通知接收、去重与 record-only 不唤醒已通过 PR #66 合入并随 v1.2.14 发布核验；运行状态保存与覆盖保护通过 PR #67 合入并随 v1.2.15 发布核验（688 项回归）；[状态修复](history/issues/2026-11-27-issue244-subagent-state-fix.md)。现代 Await 已由 PR #68 合入并随 v1.2.16 发布核验（707 项回归），[实现与边界](history/issues/2026-11-28-issue244-await-fix.md)。根项目 SendMessage 经 PR #69 合入并随 v1.2.17 发布核验（718 项回归），[实现与边界](history/issues/2026-11-28-issue244-project-messages-check.md)。主线已补齐 Agent Store 继承和动态访问提示。跨代理协调、真实挂载与项目界面仍待验收。见 [通知修复与边界](history/issues/2026-11-27-issue244-notifications-fix.md)、[旧补丁审查](history/issues/2026-11-27-issue244-orchestration-check.md)。

- [#504](https://github.com/leookun/cursor-byok/issues/504)：已独立复现并修复活动 Run 中重复用户消息导致工具被中断的缺口，按消息 ID 在排队前去重。六项协议对照覆盖真实新消息、历史恢复和 Write 内容；原作者的全部症状仍缺请求样本，不能整体标为解决。[源码修复与验证边界](history/issues/2026-10-27-issue504-input-redelivery-fix.md)，已随 v1.1.0 发布。
- [#155](https://github.com/leookun/cursor-byok/issues/155)：主线已修复服务端收到通知后漏续答的问题。真实 Cursor UI + 本地脚本 Provider 的审批等待/批准/拒绝、输出通知、摘要先结束场景通过；任务在摘要生成期间退出时，客户端暂存通知未自动释放。真实供应商与官方历史转入等另验；20 分钟测试按维护者范围排除。[最新验收](history/issues/2026-12-05-issue155-real-approval.md)
- [#505](https://github.com/leookun/cursor-byok/issues/505)：多个 reasoning signature。源码已改为按顺序保留 checkpoint 中的多个 signature，并合并模型流中的重复 replay state；465 项服务端全目标测试通过。真实 Cursor、原作者网关和签名样本仍待验收，不能标记为彻底解决。[修复与验证边界](history/issues/2026-11-06-issue505-fix.md)
- [#469](https://github.com/leookun/cursor-byok/issues/469)：Remote SSH 基础 Agent 已有 [v1.0.17 可用的配置办法](remote-ssh.md)。WebFetch 分页已在源码修复并通过真实 SSH 验证；远程 Semble 的采集/分页/过滤已通过 fork PR #8 合入 main，已随 v1.1.0 发布。后续审批测试自动取消；独立终端卡片修复已通过 #13 合入 main，并随 v1.2.1 发布，真实批准/拒绝待验证。见 [工作状态](work-status.md)与 [审批证据](history/issues/2026-10-30-issue469-approval-evidence.json)。
- [#511](https://github.com/leookun/cursor-byok/issues/511)：已独立复现并修复“清理统计后文件不缩小”。两种范围、历史/模型保留、读连接占用、调用者断开及失败恢复均有临时库验证；本机 475 项、Linux 473 项、Windows/macOS 各 6 项回归通过，[PR #1](https://github.com/haohaomin/cursor-byok/pull/1)记录源码合入状态，已随 v1.1.0 发布。原作者 19.09 GB 主库的具体组成和增长来源仍待取证，[不能视作全部解决](history/issues/2026-10-27-issue511-storage-fix.md)。

## 清单与公开回复

2026-12-18 核对 [Issue 主清单](issues.md)和 [PR 主清单](pull-requests.md)。上游开放 105 个 Issue 和 42 个 PR。个人仓库另有 2 条开放致谢和 2 个开放 PR。上游开关状态、主线交付和实机验证分别记录。

原仓库归档后不允许新增评论。2026-10-27 对 PR #423 的具体修复回复被 GitHub 以 `403 Repository was archived so is read-only` 拒绝；没有成功发布评论，也不会在其他无关讨论中重复推广。可复核的说明保存在 [回复草稿与投递记录](history/pull-requests/2026-10-27-community-replies.md)。后续反馈请使用本 fork 的 Issues。
