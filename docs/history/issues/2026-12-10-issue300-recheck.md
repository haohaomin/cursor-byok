# Issue #300：2026-12-10 复核

上游 [#300](https://github.com/leookun/cursor-byok/issues/300) 仍描述旧 `AwaitShell` 在后台命令结束后继续等到 `block_until_ms` 的问题。现有 2026-10-09 记录已覆盖旧工具下线、数字/字符串 ID 的即时拒绝，以及合成完成通知进入模型的服务端时间；它没有测量 Cursor 进程退出到客户端通知的真实耗时。

本次重新检查当前源码：`server/prompt/cursor/tools.json` 仍未声明 `AwaitShell`，`server/src/cursor/tools/compat.rs` 对旧工具名直接返回“工具已移除”的失败说明，未发现应恢复旧轮询工具的依据。此源码核验只能说明服务端当前契约，不能证明客户端 Shell 完成通知及时。

首次尝试执行 `cargo test --locked -p cursor-server --test tool_round issue300 -- --nocapture` 时，Rust 1.94.1 在编译 SQLx 期间被 macOS 动态加载器拒绝 `libsqlx_macros`（`mis-aligned LINKEDIT string pool`），测试体没有运行。该阻断已由 2026-12-10 后续重跑解除，结果如下。

## 后续成功重跑

使用当前工作区共享 target 目录及 SQLx 宏调试符号配置运行：

```text
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test tool_round issue300 -- --nocapture
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test conversation_delivery issue300_successful_shell_notification_finishes_without_polling_delay -- --nocapture
cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test tool_round --test conversation_delivery -- -D warnings
cargo fmt --all -- --check
```

结果：旧 AwaitShell 单测通过，数字/字符串 ID 分别 1.346 ms、0.067 ms 返回“工具已移除”；后台成功通知单测通过，收到合成通知后分别 16 ms、17 ms 调用模型，传输分别约 2028 ms、2026 ms 结束。Clippy 与格式检查通过。

清单改为部分解决：旧 AwaitShell 不再对外提供等待行为，当前服务端完成通知路径也没有轮询等待；但上述时间从服务端收到通知开始，不包含真实 Cursor Shell 进程退出到发出通知的延迟。Issue 仍 OPEN；没有生产代码改动、推送、CI 或发布。

剩余验收需要在 Cursor Agent 可用的环境中，分别记录命令进程退出、Cursor 完成通知、BYOK 模型请求和首个响应的时间；否则不能确认旧报告的用户可见延迟是否解决。

2026-12-14 [后续隔离实测](2026-12-14-issue300-await.md)补齐本机命令退出、原生入队、模拟模型请求和响应解码的时序。开发版已修复现代 Await 的两类终态误判。原生工作台派发与界面耗时仍待验证。
