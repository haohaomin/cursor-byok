# 断线恢复、后台任务和模型请求复核

2026-12-14，在 `codex/issue318-status` 基线 `111231ca` 的本地开发版验证。上游 [#172](https://github.com/leookun/cursor-byok/issues/172)、[#244](https://github.com/leookun/cursor-byok/issues/244)、[#199](https://github.com/leookun/cursor-byok/issues/199) 仍开放，[#294](https://github.com/leookun/cursor-byok/issues/294) 已关闭。四项本地均保留部分完成。

## #172 和 #244

[此前的断线回归](2026-12-11-issue172-tool-disconnect.md)检查了模型收到的历史。本轮再逐个解码客户端展示的回合和步骤，发现 Read、Shell 共六个场景中，模型能收到原结果，客户端重开的回合却缺少工具前的文字和完成卡片。Grep 独立复现同一缺口。只恢复 Read 卡片时，已读列表仍为空。

```text
客户端返回执行结果 → BYOK 暂存原生卡片、用户消息和工具前的文字
    ├── Run 收到真实结果 → 提交结果和检查点 → 发出完成卡片
    │   └── 后续 Blob 尚未确认就断线 → 重开 SQLite → 只恢复当前分支已提交的结果
    └── 取消或新消息中断先到 → 写入中断结果并在同一事务丢弃暂存卡片
```

| 验证 | 结果 |
| --- | --- |
| 省略检查点、携带旧待执行批次、重复恢复 | Read、Shell、Grep、后台 Task 的完成卡片与实时消息逐字段相等。工具前的文字和卡片各出现一次，顺序正确，未再次执行已完成工具 |
| 成功 Read、后台 Task | 已读路径仅出现一次。Task 的步骤索引、后台状态和子代理信息一起恢复 |
| 新用户消息省略检查点 | 修复前旧 Task 卡片还在，后台运行表却为空。修复后重开仍保留两张状态表，迟到的仅记录通知将状态更新为成功，未增加模型请求 |
| 取消与暂存交错 | 构造已暂存、未提交的卡片，触发真实 Run 取消。修复前可同时读到取消结果和成功卡片，修复后只保留取消结果 |
| 数据库升级 | 临时 SQLite 从 0021 升到 0022，旧编辑快照、用户消息、卡片和工具轮次保持不变。校验分支隔离、外键级联、非空约束、重复保存拒绝及关闭后重开 |

```text
server/
├── migrations/0022_cursor_tool_completions.sql  # 将原编辑记录纳入工具展示表
├── src/
│   ├── cursor/conversation/output.rs            # 客户端执行结果进入 Run 前暂存展示信息
│   ├── cursor/checkpoint/tool_recovery.rs       # 按提交顺序恢复缺失步骤和关联状态
│   ├── cursor/checkpoint/derived.rs             # 恢复已有检查点的已读列表和子代理状态
│   ├── store/cursor_tool_completions.rs         # 按运行归属写入并按分支查询
│   └── store/tool_rounds.rs                     # 在提交中断结果时清除该调用的暂存卡片
└── tests/
    ├── issue172_repro/disconnect.rs             # 检查实时卡片、重开步骤、历史前缀与执行次数
    └── interrupt/task_dispatch.rs               # 检查后续用户消息及迟到通知
```

恢复范围是已提交的编辑或客户端执行结果。未提交的外部副作用不能凭卡片推断成功。服务端本地生成的工具卡片不在此次通用恢复范围。保存卡片及用户消息会增加 SQLite 占用，尚未测量长会话的增量。未操作正式数据库，未在原生界面验收，也未验证完整 Projects 编排。

### 按分支查询

[查询对照](reproductions/issue172_recovery_query.py)用内存库依次运行仓库迁移，建立当前会话的 1,000 条调用和另一会话的 100,000 条调用。从当前会话只选择一条调用时，旧的两条查询分别扫描全部工具调用和整个检查点索引。现用带连接条件的 `CROSS JOIN` 固定 SQLite 外层为当前检查点祖先链，再按已有的 `tool_round_calls_checkpoint` 索引逐个查找，未增加索引。

| SQLite 3.54.1，未执行 ANALYZE，连续 10 次均值 | 调整前 | 调整后 |
| --- | ---: | ---: |
| 恢复完成卡片 | 21.409 ms | 0.015 ms |
| 核对重传批次 | 32.172 ms | 0.010 ms |

执行 `ANALYZE` 后也验证了两条查询均按检查点检索。将选中范围扩展到全部 1,000 条，前后返回值和提交顺序逐条一致。该对照只测合成数据的 SQLite 查询，不含磁盘、协议解码和客户端展示，也不减少当前会话本身需要恢复的记录数。

## #199 和 #294

- **MCP 嵌套声明**。在 `server/src/cursor/compile/tool_schema_tests.rs` 使用严格的本地 Chat 和 Responses 端点，两条请求原先均因数组元素的 `required: null` 返回 400。现仅沿 JSON Schema 的子模式递归转换成空数组。测试验证组合模式、定义、同名属性、示例、默认值与常量。工具声明专项 29 项通过。原报告只给出顶层路径，原 Grok 网关未实测。
- **纯文本模型的历史图片**。在 `server/tests/model_connectivity.rs` 重放用户图片和 Read 返回的图片。开启移除图片输入后，旧实现仍发出工具图片，缺少图片 Blob 时整轮失败。现先过滤模型可见的图片引用和内容，再加载需要的图片。文字、工具调用关系和 SQLite 原始历史保留，关闭过滤的视觉模型仍收到两张图。HTTP 专项 6 项通过。原报告涉及粘贴图片，本次另覆盖工具返回值，未调用真实 DeepSeek 账号。

## 复跑

```sh
python3 docs/history/issues/reproductions/issue172_recovery_query.py
cargo test --locked -p cursor-server --test issue172_repro disconnect::
cargo test --locked -p cursor-server --test interrupt task_dispatch::
cargo test --locked -p cursor-server --lib -- cancelled_call_never_restores upgrade_preserves_edits
cargo test --locked -p cursor-server --lib tool_schema_tests
cargo test --locked -p cursor-server --test model_connectivity
```

上述专项均通过，其中断线恢复 13 项。另用本机 Deno、隔离的 Semble 缓存和临时 SQLite 运行全工作区，包含默认忽略用例。

```sh
cargo test --offline --locked --workspace --all-targets --no-fail-fast -- --include-ignored --test-threads=8
cargo clippy --offline --locked --workspace --all-targets -- -D warnings
cargo fmt --all -- --check
```

全量 64 个目标，1,336 项通过，0 失败，0 忽略。调整查询顺序后分组复跑，逐一比对测试目标和用例名，覆盖相同的 1,336 项，全部通过。运行时提示用例位于 `compaction` 目标。Clippy、格式与差异检查通过。结果与专项重叠，只计一次。见[工作状态](../../work-status.md)。
