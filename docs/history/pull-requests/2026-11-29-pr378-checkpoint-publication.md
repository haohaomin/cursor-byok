# PR #378 / Issue #373：自动压缩检查点发布时序

2026-11-29，在 fork `1dfc34b453e27d763183ce5aef50a3a12ced53b1` 上复现并选择性修复：自动压缩成功后，下一次模型调用若立即失败，Cursor 没有收到包含摘要的检查点。本轮不将上游 PR #378 或 Issue #373 整体标为已解决。

来源：[上游 PR #378](https://github.com/leookun/cursor-byok/pull/378)，固定 head `1b29c79f1baac8295141f7e96e429b803980d2a1`，查询仍 OPEN，无 reviews/comments/checks。原补丁基于旧 `cursor/session.rs` 架构，不能直接应用。工作分支为 `codex/compaction-checkpoint-publish`。

修复提交：`83b0e6a`；[fork PR #71](https://github.com/haohaomin/cursor-byok/pull/71) 已合入 main（`ec4520f9b9e633a33e376161a715491f189b3fb3`）。最终 head `5b818dc` 的分支/PR CI 四平台均通过；Codex 对代码提交 `83b0e6a` 无发现，其后的提交只有文档。主线 CI 和自动发布均通过；v1.2.18 已发布，20 个资产、7 份签名和三个更新清单已实际下载核验，见 [发布记录](../releases.md)。

## 复现与修复

旧回归让压缩后的模型先输出部分进度，再返回 401。保存部分进度会顺带发布新的检查点，因此掩盖了自动压缩本身未发布的问题。新增“无任何输出直接返回 401”的变体后，客户端最后收到的 `self_summary_count` 仍是 0，预期为 1；旧用例增加时序断言后同样失败。

```text
自动压缩（同一个 Run）
  → run/engine/compaction.rs：完整摘要成功，替换 SQLite checkpoint
  → cursor/checkpoint/worker.rs：构建摘要检查点并同步 blob
  → cursor/conversation/output.rs：发布 ConversationCheckpointUpdate【本次补齐】
  → 完成提交屏障 → SummaryCompleted → 下一次模型调用
  → 401：结束当前 Run
恢复（新的运行层实例 / 新 Run）
  → ResumeAction 携带已发布检查点
  → 保留摘要、当前请求及已输出进度
  → 正常续答，不重放完整旧历史
```

自动压缩在解除提交屏障前发布检查点；发布失败则向屏障传递错误并终止输出。手动压缩仍在最终结束流程发布，保留既有三次检查点发送约定。没有增加兼容层、数据库迁移或摘要兜底。

```text
server/
├── src/cursor/conversation/output.rs  # 1303 行；Run 事件到 Cursor 输出及检查点发布
└── tests/
    ├── compaction.rs                 # 1086 行；压缩协议夹具及通用回归
    └── compaction/recovery.rs        # 315 行；压缩失败、重试和恢复回归
```

行数为本轮实测物理行数，包含注释、空行和文件内测试，不包含生成文件。没有移动、拆分或删除模块。

## #378 各项提案与当前主线的关系

| 提案 | 当前判断 |
| --- | --- |
| 自动压缩检查点先发布再继续模型 | 本次复现缺口并选择性采用修复 |
| 压缩后 token 重算 | `checkpoint/summary.rs` 已从投影后的历史重算 |
| Resume 边界检查、同一 Run 多次压缩 | 当前 `run/engine.rs` 每次模型循环前检查，已有相关回归 |
| 保留最新 request context | 当前 `run/compaction.rs::partition` 已实现 |
| 固定 30 秒超时、摘要输出降至 2048 | 不采用旧参数；当前已提供每批 30–3600 秒设置和受模型/窗口约束的摘要输出设置 |
| 失败后以末尾摘录替换完整历史 | 不采用；#444 已移除此路径，失败保留原历史，避免遗忘早期任务 |
| 跨 Run 旧 usage anchor、普通模型调用的输出空间预留 | 本次未修改；仍需针对持久化调用记录和实际预算分别复核，不能用本轮 FakeProvider 结果宣称全部覆盖 |

2026-11-06 历史记录中的“已有压缩发布屏障”和“本地回退摘要”不应直接用作当前完成结论：本轮证明屏障原先只等构建，不等自动压缩检查点发布；回退摘要后来已被 #444 移除。

## 验证与边界

- 修复前：恢复组 2 项通过、2 项失败。立即失败变体 `self_summary_count` 为 0；原有部分输出变体未在 SummaryCompleted 前发布检查点。
- 修复后：恢复组 4 项通过。两种失败路径均验证摘要检查点先于完成事件、恢复历史以失败请求为完整结构前缀、PromptSpec 不变、只有一个 request context、摘要保留及旧全文不恢复。
- 全工作区 `cargo test --locked --workspace`：49 个 suite，719 通过、0 失败、14 忽略；其中 compaction 23、prefix_stability 13、checkpoint_recovery 4、中断 24 项通过。
- 工作区全部目标 Clippy `-D warnings`、`cargo fmt --all -- --check` 和 `git diff --check` 通过。Rust 命令沿用本机 SQLx 参数 `--config 'profile.dev.package.sqlx-macros.strip="none"'` 和共享 target，未改发布配置。

这些是 FakeProvider、Cursor 协议和临时 SQLite 验证；新的运行层实例仍使用同一临时数据库，不是操作系统进程重启测试。未进行真实 Cursor UI 或真实供应商验收；未运行 20 分钟任务，未修改正式 Cursor 安装。

跨 Run 用量问题已在后续独立复现并修复，见 [用量记录](2026-11-29-pr378-context-usage.md)；该后续修复不包含于 v1.2.18。
