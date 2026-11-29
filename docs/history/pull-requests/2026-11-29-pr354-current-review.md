# PR #354：重复自动压缩与工具结果边界复核

2026-11-29；上游 [PR #354](https://github.com/leookun/cursor-byok/pull/354)，固定 head `b8c7696c7514286dce17cf0eb5a1457a4aecce94`；当前生产基线为 main `c581c5e`。本轮只读复核和文档修正，没有新生产改动。

结论：重复自动压缩和唯一摘要事件身份已覆盖，不再重复移植旧补丁。原 PR 的“完整输出保存、仅 provider projection 截断”不等于当前行为；当前选择在工具完成边界限制结果，并持久化稳定内容。完整原始工具输出的独立存储/检索并未实现，不能把本 PR 的全部内容标为已采用。

## 当前链路

```text
Cursor 工具结果
  → cursor/tools/tool_call_result/mod.rs     # ToolCompletion 在完成边界限制内容
  → cursor/tools/tool_call_result/gate.rs    # 按工具限制卡片与模型文本
  → model/tool_result_replay.rs              # UTF-8 安全限制与结构化结果精简
  → run/tool_round.rs → store                # 提交已经限制的稳定结果
  → model/projection.rs                     # 投影已保存内容，保持完整前缀
  → run/engine.rs                           # 每次模型循环检查压缩条件
  → run/engine/compaction.rs                # 用 provider_call_index 生成唯一摘要事件
  → 检查点发布屏障 → 下一次模型调用
```

| 原提案 | 当前事实与处理 |
| --- | --- |
| 一轮内可再次自动压缩 | 已实现；没有旧 one-shot 自动预检标记，每次模型循环都重新检查 |
| 每次自动摘要使用唯一 event ID | 已实现 `summary:auto:<run_id>:<provider_call_index>` |
| 两次 4 MiB Read 后仍可继续 | 当前 `tool_round::one_run_can_auto_compact_again_after_more_tool_output` 通过；模型请求顺序为普通、两批摘要、普通、两批摘要、最终普通 |
| 统一 64 KiB provider 文本截断 | 不重复添加；当前按 Read/Shell/MCP/编辑等工具使用不同限制，完成后保持存储及投影一致 |
| SQLite 保存完整原始结果 | 当前完成边界会先限制文本；未实现该提案，不能用重复压缩测试声称全文已保留 |
| UTF-8 安全与前缀稳定 | 当前已有限制函数和前缀回归；不采用会重写已持久化消息的第二套投影限制 |

## 历史及验证

当前主线包含 `29fde7d7c797fd71c2f19774502028ef335b2f4a`，其中已有重复压缩集成回归，最早包含于 v0.1.6 标签。另一个本地历史提交 `0d84aa8` 不在 main 的祖先链中，不能作为已合并依据。原补丁的旧 `cursor/tools/result/gate.rs` 和 `tests/tool_loop.rs` 路径已变化，`git apply --check` 不通过；不采用的判断同时基于上述现有行为与回归，而不是仅看冲突。

本轮复用刚完成的 760 项工作区测试，以下检查均通过：

- `one_run_can_auto_compact_again_after_more_tool_output`
- `projected_tool_result_prefixes_remain_stable`
- `unbounded_tool_results_are_not_rewritten`
- 完整 prefix_stability 13 项，完整 tool_round 目标，以及工作区 Clippy。

未重新执行相同测试，未进行真实 Cursor/供应商验收。完整日志和哈希见 [输出预算证据](2026-11-29-pr378-output-budget-evidence.json)；本次核对时生产文件树与该测试代码一致。后续若需要原始结果存储，须在保留当前稳定模型历史的前提下独立设计，不应为采用本旧 PR 改写既有投影。
