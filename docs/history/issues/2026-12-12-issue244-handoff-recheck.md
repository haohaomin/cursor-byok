# Issue #244：跨连接交接当前 checkout 复核

2026-12-12，当前 checkout `ee61b7e3`。本轮只重跑已有交接/上下文回归，没有修改生产代码。

## 本地验证

| 套件 | 结果 |
| --- | ---: |
| `cargo test -p cursor-server --test issue172_repro -- --nocapture` | 12 passed |
| `cargo test -p cursor-server --test user_hook_context -- --nocapture` | 39 passed |
| `cargo test -p cursor-server --test bidi_startup -- --nocapture` | 5 passed |
| 合计 | **56 passed, 0 failed** |

覆盖范围包括：旧连接已输出文字和已完成工具结果在接管后保留、等待中的工具不重复执行、接管准备取消/失败后第三连接恢复、已接受输入只交付一次、迟到上下文不打断新 Run，以及启动等待不创建或重放错误传输。

测试使用真实 Transport、临时 SQLite 和确定性本地 Provider；没有运行真实 Cursor UI、外部模型、远程工作区或进程崩溃恢复。`Queued` 的内存接受语义和完整 Projects/跨代理编排边界仍按既有记录保留。

## 远端状态

只读核对 [PR #130](https://github.com/haohaomin/cursor-byok/pull/130)：已合入 `main`，合并提交 `b13b58f0`。PR 的最终检查包含 Linux、macOS、Windows、Frontend 和 Docker 成功结果；同一提交的重复 Windows 运行曾有超时，不能把它写成当前本地测试失败。当前最新发布仍为 [v1.2.65](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.65)，尚未包含该交接修复。本轮未推送、未触发 Actions、未发布。

结论：跨连接交接的现有本地回归继续通过，#244 保持部分完成；真实 Cursor/供应商和完整项目编排仍待验收。

## 暂停后复核（2026-12-12）

在当前 checkout `cfd303d2` 重新执行上述三个套件，使用锁定依赖及本机 macOS SDK：

```text
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --test issue172_repro -- --nocapture
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --test user_hook_context -- --nocapture
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --test bidi_startup -- --nocapture
```

结果仍为 **12 + 39 + 5 = 56 passed，0 failed**。远端只读复核确认 PR #130 已合入 `b13b58f0`；fork `origin/main` 当前为 `486a5017`，该合并提交是当前 HEAD 的祖先。远端最新发布仍为 v1.2.65。此次没有生产代码变更，也没有推送、触发 Actions 或发布。
