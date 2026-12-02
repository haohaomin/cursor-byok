# 历史资料

这里保存当时的版本、输入、测试、失败与验收边界。它们不表示当前仍待执行，也不表示所有问题已经解决。当前状态以 [工作状态](../work-status.md)、[Issue 清单](../issues.md)和 [PR 清单](../pull-requests.md)为准。

- [2026-11-04 分支合并与验证](2026-11-04-branch-integration.md)
- [历史发布与资产核验](releases.md)
- [2026-12-02 · PR #466：Google 额度窗口与冷却保护](pull-requests/2026-12-02-pr466-quota-buckets.md)
- [2026-12-02 · PR #378：当前主线覆盖范围复核](pull-requests/2026-12-02-pr378-current-audit.md)
- [2026-12-01 · Issue #244：Hook 附加上下文交付](issues/2026-12-01-issue244-hook-context.md)
- [2026-12-02 · v1.2.35 发布与资产核验](releases.md#v1235)
- [2026-12-02 · v1.2.34 发布与资产核验](releases.md#v1234)
- [2026-12-01 · v1.2.33 发布与资产核验](releases.md#v1233)
- [2026-12-01 · Issue #244：Agent Store 挂载上下文](issues/2026-12-01-issue244-agent-stores.md)
- [2026-12-01 · PR #293：Shell 审批等待与完成边界](pull-requests/2026-12-01-pr293-shell-approval.md)
- [2026-11-30 · PR #437：账号边界审查与模型目录修复](pull-requests/2026-11-30-pr437-account-regressions.md)
- [2026-11-30 · PR #360：设备授权轮询边界](pull-requests/2026-11-30-pr360-oauth-boundaries.md)
- [2026-11-30 · PR #360：插件连接复用与代理切换](pull-requests/2026-11-30-pr360-plugin-pooling.md)
- [2026-11-30 · PR #360：新 head 范围与 OAuth 回调审查](pull-requests/2026-11-30-pr360-scope-audit.md)
- [2026-11-30 · PR #229：结构标签空白变体补修](pull-requests/2026-11-30-pr229-whitespace-tags.md)
- [2026-11-30 · PR #447：首次上传与后续 Append 乱序](pull-requests/2026-11-30-pr447-bidi-startup.md)
- [2026-11-30 · PR #483：CodeBuddy 轮换凭据失败路径审查](pull-requests/2026-11-30-pr483-credential-failure.md)
- [2026-09-30 上游同步](upstream-sync/2026-09-30.md)

- [2026-11-26 · PR #485：DeepSeek 跨协议续写复核与选择性修复](pull-requests/2026-11-24-pr485-deepseek-review.md)
- [2026-11-26 · 本 fork PR #55：BidiAppend 二进制载荷](pull-requests/2026-11-26-pr55-binary-append.md)
- [2026-11-24 · PR #485：本地身份团队配置路由](pull-requests/2026-11-24-pr485-team-metadata.md)
- [2026-11-24 · PR #485：Todo 完成回包保留完整列表](pull-requests/2026-11-24-pr485-todo-state.md)

## Issue 调查与验收

- [2026-11-28 · Issue #139：编辑已有计划文件](issues/2026-11-28-issue139-plan-fix.md)

- [2026-11-27 · Issue #244：当前子代理通知接收、去重与语义修复](issues/2026-11-27-issue244-notifications-fix.md)
- [2026-11-27 · Issue #244 / PR #245：旧编排补丁与当前客户端对照](issues/2026-11-27-issue244-orchestration-check.md)

- [2026-11-27 · Issue #327：目标模式与自动续跑协议](issues/2026-11-27-issue327-goal-mode.md)
- [2026-11-27 · Issue #251：自定义子代理角色传递与明确停用](issues/2026-11-27-issue251-custom-subagent-role.md)
- [2026-11-27 · Cursor HTTP 请求体与解压大小限制](issues/2026-11-27-cursor-request-body-limit.md)

- [2026-11-24 · Issue #444：自动压缩保留早期任务与失败保护](issues/2026-11-24-issue444-compaction-retention.md)

- [2026-11-24 · Issue #102：Responses 工具 ID 历史回放复测](issues/2026-11-24-issue102-check.md)
- [2026-11-23 · Windows 有效 CA 安装、Ready 与 HTTPS 验收](issues/2026-11-23-windows-ca-valid-check.md)
- [2026-11-23 · Windows Cursor Agent 验收记录与证据边界](issues/2026-11-23-windows-cursor-agent-acceptance.md)
- [2026-11-21 · Windows 普通用户 CA 检测与安装边界](issues/2026-11-21-windows-ca-check.md)
- [2026-10-28 · GPT / Google OAuth 续期验证](issues/2026-10-28-issue481-check.md)

- [2026-10-27 · Grok OAuth 续期验证](issues/2026-10-27-issue445-check.md)

- [2026-10-02 · Issue #410 检查记录](issues/2026-10-02-issue410-check.md)
- [2026-10-02 · 最终 Responses 快照文字补全修复](issues/2026-10-02-issue410-fix.md)
- [2026-10-02 · Issue #477：子代理请求准入修复](issues/2026-10-02-issue477-fix.md)
- [2026-10-03 · Issue #318：Responses 图片 `detail` 字段复核](issues/2026-10-03-issue318-fix.md)
- [2026-10-03 · Issue #340：后台完成通知准入与轮次去重](issues/2026-10-03-issue340-fix.md)
- [2026-10-03 · Issue #441：Kimi K3 预设与 Moonshot 公共 API 分离](issues/2026-10-03-issue441-fix.md)
- [2026-10-03 · Cursor 思考展示检查 · 2026-10-03](issues/2026-10-03-issue477-thinking-check.md)
- [2026-10-03 · Issue #482：MCP 工具对象 schema 补全](issues/2026-10-03-issue482-fix.md)
- [2026-10-04 · Issue #199：MCP 工具 required:null 导致参数 schema 校验失败](issues/2026-10-04-issue199-fix.md)
- [2026-10-04 · Issue #290：Claude thinking.signature 缺失复核](issues/2026-10-04-issue290-check.md)
- [2026-10-04 · Issue #294：文本模型历史回放移除图片输入](issues/2026-10-04-issue294-fix.md)
- [2026-10-04 · Issue #310：允许模型不发送 OpenAI 推理参数](issues/2026-10-04-issue310-fix.md)
- [2026-10-04 · Issue #429：Gemini 3.8 Flash 模型目录复核](issues/2026-10-04-issue429-check.md)
- [2026-10-05 · Issue #86：文本中的 <think> 标签与异常中断](issues/2026-10-05-issue86-check.md)
- [2026-10-05 · Issue #88：连通性测试缺少非空系统指令](issues/2026-10-05-issue88-fix.md)
- [2026-10-08 · 后台完成通知重复触发模型续写](issues/2026-10-08-background-completion-fix.md)
- [2026-10-08 · Issue #172：保存中断前已显示的文字](issues/2026-10-08-issue172-fix.md)
- [2026-10-08 · 172：中断后上下文丢失复现](issues/2026-10-08-issue172-reproduction.md)
- [2026-10-08 · Issue #449：动态子代理模型名称与本次指定优先](issues/2026-10-08-issue449-fix.md)
- [2026-10-09 · Issue #300：后台 Shell 等待复核](issues/2026-10-09-issue300-check.md)
- [2026-10-09 · Issue #301：单行中文 JSON 的 Shell 展示复核](issues/2026-10-09-issue301-check.md)
- [2026-10-10 · Issue #302：后台终端文件漏 .txt 后缀](issues/2026-10-10-issue302-check.md)
- [2026-11-13 · Issue #302：明确后台终端文件名后缀](issues/2026-11-13-issue302-terminal-file-suffix.md)
- [2026-10-10 · Issue #341：Cursor 原生文件变更登记回调](issues/2026-10-10-issue341-callback-check.md)
- [2026-10-10 · Issue #341：回滚无效调查](issues/2026-10-10-issue341-check.md)
- [2026-10-11 · Issue #288：同一会话切模型后 MCP 失效](issues/2026-10-11-issue288-check.md)
- [2026-10-11 · Issue #341：新版 Cursor 与检查点补充验证](issues/2026-10-11-issue341-check.md)
- [2026-10-12 · Issue #297：长对话中的工具性能下降](issues/2026-10-12-issue297-check.md)
- [2026-10-12 · macOS SQLx 宏加载阻断：本地构建配置](issues/2026-10-12-macos-build-check.md)
- [2026-10-14 · Issue #174：重试重复提示与 Resume 上下文](issues/2026-10-14-issue174-check.md)
- [2026-10-14 · Issue #214：待办尚未完成，Agent 提前结束](issues/2026-10-14-issue214-check.md)
- [2026-10-14 · Issue #223：新对话标题未自动生成](issues/2026-10-14-issue223-check.md)
- [2026-10-14 · 258 英文对话在工具调用后变中文：初查与真实复测](issues/2026-10-14-issue258-check.md)
- [2026-10-14 · Issue #55：保留规则来源和适用范围](issues/2026-10-14-issue55-fix.md)
- [2026-10-15 · 155 Shell 超时：复现记录](issues/2026-10-15-issue155-check.md)
- [2026-10-16 · 155：忽略纯进度通知，保留完成通知恢复](issues/2026-10-16-issue155-fix.md)
- [2026-10-16 · 155：功能配置与后台恢复请求复测](issues/2026-10-16-issue155-gate-check.md)
- [2026-10-16 · 155：后台通知与前台等待对照](issues/2026-10-16-issue155-notification-check.md)
- [2026-10-16 · 155：真实通知载荷与 Resume 复测](issues/2026-10-16-issue155-resume-check.md)
- [2026-10-17 · 155：客户端长任务完成通知边界](issues/2026-10-17-issue155-client-lifecycle-check.md)
- [2026-10-17 · 155：legacy Agent Exec 完成通知复测](issues/2026-10-17-issue155-legacy-completion-check.md)
- [2026-10-17 · 155：服务端长任务边界复核](issues/2026-10-17-issue155-server-boundary-check.md)
- [2026-10-18 · 155 追加检测的两项修复](issues/2026-10-18-issue155-audit-fix.md)
- [2026-10-18 · 155 修复后追加检测](issues/2026-10-18-issue155-audit.md)
- [2026-10-18 · 155：补齐后台任务配置与身份绑定](issues/2026-10-18-issue155-bootstrap-fix.md)
- [2026-10-18 · 155：后台续答丢失已导入历史](issues/2026-10-18-issue155-history-fix.md)
- [2026-10-18 · 155：后台通知成功流缺少 TurnEnded](issues/2026-10-18-issue155-stream-end-fix.md)
- [2026-10-19 · 155 短任务实机验收（2026-10-19）](issues/2026-10-19-issue155-acceptance.md)
- [2026-10-27 · Issue #337：排队消息与子代理思考参数复查](issues/2026-10-27-issue337-check.md)
- [2026-10-27 · Issue #373：压缩出错后的会话恢复复查](issues/2026-10-27-issue373-check.md)
- [2026-10-27 · Issue #469 / PR #498：Remote SSH 实测与剩余缺口](issues/2026-10-27-issue469-check.md)
- [2026-10-27 · Issue #469：原生 Ls 限制与物理文件清单实验](issues/2026-10-27-issue469-inventory-check.md)
- [2026-10-27 · Issue #469：真实 SSH 原生文件工具采集实验](issues/2026-10-27-issue469-native-files-check.md)
- [2026-10-27 · Issue #469：按 Cursor 的内联输出上限分页](issues/2026-10-27-issue469-output-limit-fix.md)
- [2026-10-27 · Issue #469：响应分页真实 SSH 复测](issues/2026-10-27-issue469-paging-live.md)
- [2026-10-27 · Issue #469 / PR #498：远程 Semble 失败基线与候选补丁审查](issues/2026-10-27-issue469-semble-check.md)
- [2026-10-27 · Issue #469 / PR #498：工作区主机采集与独立搜索快照](issues/2026-10-27-issue469-snapshot-implementation.md)
- [2026-10-27 · Issue #469 / PR #498：真实 Cursor SSH 快照验收](issues/2026-10-27-issue469-snapshot-live.md)
- [2026-10-27 · Issue #469 / PR #498：WebFetch 远程分页修复与实机验收](issues/2026-10-27-issue469-webfetch-fix.md)
- [2026-10-27 · Issue #504：重复用户输入中断正在执行的工具](issues/2026-10-27-issue504-input-redelivery-fix.md)
- [2026-10-27 · Issue #505：多个思考签名的恢复失败](issues/2026-10-27-issue505-check.md)
- [2026-11-06 · Issue #505：保留多个 reasoning signature](issues/2026-11-06-issue505-fix.md)
- [2026-10-27 · Issue #508 / PR #474：代理切换后重建 HTTP 客户端](issues/2026-10-27-issue508-fix.md)
- [2026-10-27 · Issue #511：清理统计数据后回收 SQLite 文件空间](issues/2026-10-27-issue511-storage-fix.md)
- [2026-10-27 · Semble：尊重 .cursorignore，并在查询前重新检查排除规则](issues/2026-10-27-semble-cursorignore-fix.md)
- [2026-10-28 · Issue #469：工作区采集器的 Python 导入隔离](issues/2026-10-28-issue469-python-isolation-fix.md)
- [2026-11-06 · Issue #458：Windows 终端命令参数修复](issues/2026-11-06-issue458-windows-terminal-fix.md)

该目录中的 JSON、assets 与 reproductions 分别保存结构化证据、截图和复现源码；入口见上方报告。

## PR 调查与验收

- [2026-11-30 · PR #479：免费服务审查与无账号插件管理](pull-requests/2026-11-30-pr479-resource-free-plugins.md)

- [2026-11-29 · PR #495：自定义插件安装与替换](pull-requests/2026-11-29-pr495-custom-plugin-install.md)

- [2026-11-29 · PR #466：Google 限流时间与端点重试](pull-requests/2026-11-29-pr466-google-retry.md)

- [2026-11-29 · PR #466：账号启停、可用账号选择与凭据轮换保护](pull-requests/2026-11-29-pr466-account-availability.md)

- [2026-11-29：PR #353 固定压缩预留设置复核](pull-requests/2026-11-29-pr353-current-review.md)

- [2026-11-29：PR #354 重复压缩与工具结果边界复核](pull-requests/2026-11-29-pr354-current-review.md)

- [2026-11-29：PR #378 普通调用输出预算修复](pull-requests/2026-11-29-pr378-output-budget-investigation.md)
- [2026-11-29：PR #378 压缩恢复旧用量修复](pull-requests/2026-11-29-pr378-context-usage.md)
- [2026-11-29 · PR #378 / Issue #373：自动压缩检查点发布时序](pull-requests/2026-11-29-pr378-checkpoint-publication.md)

- [2026-11-24 · PR #493：HTTP/2 转发与上传取消](pull-requests/2026-11-24-pr493-http2-relay.md)

- [2026-11-13 · 上游 PR #427：AvailableModels 上下文上限](pull-requests/2026-11-13-pr427-context-token-limit.md)

- [2026-11-13 · 上游 PR #433：本地代理路由的选择性实现](pull-requests/2026-11-13-pr433-proxy-routing.md)

- [2026-09-29 · PR424 完整修复候选与验证 · 2026-09-29](pull-requests/2026-09-29-pr424-fix-result.md)
- [2026-09-29 · 424 测试与 macOS 构建问题处理 · 2026-09-29](pull-requests/2026-09-29-pr424-test.md)
- [2026-09-30 · 421 验证与补齐修复](pull-requests/2026-09-30-pr421-validation.md)
- [2026-09-30 · 423 完整修复：拒绝工具调用直接终止](pull-requests/2026-09-30-pr423-fix-result.md)
- [2026-09-30 · 423：Anthropic 拒绝响应工具执行验证](pull-requests/2026-09-30-pr423-validation.md)
- [2026-09-30 · 子代理修复上游 PR](pull-requests/2026-09-30-task-fix-upstream-pr.md)
- [2026-10-01 · Cursor 工具卡片误显示 Skipped：独立修复](pull-requests/2026-10-01-tool-card-skipped-fix.md)
- [2026-10-02 · 420 验证记录：MCP schema 整数约束规范化](pull-requests/2026-10-02-pr420-validation.md)
- [2026-10-02 · 三项修复的上游提交记录](pull-requests/2026-10-02-upstream-submissions.md)
- [2026-10-19 · 本地修复分支合并记录 · 2026-10-19](pull-requests/2026-10-19-branch-integration.md)
- [2026-10-27 · 上游修复回复与投递记录 · 2026-10-27](pull-requests/2026-10-27-community-replies.md)
- [2026-10-27 · PR #513：SQLite 事务失败后的连接池恢复](pull-requests/2026-10-27-pr513-recovery.md)
- [2026-10-27 · PR #514：会话缓存键与连通性测试](pull-requests/2026-10-27-pr514-fix.md)
- [2026-10-28 · PR #515：空消息 ID 与父任务关联复核](pull-requests/2026-10-28-pr515-check.md)
- [2026-11-04 · 本 fork PR #10：选择性采用与隔离测试](pull-requests/2026-11-04-pr10-check.md)
- [2026-11-06 · 上游 PR #460：缺失 usage 时估算上下文用量](pull-requests/2026-11-06-pr460-context-usage.md)

该目录中的 JSON、assets 与 reproductions 分别保存结构化证据、截图和复现源码；入口见上方报告。

- [2026-11-29 · PR #495：自定义插件安装并发预审](pull-requests/2026-11-29-pr495-install-audit.md)
- [2026-11-29 · PR #227：Shell 前台等待、结构化错误与关闭状态复核](pull-requests/2026-11-29-pr227-shell-timeout.md)
