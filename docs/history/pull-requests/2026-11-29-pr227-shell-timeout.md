# PR #227：Shell 前台等待与错误信息复核

2026-11-29 核对 [上游 PR #227](https://github.com/leookun/cursor-byok/pull/227)，head `312cc559dd40ff5a64f3d5afbb5dba5eb9a93e06`。上游已于 2026-10-07 关闭，未合并。当前复核基线为 `ff36059464200eb8b7ad2489027a798c78ebf5f1`。

## 结论

不采用旧 Go 补丁。当前 Rust 实现的 30 秒是交给 Cursor 的前台等待时间，超时动作明确为转后台；它不等同于旧 forwarder 的服务端失败计时。错误已按类型保留具体内容并编码进 Cursor 的结构化错误。没有根据旧标题直接改成 120 秒，也没有复活已移除的 Go 路径。

## 实际改动与当前对应

| 上游改动 | 当前对应与处理 |
| --- | --- |
| Shell 默认前台等待 30 秒改 120 秒 | `tools/codec/request.rs` 保持默认 30 秒或调用者指定值，`TimeoutBehavior::Background`，独立 hard timeout 为 24 小时。`tools/runtime.rs` 登记 PendingExec 后等待客户端结果，没有旧 `foreground_deadline_exceeded` 恢复计时。无需移植数值改动。 |
| failStream 附加终止原因 | `conversation/output.rs` 将 RunFailure 转成具体错误；供应商错误同时写入 Connect message 和 `aiserver.v1.ErrorDetails`，协议错误/取消保留相应状态。 |
| OpenAI HTTP 总时限改为 90 秒 | 当前供应商 HTTP 使用宿主配置的 request timeout；该固定 90 秒变更不采用。 |
| 会话文件锁等待缩为 5 秒 | 当前使用 SQLite 持久化与 Run 管理，旧文件锁路径不存在。 |
| 禁用 HTTP/2，删除响应头超时 | 超出 Shell 修复范围，且与本 fork 已发布的 HTTP/2 流式转发方向冲突，不采用。 |

## 当前执行路径

```text
server/src/cursor/
├── tools/codec/request.rs                 # 编码前台等待与转后台策略
├── tools/runtime.rs                       # 保存等待客户端回包的 Exec 状态
├── tools/tool_call_result/exec/output.rs   # 保留后台身份、超时、拒绝和进程错误
└── conversation/output.rs                 # 向 Cursor 输出结构化终止错误

Shell 请求 → Cursor 执行
  → Backgrounded：保留 shell_id/pid/终端目录，释放当前工具等待
  → Exit/Rejected/Timeout/SpawnError：保存对应结果并交给模型
  → Exec 流无结果关闭：明确工具错误，不伪造成功
模型最终失败 → Connect 终止帧 + 具体供应商/协议错误
```

## 验证与边界

当前基线运行既有 `tool_round`、`tool_presentation`、`error_lifecycle`：分别 22、25、9 项，合计 56 passed / 0 failed / 0 ignored。覆盖后台确认释放本轮、执行流异常关闭、成功/失败/拒绝卡片顺序、取消和供应商结构化错误。

这是当前 Rust 协议和状态链的隔离回归，不代表上游原作者环境或真实 Cursor UI 复测；未运行长任务，也未测试 #155 的 20 分钟场景。当前没有新增可复现缺口，因此没有生产代码改动。

[结构化证据](2026-11-29-pr227-shell-timeout-evidence.json)。
