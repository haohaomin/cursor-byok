# #244：当前 HEAD 的跨连接交接与远端状态

2026-12-12；当前 checkout `cbef26835c88f903b4147cc7f44c897aa374020f`（`codex/issue318-status`）。此前 [#244 交接复核](2026-12-12-issue244-handoff-recheck.md)记录的 checkout `ee61b7e3` 已过时；本记录以当前工作树和本轮完整验证为准。

## 当前验证

当前 HEAD 完整运行 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --all-targets --no-fail-fast`，58 个测试目标 **1111 通过、0 失败、51 项既有忽略**。其中包含跨连接接管的 `issue172_repro`、`user_hook_context`、`bidi_startup`，以及会话输入/交接的 `conversation_delivery`；均在当前提交执行。全目标 Clippy、格式及差异检查通过。

首次全量运行有一项既有 `issue172_repro::disconnect::shell_survives_disconnect_before_checkpoint_ack_and_database_reopen` 断言收到检查点更新顺序不符。该项单独重跑及后续完整复跑均通过；当前不能证明这是稳定故障，也不把首次失败从记录中删去。测试使用真实服务端 Transport、临时 SQLite 和确定性 Provider，不覆盖真实 Cursor UI、外部模型、远程工作区或进程崩溃恢复。

当前已验证的交接行为仍包括：已接受输入在替代传输后保留一次、被替代准备失败/取消后由下一传输恢复、旧 Run 输出文本与成功工具结果留在完整历史前缀、等待中的工具不会重执行，以及启动/首次提交失败后继承输入仍可恢复。它们不等同于 #244 中尚未实现并验收的完整 Projects 和跨代理投递功能。

## Fork / PR / 发布

只读核对结果：上游 Issue [#244](https://github.com/leookun/cursor-byok/issues/244) 仍 OPEN，最近更新为 2026-08-01，无评论。fork [PR #130](https://github.com/haohaomin/cursor-byok/pull/130) 已合入，合并提交 `b13b58f0b03d3d2b0121b52f0420db22df307ebe`；最终 PR 检查的 Linux、macOS、Windows、Frontend、Docker 均有成功结果。当前 `origin/main` 为 `486a50179043ab2d94e2181392bae3b59d14a9df`，当前 HEAD 包含它且比它多 108 个本地提交。fork 最新发布仍为 [v1.2.65](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.65)，PR #130 及后续本地续修尚未进入发布。

本轮没有推送这些 108 个提交、创建新 PR、触发 Actions 或发布。#244 保持部分完成；完整 Projects、SendToAgent 实际投递及原生客户端/真实供应商验收仍未完成。
