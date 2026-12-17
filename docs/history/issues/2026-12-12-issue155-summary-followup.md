# #155：摘要期间已到达服务端的完成通知漏掉续答

2026-12-12；失败基线 `716e646f`。本轮在隔离 SQLite 与 FakeProvider 中独立复现服务端缺口：后台完成通知在手动摘要调用期间进入 BYOK，通知被持久化并确认，但摘要 Run 直接结束，没有普通模型续答。它与此前 Cursor 暂存通知、尚未发给 BYOK 的实机故障属于不同阶段。

上游 [#155](https://github.com/leookun/cursor-byok/issues/155) 本轮查询仍 OPEN。原报告是未批准 Shell 被当作超时恢复；本次修复处理调查中扩展的后台通知/摘要交叉路径，不宣称解决原审批问题或客户端派发故障。

## 复现与修复

失败用例先完成一次普通调用，再阻塞摘要 Provider；确认第二条连接的完成通知到达当前 Run 后才释放摘要。原代码只有两次模型调用，断言预期三次时失败。通知已保存，重复投递会被去重，因此无法通过重传获得漏掉的续答。

```text
server/src/cursor/
├── compile/action.rs                     # 统一识别手动摘要，区分需要续答的完成通知
├── compile/run.rs                        # 编译摘要或普通 Run 输入
└── conversation/
    ├── runtime/generation.rs             # 预留摘要所有权；完成通知等待后建立普通 Run
    └── registry.rs                       # 摘要期间保留待交付通知，收尾时转交下一 Run
server/tests/conversation_delivery/
└── summary_notifications.rs              # 控制摘要/通知时序及数据库重开后的去重
```

修复后的生命周期：

```text
摘要 Run 已预留所有权 → Provider 正在生成摘要
  → 完成通知到达：留在会话待交付队列，不确认已被摘要消费
  → 摘要成功：提交新摘要；摘要取消：保留原历史
  → 摘要 Run 释放所有权
  → 通知连接建立新的普通 Run，认领待交付通知
  → 保存通知并执行模型续答一次 → 重传去重
```

复用现有待交付队列、检查点选择和普通 Run 路径。普通运行中的完成通知仍并入当前 Run；自动压缩属于继续执行模型的同一 Run，不使用手动摘要的等待规则。没有增加轮询、伪造通知或重跑已结束的 Shell/子代理。

## 验证与边界

- 失败基线：原生摘要期间完成通知专项失败，实际模型调用 2 次，预期 3 次；修复后转绿。
- 新增专项 **6 项通过**：原生摘要/命令摘要 × 成功/取消的 Shell 通知，以及原生摘要成功/取消的子代理通知；每项均验证 SQLite 重开后重传不重复续答。
- `cargo test --locked -p cursor-server --all-targets`：**1107 项通过、0 失败、51 项既有忽略**，58 个测试目标；其中会话交付 43、压缩 56 项通过。
- `cargo clippy --locked -p cursor-server --all-targets -- -D warnings`、`cargo fmt --all -- --check`、`git diff --check` 通过。

Rust 检查使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`。测试日志保留在本 worktree 忽略目录 `.task/issue155-summary/`。

当前测试用合成客户端主动发送完成通知，覆盖原生 SummarizeAction、`/summarize`、摘要成功/取消、Shell/子代理通知及 SQLite 重开后的重传去重。它不证明真实 Cursor 会自动发送此前暂存的通知；该客户端故障仍见 [实机记录](2026-12-05-issue155-real-approval.md) 和 [原生方法时序对照](2026-12-11-issue155-summary-dispatch.md)。外部供应商、摘要失败错误与真实 UI 的交叉时序未在本轮实测；20 分钟任务按用户要求排除。

#155 保持部分完成。仅本地修复；未推送、触发 Actions、发布或操作安装版及其数据。
