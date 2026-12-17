# Issue #477：2026-12-11 证据复核

上游 [#477](https://github.com/leookun/cursor-byok/issues/477) 仍为 OPEN。原作者 Ember1012 在 9 月 28 日只问维护者提供的父请求头错误“是不是这个”，之后询问何时合入；没有贴出本机日志或确认升级后恢复。因此不能把其他人的验证记作原作者验收。

关联 [PR #484](https://github.com/leookun/cursor-byok/pull/484) 仍为 OPEN。PR 作者记录了两种服务端拒绝：Cursor 可只发送一个父请求头；Windows 子代理启动消息可缺少 `message_id`。PR 评论者 `zhujunsan` [明确反馈 macOS 测试通过](https://github.com/leookun/cursor-byok/pull/484#issuecomment-6093096358)，但该账号不是原 Issue 作者。原作者此前也提供过 Cursor Mac 单子代理成功的截图和后台记录，见 [2026-10-03 UI 证据](2026-10-02-issue477-fix.md#2026-10-03-真实-cursor-复测)；那次请求没有父 HTTP 头且消息 ID 非空，不能覆盖 PR 新增的两种边界。

当前工作树已包含本 fork 的独立修复提交 `b49ae952`，且该提交由 `v1.0.8` 起的发布标签包含。它允许父请求 ID 与父工具调用 ID 分别缺省，只对带子代理类型的输入正规化空 `message_id`，并保留普通主对话空 ID 拒绝；专项回归覆盖单头、无头、空值/冲突、重试幂等和进度关联。该实现不是把仍开放的上游 PR #484 直接合入。

当前 checkout `bc18fd16` 重跑 13 项准入测试全部通过（0 失败，13.38 秒）。命令为 `cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test subagent_admission`。专项仍覆盖单头、无头、空值/冲突、重试幂等、进度关联、角色持久化和压缩恢复；该自动化只证明服务端协议和持久化边界。当前 Cursor 应用没有已登录 Agent 会话，无法补做单头元数据或 Windows 客户端的真实 UI 验收。

结论：保持部分完成。服务端故障已有发布修复，macOS 主流程有真实 Cursor 验收；原作者未确认其问题与该拒绝错误相同，也未确认升级后恢复。上游 Issue 仍开放。下一步是取得原作者日志/恢复确认，并在 Windows 复测缺省 `message_id` 分支。未修改生产代码、未触发 CI、未推送或发布。
