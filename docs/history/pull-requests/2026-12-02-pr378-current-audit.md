# PR #378：当前主线覆盖范围复核

2026-12-02，在 main `13e325e7f112126c10356bd77dfb79c85475d214` 上复核上游 [PR #378](https://github.com/leookun/cursor-byok/pull/378)。来源 head 仍为 `1b29c79f1baac8295141f7e96e429b803980d2a1`，OPEN、非 draft、CONFLICTING，没有评论、reviews 或 checks。

结论：代码采用范围已评估完毕，不再重复合入原补丁。本 fork 的检查点发布、跨 Run 用量和普通调用输出预算已分别通过 PR #71/#72/#73 修复并发布；其余可采用行为已在当前架构中实现。固定参数及有损摘录兜底不采用。Issue #373 仍保留真实 Cursor/供应商验收项，不能据此标记完整解决。

## 当前执行链

```text
server/
├── src/cursor/conversation/        # 接收 Cursor 动作，拥有当前会话与输出状态
│   └── output.rs                  # 发布摘要检查点后，才完成提交屏障
├── src/run/
│   ├── engine.rs                  # 同一 Run 的模型/工具循环；Start、Resume 都进入预检
│   ├── compaction.rs              # 输入预算、用量前缀校验、最新请求上下文保留
│   └── engine/compaction.rs        # 有界分批摘要；全部成功才替换历史
├── src/provider/output_limit.rs   # 调用前解析模型的有效输出上限
├── src/model/context_usage.rs     # 模型、提示词、历史前缀的用量指纹
├── src/store/context_usage.rs     # SQLite 会话用量持久化，独立于调用统计
└── src/cursor/checkpoint/summary.rs # 构建摘要、历史归档与重估 token 数

Cursor Start / Resume
  → 保存当前输入、恢复待处理工具 → 解析模型选项
  → 每次模型循环：匹配用量前缀或重新估算 → 检查输入预算
  → 超预算：分批摘要 → 校验完整结果 → 替换 SQLite checkpoint
  → 构建并同步 blobs → 发布 Cursor checkpoint → 解除提交屏障
  → SummaryCompleted → 同一 Run 的下一次模型调用
  → 新工具结果使历史继续增长：再次预检，可再次压缩

摘要失败/超时 → 保留原历史并结束当前 Run，不提交局部摘要
模型在摘要后失败 → 新 Run 可从已发布的摘要 checkpoint 恢复
```

没有移动、拆分或新增生产模块。本轮仅更新审查记录和状态清单。

## 逐项处理结论

| 原提案 | 当前实现与采用状态 |
| --- | --- |
| 压缩检查点先发布，再继续模型 | PR #71 已修复，v1.2.18 已发布；立即失败和有部分输出后失败均有恢复回归 |
| 压缩后重算 token | `checkpoint/summary.rs` 根据投影后的完整新历史重算，35 项压缩集成中的对应断言通过 |
| Resume 也做预检 | `engine.rs` 每次模型边界统一检查；Start/Resume 共用预算单测通过 |
| 同一 Run 可多次自动压缩 | 已实现；`tool_round::one_run_can_auto_compact_again_after_more_tool_output` 验证两次大 Read 结果分别触发压缩并继续 |
| 不复用压缩前/摘要调用的陈旧用量 | PR #72 已修复，v1.2.20 已发布；真实 CallRecorder、临时 SQLite 重开后的 Start/Resume 回归通过 |
| 为普通模型输出预留空间 | PR #73 已修复，v1.2.21 已发布；当前采用窗口 10% 估算余量，再扣除已解析的输出上限。六组本地 HTTP/SSE 验证配置与请求一致 |
| `max(10000, output + 4096)` 固定预留与 `>=` 阈值 | 不照搬参数。当前保留随窗口缩放的余量，估算值超过可用输入预算才触发；压缩后的校验使用同一预算 |
| 摘要上限固定为 2048 | 不采用固定值；已发布的摘要设置同时受模型上限、上下文窗口及前一批摘要大小约束 |
| 固定 30 秒超时 | 不采用固定值；已发布设置默认 180 秒、范围 30–3600 秒，每批都有时限。30 秒超时和设置更新后允许 31 秒摘要的回归均通过 |
| 失败/超时后用最后 12000 字符兜底 | 明确不采用；该路径会丢失早期任务，#444 已移除。当前失败保留原历史，后续可重试 |
| 保留最新 request context | `compaction::partition` 已实现；普通上下文及 Agent Store 挂载上下文的压缩回归通过 |

自动预检可重复执行，不等于供应商拒绝分支无限重试：现有 `overflow_compacted` 仍限制每个 Run 的上下文溢出拒绝恢复为一次。该保护没有在本轮改变。

原补丁基于已删除的 `cursor/session.rs`、旧 revision API 和旧模型配置路径；`git apply --check` 返回 1。拒绝直接合入同时基于上述行为差异，不能仅用文本冲突作为采用结论。

## 本轮验证及范围

在同一生产代码基线执行，49 项通过、0 失败：

- `cargo test --test compaction`：35 项通过，含本地 HTTP/SSE、失败恢复、摘要输出上限、超时与历史保留。
- `cargo test --test tool_round one_run_can_auto_compact_again_after_more_tool_output`：1 项通过。
- `cargo test -p cursor-server --lib run::compaction::tests`：13 项通过，含 Start/Resume、输出预算、前缀匹配和压缩后预算校验。

三条命令均使用 `--locked`、本机 SQLx 参数 `--config 'profile.dev.package.sqlx-macros.strip="none"'` 和既有共享 target；没有修改构建配置。详见 [结构化证据](2026-12-02-pr378-current-audit-evidence.json)。

本轮没有生产代码或测试代码变更，不重复运行全工作区，也不新发安装包。GitHub 核对最新公开稳定版本为 v1.2.34，本 fork 开放 PR 为 0。测试使用 FakeProvider、协议夹具、临时 SQLite 和本地 HTTP/SSE；未执行真实 Cursor UI、真实供应商、操作系统进程崩溃或 #155 的 20 分钟测试。

后续只在出现新的失败复现或具备真实验收条件时重新打开这项代码调查。此前三次修复和发版证据分别见 [检查点](2026-11-29-pr378-checkpoint-publication.md)、[用量](2026-11-29-pr378-context-usage.md)、[输出预算](2026-11-29-pr378-output-budget-investigation.md)。
