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

## 2026-12-14 受控复现读取行范围错误

读取四行文本的第 2 至 3 行时，客户端若返回完整文本，旧实现会把四行全部交给模型。客户端若已截取，旧卡片会把结束行标为 4。请求从第 5 行开始时也会错误地把全文返回。与 [#192 编辑排查](2026-12-04-issue192-tool-choice-check.md)共同验证了隐藏读取只返回部分内容时的写入风险。

```text
server/src/cursor/tools/
├── codec/request.rs                  校验行号、正整数行数和协议取值范围
├── codec/render.rs                   保留可表示的请求参数
├── tool_call_result/exec/read.rs     按 range_applied 决定是否截取并构造卡片
├── tool_call_result/exec/output.rs   从同一读取结果构造模型文本或错误
└── edit.rs                           部分或截断的读取不能作为编辑基线
```

[隔离函数对照](reproductions/issue473_read_range.mjs)校验本机 Cursor 3.34.8 执行器模块哈希并运行行号计算函数，九组通过。正数从 1 开始，负数从末尾倒数，结束行计入范围。超出末尾时返回工具错误。已截取的文本直接使用，未截取的文本才按行切片。

[工具与写入保护](../../../server/tests/write_guard.rs)首次新增三项均失败。修复后错误生命周期、工具卡片、续答和写入保护合计 91 项通过。增加参数范围检查后的写入保护专项 9 项通过。未启动原生 Cursor 或调用真实供应商，原帖中模型为什么声称工具不可用仍无调用记录。

2026-12-14 [后续验证](2026-12-14-issue473-output.md)补修客户端截断误报成功、空文件和空白行的区别。四组原生函数对照和两组本机模拟供应商验证通过，尚缺原帖请求。
