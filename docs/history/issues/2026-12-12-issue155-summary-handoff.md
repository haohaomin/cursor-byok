# #155：连续摘要交接吞掉待续答通知

2026-12-12；失败基线 `132c02af`。继续上一轮[摘要期间完成通知续修](2026-12-12-issue155-summary-followup.md)，在隔离 SQLite 与 FakeProvider 中复现另一边界：完成通知等待摘要 A 时，用户从另一连接发起摘要 B；B 继承通知并将其作为摘要输入，提前消费了普通续答需要的通知。

## 复现与修复

先完成一次普通调用并取得检查点，阻塞摘要 A，随后从独立连接送入 Shell 完成通知。确认通知已被延后交付，再从第三条连接发起摘要 B。失败基线中 B 的模型输入含 `task_id: 977679`，违反通知只能由普通 Run 认领的预期。

修复继承过滤后，成功摘要的续答断言又暴露检查点选择问题：仅因会话里有待交付通知，B 仍会切换到前一 Run 的本地检查点；该检查点的摘要存档源根为空，后续迟到通知无法确认原历史已被摘要，退回旧历史。现在先确定当前 Run 实际继承的批次，只有确实继承输入时才执行相关检查点选择。摘要 B 不认领完成通知，也不因它改变自己的摘要输入基点。

```text
server/src/cursor/conversation/
├── registry.rs                 # 摘要交接将完成通知留在会话队列，普通 Run 才认领
├── runtime/generation.rs       # 根据实际继承批次选择检查点；初次提交前保留重试副本
└── pending.rs                  # 待交付批次有序去重；空队列查询仅供测试
server/tests/conversation_delivery/
└── summary_handoff.rs          # 两次摘要交接、成功/取消、Shell/子代理与重传去重
```

```text
摘要 A 占有会话，完成通知到达并等待
  → 摘要 B 替换 A；A 结束后转交待交付队列
  → B 保留通知，不将其纳入摘要输入
  → B 成功：提交最新摘要；B 取消：保留原历史
  → B 释放会话所有权
  → 通知连接创建新的普通 Run，提交通知并续答一次
  → SQLite 重开后的相同通知重传被去重
```

未改 Provider 适配器、数据库结构或客户端代码。沿用现有队列与提交确认机制；继承批次的重试副本仍留在当前所有者，准备或启动失败可交还下一 Run。

## 验证与边界

- 新增 **4 项通过**：Shell/子代理 × 第二次摘要成功/取消。验证第二次摘要输入不含通知，普通续答恰好一次，成功时使用最新摘要、取消时保留原历史，SQLite 重开后重传不重复调用模型。
- 完整 `conversation_delivery` **47 项通过、0 失败**，包含上一轮 6 项摘要通知测试、比本地更新的上游历史导入和压缩后迟到通知。
- `cargo clippy --locked -p cursor-server --all-targets -- -D warnings`、`cargo fmt --all -- --check`、`git diff --check` 通过。
- `cargo test --locked -p cursor-server --all-targets --no-fail-fast`：**1111 项通过、0 失败、51 项既有忽略**，58 个测试目标。
- 首次全量运行在既有 `issue172_repro::disconnect::shell_survives_disconnect_before_checkpoint_ack_and_database_reopen` 失败：完成卡片之后收到检查点更新，触发 `disconnect before the completed checkpoint`。单独复跑 **1 项通过**，完整 58 目标复跑也通过。该测试未区分异步开始/完成检查点，尚不能将一次时序失败归因为本次修复；保留首次失败日志，未修改该测试或无关生产路径。

测试日志位于本 worktree 忽略目录 `.task/issue155-summary-handoff/`；Rust 检查使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`。

此次用合成客户端主动发送通知，连续交接使用原生 SummarizeAction。它不证明真实 Cursor 自动发送此前暂存的通知，也未覆盖真实供应商、原生 UI、摘要错误或连续命令摘要交接。客户端未派发故障与原报告的审批路径仍按前序证据保留；20 分钟任务按用户要求排除。#155 保持部分完成。未推送、触发 Actions、发布或操作安装版及其数据。
