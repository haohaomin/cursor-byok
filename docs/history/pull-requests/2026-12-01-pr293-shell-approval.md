# PR #293：Shell 审批等待与完成边界

2026-12-01，fork 基线 `54f6e3c4f1893f153c97641cc0942559a7b89a07`。结论：**当前 Rust 链路未复现旧 Go 版本的审批计时问题，不采用原补丁；新增六项协议回归，不修改生产行为。真实 Cursor 审批仍待验收。**

## 来源与版本边界

[上游 PR #293](https://github.com/leookun/cursor-byok/pull/293) 已关闭、未合并。GitHub API 当前返回的 head 为 `b7da7cc0c1243022095d253ec8344141cf957caa`，但该提交 API 返回 422，PR diff 接口返回 406；不能将它当成已取得的补丁。

实际 `refs/pull/293/head` 仍为 `e3f26f8fec05dbd40153494783aa261d9016d823`，与既有清单一致。本次只审查此可取得的固定 Git ref：相对基线 `988ba63d40f5f77d8efe6f7e360e476a19e8f39e` 的合并基点，4 文件、+484/-1，均在已移除的 Go `internal/backend/`。两个来源的 head 不一致已保留在证据中，不混用 CI 或结论。当前 reviews/comments 为空。

原方案给旧 `PendingExec` 增加等待审批/运行状态，在 Start、Stdout、Stderr 后才调度恢复。源码还使用请求发出时的 `OpenedAt` 计算运行截止时间；仅凭该补丁不能证明长时间审批后仍得到完整运行窗口。本次没有运行旧 Go 测试，不将这一静态观察表述为候选实测失败。

## 当前执行链

```text
模型产生 Shell
  → run/tool_round.rs：保存待完成轮次，等待客户端结果或取消
  → cursor/tools/codec/request.rs：把前台时限交给 Cursor；skip_approval=false
  → Cursor 审批/执行（本测试以合成消息代替）
  → cursor/tools/codec/response.rs：接收 Start/输出/终态
  → conversation/runtime.rs：路由结果、明确关闭或取消
  → 保存工具结果与检查点 → 继续模型 → 完成卡片/输出
```

当前服务端没有按 Shell 请求发出时间启动的前台恢复计时器；Start 和输出不会自行完成工具。明确的 `ExecClientStreamClose` 会产生错误结果，取消会发 Abort；这两者不能与“审批窗口仍保持打开、尚未返回结果”混为一谈。不为已消失的计时器加入新的审批状态或恢复层。

## 回归及结果

`server/tests/tool_presentation/shell_approval.rs` 通过真实 Rust transport/conversation/run、临时 SQLite 和 FakeProvider，合成客户端响应。未启动 Shell 进程，也未点击 Cursor 审批弹窗。下发 `block_until_ms=1000`，保持无终态至少 3 秒，超过旧补丁的 1 秒前台时限加 1.5 秒宽限。

| 场景 | 验证结果 |
| --- | --- |
| 未 Start 等待 3 秒，再 Start/输出后等待 3 秒，最后 Exit | 两段等待均无完成卡片、Abort、合成结果或模型继续；Exit 后结果仅保存一次，重复 Exit 被忽略 |
| 等待 3 秒后 Rejected，无 Start | 保存拒绝错误，模型继续一次，不重发命令 |
| 等待 3 秒后 Cancel | 向该 Exec 发一次 Abort，模型不继续，保存一次错误结果 |
| 无 Start、等待后明确关闭 Exec | 返回一次明确断流错误，不当作成功或永久等待 |
| Start/输出后明确关闭 Exec | 返回一次明确断流错误，不重发命令 |
| 没有 Start、仅输出，等待后 Backgrounded | 输出不自动完成；收到明确后台确认后才继续 |

每项验证工具请求不重复、终态卡片一次、持久化结果一次；正常继续的模型历史保持原请求前缀。六项新增测试全部通过；工具呈现 31、工具轮次 22、transport 生命周期 2，共 **55 passed / 0 failed / 0 ignored**。该测试目标的 Clippy `-D warnings`、全仓格式检查通过。没有重跑全工作区，也没有将此结果当作跨平台或真实 UI 验收。

```sh
CARGO_TARGET_DIR=/Users/renhao/works/cursor-byok/target \
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  -p cursor-server --test tool_presentation --test tool_round --test cursor_transport_lifecycle
```

## 与 Issue #155 的关系

本次补齐当前服务端审批等待、取消和断流的协议检查。#155 继续保持“完成一半”：真实逐次审批、压缩期间后台完成、当前 Cursor 的自动通知链仍不能由这些测试替代；按用户要求不执行 20 分钟任务。未修改正式安装、代理配置或凭据。

状态与日志哈希见 [结构化证据](2026-12-01-pr293-shell-approval-evidence.json)。

交付：[PR #86](https://github.com/haohaomin/cursor-byok/pull/86) 已合入 main（`22b8135`），head `2ea5888` 的分支/PR CI 全部通过，Codex 审查无发现，Sourcery 额度跳过。PR CI 的 Linux 工作区 785 passed / 31 ignored，三平台插件专项各 72 passed；这些是新增协议回归后的结果，不回写为此前 v1.2.31 的测试数量。主线 CI `46464790792` 全部通过（48 个 suite、785 passed / 31 ignored），已随 v1.2.32 发布并完成 20 项资产、7 份签名与三个更新清单核验。此测试与文档提交不包含于 v1.2.31，也未修改应用运行行为。
