# Issue #477：2026-12-10 复核

上游 [#477](https://github.com/leookun/cursor-byok/issues/477) 仍为 OPEN，最后更新时间为 2026-10-12。维护者报告缺少父请求头会触发 `Cursor subagent request must include both parent headers`，并指向 [PR #484](https://github.com/leookun/cursor-byok/pull/484)；原作者只问“是不是这个”，没有提供日志内容或确认。PR #484 当前仍 OPEN，尚不能据此认定原作者环境已恢复。

本机打开的 Cursor 内核应用标题显示为 Grok Build，内容停留在登录/注册页。没有已登录的 Cursor Agent 会话，因此不能用真实子代理请求复测。既有 2026-10-03 记录证明 Mac 上普通单子代理流程可完成，但抓取的请求没有父 HTTP 头，不能据此宣称单父头分支已通过 UI；Windows 缺省 message ID 仍只有协议回归覆盖。

当前代码复跑 `cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test subagent_admission`：13 项通过、0 失败。此专项证明服务端准入和缺省消息 ID 协议行为，不覆盖真实 Cursor UI 或 Windows 客户端。

结论：保留已发布协议修复，Issue 仍为部分完成；不改生产代码，也不将当前登录页视为运行故障。后续需要可用的 Agent 会话，分别覆盖普通子代理、单父请求头和缺省消息 ID，并用 Windows 客户端验证 Windows 专属分支。未触发 CI 或发布。
