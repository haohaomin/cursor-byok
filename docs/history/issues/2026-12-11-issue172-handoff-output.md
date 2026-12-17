# #172 / #244：跨连接交接保留已输出内容

基线 `2f6fd901`，隔离 worktree `codex/issue318-status`。本轮新增两条行为回归，未修改生产代码。

## 待核验窗口与结果

替换连接会取消旧 Run 并停止其输出处理器。旧连接不再确认检查点时，已送达客户端的文字或成功工具结果是否能供新连接恢复，不能仅从普通取消测试推断。

使用临时 SQLite、FakeProvider、真实 TransportRegistry 和 Cursor protobuf 流，覆盖：

1. Read 成功提交后，下一次模型调用输出标记并保持流打开；客户端收到 TextDelta 后启动另一个连接的 Resume。
2. Read 成功提交后，下一次模型调用输出标记并发出另一条 Read；客户端收到第二条执行请求后启动替换连接，不返回第二条工具结果。

两个场景都在替换后停止确认旧连接的消息。新连接须在超时内完成，不能等待旧客户端确认；随后停止 registry、重开 SQLite，再以新的 Run 恢复一次。

当前结果均通过，未复现新缺陷：

- 新连接模型历史保留上一请求的精确结构前缀，系统指令相同。
- 已完成文字、成功 Read 结果和交接前文字各出现一次；成功工具未重执行。
- 第二个场景仅等待中的 Read 标为取消，先前成功结果仍为成功。
- 重开数据库的消息与关闭前完全相同；再次 Resume 保留前缀与内容，工具不重执行。

两个 Read 分属相邻模型调用；本轮不将其描述为同批工具的完成顺序测试。

## 执行路径

```text
server/
├── src/cursor/conversation/registry.rs      # 预留新连接所有权，取消并等待旧 Run 完成
├── src/run/handle.rs                       # 同步取消 token 并提交 Cancel 命令
├── src/run/interruption.rs                 # 保存文字或结算取消工具，再尝试发布检查点
└── tests/issue172_repro/handoff.rs          # 无旧连接确认的交接及 SQLite 重开回归
```

取消命令或模型周期的取消结果会进入既有保存路径，先完成 SQLite 写入，再尝试向可能已经关闭的输出通道发布检查点。新连接等待前一代完成再编译，使用持久化后的历史；本测试验证了该组合路径，不是为通道关闭分支新增兜底。

## 验证与边界

- 新增专项：2 通过、0 失败。
- `checkpoint_recovery` 4 项、`issue172_repro` 12 项、`prefix_stability` 13 项、`user_hook_context` 39 项：合计 **68 通过、0 失败**。
- 定向 Clippy（`--test issue172_repro -- -D warnings`）、格式与差异检查通过。本轮没有生产代码修改，不重复上一轮服务端全量。

命令采用既有 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk` 及 `--config 'profile.dev.package.sqlx-macros.strip="none"'`。临时日志：`/tmp/issue172-handoff-after.log`、`/tmp/issue172-handoff-related.log`、`/tmp/issue172-handoff-clippy.log`。

FakeProvider 不代表外部供应商；合成协议客户端不代表真实 Cursor UI。显式旧检查点、进程强杀、真实网络重连仍未由本轮验证。#172 / #244 均保持部分完成，主表 13 已完成 / 49 部分完成 / 38 未完成不变。仅本地测试与证据，未推送、触发 Actions 或发布。
