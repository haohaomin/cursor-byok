# #172：断线前完成的编辑未保留展示状态

2026-12-11；失败基线 `d9cbe877`，分支 `codex/issue318-status`。本轮独立复现了编辑结果已提交、客户端尚未确认检查点时断线，恢复后丢失编辑卡片和 Review 文件状态的问题。#172 保持部分完成；这不是原报告全部场景的验收。仅本地修复，未推送、触发 Actions 或发布，未操作安装版 BYOK 或用户数据。

## 原报告与本轮范围

重新读取 [#172 正文及评论](https://github.com/leookun/cursor-byok/issues/172)：原文描述中断后忘记先前生成的随机字符串；评论还提到供应商异常后丢失上下文、代码已完成一部分但模型重头开始。既有 [2026-10-08 修复](2026-10-08-issue172-fix.md)已经覆盖部分文字、成功读取结果、待执行工具取消和供应商连续失败。本轮核查最近补齐的完整文件快照在断线窗口中的持久性，不能把新增失败直接认定为原报告的唯一根因。

基线测试通过真实传输提交模拟 Write 成功结果，在看到完成卡片之后，收到下一条 KV SET 时不回确认，主动断开并关闭 registry。丢弃 Store、重新打开 SQLite、创建新 registry；后续请求省略客户端检查点。模型仍收到成功 ToolResult，但断言 `Review file entry` 失败，卡片恢复断言尚未执行。这证明 canonical 结果已持久化，而展示数据仍在易失缓冲区。

## 实现与所有权

```text
server/                                      # 服务端持久化及协议恢复
├── migrations/0018_add_cursor_edit_completions.sql # 编辑完成记录及所属工具调用外键
├── src/store/cursor_edit_completions.rs      # 校验活动 Run，保存快照，只查询所选历史中已提交的调用
├── src/cursor/conversation/                  # 输出提交和恢复生命周期
│   ├── output.rs                          # 在转交 canonical 工具结果前保存完整编辑结果
│   └── runtime/generation.rs              # 恢复等待 KV 确认时响应取消和连接替换
├── src/cursor/tools/tool_call_result/mod.rs  # 完整文件变更的序列化，不进入模型历史
├── src/cursor/checkpoint/                    # 客户端展示状态的重建
│   ├── derived.rs                          # 仅省略客户端检查点时启动本地恢复
│   └── tool_recovery.rs                    # 按原用户 turn 恢复缺失编辑卡片和文件快照
├── src/store/cursor_edit_completions_tests.rs # 迁移、重开、约束、分支和未提交结果隔离
└── tests/tool_presentation/                  # 真实传输下的模拟客户端回归
    ├── edits.rs                            # 两种断线窗口与重复恢复断言
    └── edits/client.rs                     # 模拟文件成功、挂起工具和丢失 KV 确认
```

```text
同一 Run 内：
  客户端文件执行成功
    → SQLite 保存原用户 turn、完成卡片、完整前后文本
    → 核心事务提交 canonical ToolResult，并关联该调用的 committed_checkpoint_id
    → 实时完成卡片 → 检查点 blob / 客户端确认 → 发布检查点

断线后创建新 Run：
  请求省略客户端检查点
    → 选择 canonical 历史分支
    → 读取该分支已提交调用的编辑记录
    → 补齐原 turn 中缺失卡片、首次基线和最新内容
    → KV 确认后由正常检查点流程发布；不重新执行文件工具
```

编辑记录先写入、canonical 提交后才有恢复资格。两者之间中断会留下未提交记录，恢复查询不会读取它；旧 Run 已失去所有权时不能写入记录。主键和调用外键限制重复及跨调用错误关联，调用删除时记录随之删除。完整文本不放入 bounded ToolResult，也不改变模型消息或前缀。

恢复按消息内容匹配原始用户消息和完整工具卡片，已存在的卡片不重复追加。补充目录统计 map 后曾复现：重新编码用户消息再算哈希，会因 Protobuf map 顺序变化多建一个 turn；已改为解码后的内容比较，两种断线测试都包含这一输入和 turn 数量断言。只重写补入步骤的 turn；其他 turn 保留原 blob 标识。恢复不提前把尚未完整构建的状态覆盖到 `cursor_checkpoints`；若恢复期间再次断线，仍可从编辑记录重试。客户端显式提供检查点时仍按其历史选择恢复，不擅自把服务端最新分支合入。

## 验证

本轮新增三项测试：

- `completed_edit_survives_disconnect_before_checkpoint_blob_acknowledgement`：成功卡片已发送、KV 未确认；模型下一次调用仍被确认屏障阻止，重开 SQLite 后恢复完整文件状态且无重复执行。
- `completed_edit_survives_disconnect_while_another_tool_is_pending`：同批 Write 成功，另一 Read 保持挂起；立即断线后仍恢复成功编辑。两项测试都先在恢复等待文件 blob 确认时取消，要求 5 秒内结束且不调用模型；随后重新恢复，并再做一次省略检查点的续轮，确认卡片不重复。
- `upgrade_preserves_calls_and_only_recovers_committed_edits_on_the_selected_branch`：从 17 号迁移升级，保留原工具轮次；完整字段往返及重开；未提交记录、回退到父检查点及另一分支均不带入编辑；验证唯一键、外键、非空字段和删除行为。

定向最终验证：服务端库 **520 通过、0 失败、51 忽略**；`tool_presentation` **42 通过**；`checkpoint_recovery` **4 通过**；`issue172_repro` **4 通过**；另有桌面库 **3 通过**、搜索相关库 **42 通过**。合计 615 项测试通过、0 失败、51 忽略。定向 Clippy `-D warnings`、格式检查和 `git diff --check` 通过。此前全工作区测试被主动中止，未完整跑完；没有充分证据归因于旧测试进程阻塞，因此不把它写成最终全量通过。

2026-12-11 补齐最终全量：在包含最终恢复修复的 `1d9423a6` 上执行带 `--locked` 的下列工作区检查，测试进程退出码 0；67 个结果汇总共 **1112 通过、0 失败、51 忽略**（包含零测试的二进制及文档测试结果）。全工作区/all-targets Clippy `-D warnings`、格式及差异检查通过。日志为 `/tmp/issues-audit-workspace.log` 与 `/tmp/issues-audit-clippy.log`；测试期间只有证据文档修改，生产代码与测试未变。本次结果取代此前未完成全量的验证缺口，但不扩大原生 UI 或真实供应商验收范围。

```sh
cargo test --workspace --config 'profile.dev.package.sqlx-macros.strip="none"'
cargo clippy --workspace --all-targets --config 'profile.dev.package.sqlx-macros.strip="none"' -- -D warnings
cargo fmt --all -- --check
git diff --check
```

候选恢复逻辑的额外失败已补修：目录统计 map 导致多建 turn；恢复等待 KV 时取消超过 5 秒仍未结束。两者都有失败断言，取消及连接替换信号现与恢复并行等待。

首次工作区检查因迁移版本期望仍到 17 而失败，已将版本断言更新到 18；新迁移不修改任何已应用 SQL 文件或校验和。

## 验收边界

- 测试使用真实服务端传输、Protobuf、SQLite、Run 和检查点流程；Provider、文件执行器和 KV 确认均为模拟。没有真实 Cursor UI、实际磁盘写入或 Undo/Restore Checkpoint 验收。
- 覆盖的是工具成功结果已被 BYOK 接收并提交的断线窗口。客户端实际写盘后、成功回包尚未送达 BYOK 的窗口没有确认信息，不能保证恢复或避免重试。
- 不覆盖 Shell/MCP 等任意外部文件变化，亦不补造首次删除时缺失的原文；此前 #296/#464 的边界继续保留。
- 新记录只保证升级后处理的编辑；历史数据库中从未保存的完整快照无法追溯补回。
- #172 原生停止/继续、真实供应商异常、客户端崩溃和显式旧检查点的产品行为仍待原环境验收。清单主表仍为 13 已完成、48 部分完成、39 未完成，另有 6 项补充。
