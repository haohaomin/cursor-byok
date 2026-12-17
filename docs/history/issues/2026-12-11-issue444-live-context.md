# Issue #444：自动压缩期间更新上下文的保留

日期：2026-12-11。基线为 `313b93ad`，修复提交尚未发布。

## 结论

在当前代码中独立复现了一个与 #444 相关的压缩缺口：同一 Run 先收到新的用户上下文，再触发自动压缩后，压缩提交会保留新的 `request-context:live`，但随后把 Run 启动时的 `request-context:initial` 一并重新加入历史。下一次模型请求因此同时看到两个环境快照，旧工作区可能重新成为上下文来源。

修复位于 `server/src/run/engine/compaction.rs`：压缩替换历史已经保留最新上下文时，过滤 `PreparedRun.initial_messages` 中的旧 `request-context:*`；其他启动消息仍按原顺序保留。压缩仍是一次完整提交，失败仍保留原历史。

```text
Run 启动：initial context + 初始消息
    ↓ 压缩开始前 BreakMessages
实时输入：live context + 新消息
    ↓ 原实现
summary + live context + initial context  ← 旧快照复活
    ↓ 修复
summary + live context + 其他初始消息    ← 只有最新快照
```

## 复现与验证

新增 `server/tests/compaction/live_context.rs` 行为回归，先在修复前失败：后续请求发现两个 `request-context:*`，断言要求只保留 `request-context:live`。修复后通过，并确认：

- 新上下文 `NEW_WORKSPACE` 到达后，后续请求只包含它；
- 原始目标 `ORIGINAL_GOAL` 仍保留在摘要/历史中；
- SQLite 当前历史只有一个上下文快照；
- 新输入中断普通模型调用，随后上下文超限触发摘要，摘要提交后继续运行。

时序更正：此回归没有在摘要调用运行期间注入新输入。该独立时序另由[摘要期间输入验收](2026-12-11-issue444-summary-input.md)的四项回归覆盖。

验证命令及结果：

```text
cargo test --locked -p cursor-server --test compaction --test interrupt
52 + 24 通过，0 失败

cargo test --locked -p cursor-server --all-targets
全目标通过；538 为单元测试通过数，不是所有目标合计。
后续 #244 全目标日志重新汇总为 1,078 通过、51 忽略、0 失败。

cargo clippy --locked -p cursor-server --test compaction --test interrupt -- -D warnings
通过

cargo fmt --all -- --check
通过
```

命令均使用本机既有 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk` 和 SQLx 宏关闭 strip 的参数；未触发 GitHub Actions 或发布。

## 边界

这次修复证明了服务端压缩和实时上下文的状态边界，不能证明原作者使用的 Grok Free/grok2api 摘要质量，也不能替代真实 Cursor UI、供应商错误语义或另一台机器验收。因此 #444 保持部分完成。
