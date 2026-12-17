# Issue #341：当前文件状态与回滚边界复核（2026-12-11）

当前代码已补齐检查点中的 `file_states_v2` 文件状态，#341 原报告的 Undo/Restore Checkpoint 失败仍未在当前 Cursor 原生环境复现。此次只做服务端定向核验，不把文件状态回归当作回滚动作验收。

## 当前链路

```text
成功 Write / StrReplace / Delete
  → PendingSteps 保存完整 before/after 快照
  → CheckpointBuilder::project_turns
  → checkpoint/turns.rs 写入 file_states_v2 和内容 blob
  → Cursor 检查点包含文件状态

Cursor 原生 Undo / Restore Checkpoint
  → 客户端回调、气泡关联和磁盘恢复
  → 不属于当前仓库可由服务端测试替代的路径
```

## 当前验证

在 `codex/issue318-status` 当前 HEAD（包含 `d08c348a`）执行：

```sh
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  -p cursor-server --test tool_presentation edits:: -- --nocapture
```

结果：**9 通过、0 失败**。覆盖成功 Write、StrReplace、创建/修改/删除/重建、失败操作、摘要清理、检查点重开，以及断线时 KV 未确认和同批工具挂起两种恢复窗口。相关断言确认成功编辑保留 `file_states_v2`、完整内容 blob 和首次基线，失败编辑不登记文件状态。

## 结论与边界

- 当前服务端不再存在旧探针所示“成功编辑卡片存在但 `file_states_v2` 为空”的缺口；该路径由 #296/#464 的实现覆盖。
- 没有新的生产缺口可安全修复。原报告的客户端回滚按钮、工具 ID 关联、回调超时和复杂多轮编辑仍没有当前 Cursor 原生证据。
- 当前清单保持 `◐`；真实 Undo/Restore Checkpoint 失败触发条件、Cursor 版本和 Windows 环境仍待验收。本轮未推送、触发 Actions 或发布。
