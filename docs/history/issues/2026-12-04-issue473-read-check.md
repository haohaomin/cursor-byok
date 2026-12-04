# Issue #473：内置 Read 工具不可用的复核

日期：2026-12-04。检查提交：`1e189d7ac4215ed3521ced64d18588d98463ff7e`（v1.2.51）。

**当前合成协议回归未复现 Read 不可用。原报告没有工具请求或错误响应，无法确认根因；本次不改生产代码，不标记修复完成。**

[上游 #473](https://github.com/leookun/cursor-byok/issues/473) 为 OPEN，没有评论。唯一截图只显示模型称「内置读文件工具暂时不可用」并改用 Shell，未展示实际工具调用、失败原因、路径、模型或软件版本。模型对工具状态的描述不能替代调用记录。

当前代码路径为：

```text
各模式工具目录中的 Read
  → 模型生成 Read(path, offset, limit)
  → cursor/tools/codec/request.rs 编码 ReadArgs
  → Cursor 执行并回传 ReadResult
  → cursor/tools/tool_call_result/exec/render.rs 映射结果卡片
  → 工具结果进入模型历史，触发下一轮模型调用
```

现有实现区分成功、一般错误、拒绝、文件不存在、权限不足和无效文件。文件由 Cursor 读取，不能用 BYOK 服务器本地文件是否存在判断客户端路径。

在上述提交实际重跑两项现有回归，均通过：

- `every_prompt_mode_loads_the_captured_tool_set`：核对当前各模式的工具目录。
- `provider_tool_use_waits_for_client_result_then_calls_provider_again`：FakeProvider 发出 Read，经过真实 Transport/KV/工具编码，合成客户端回传文件内容，再产生下一次模型调用及原生类型结果。

这两项只证明当前目录和服务端合成链路，不证明真实 Cursor 文件读取、原模型是否发出了 Read，或原截图环境可用。没有执行真实供应商测试。输入与日志摘要见[结构化证据](2026-12-04-issue473-read-evidence.json)。

后续复现需要同一次请求的模型/模式、Read 参数、Cursor 的 `ReadResult` 或错误卡片，以及 Cursor/BYOK 版本。若模型根本没有调用 Read，应先检查其实际工具列表；若已调用，则按文件不存在、权限拒绝或协议错误分别定位。保留待补证据状态，不凭截图增加工具兼容路径或强制改用 Shell。
