# Responses 参数结束后仍可执行错误调用

关联 [#379](https://github.com/leookun/cursor-byok/issues/379)、[#102](https://github.com/leookun/cursor-byok/issues/102)、[#214](https://github.com/leookun/cursor-byok/issues/214) 和 [PR #421](https://github.com/leookun/cursor-byok/pull/421) 的输出项处理。原 PR 的文本修复已经发布。这次是从[工具首帧和输出项检查](2026-12-16-issue379-output.md)延伸出来的独立补修。没有取得原 Grok 失败请求。

## 失败路径

先用 TodoWrite 建立两项待办，再发送异常调用 `call_wrong`，准备让同一模型回合重试。在修复前，空结束帧、空帧另带冲突的 item_id、结束帧缺少参数字段、先结束参数再收到增量、先结束参数再收到加长的快照，五种都多了一张成功卡片。数据库也多一条已成功执行的 `call_wrong`。Rust 和插件的新回归都先失败。

[Responses 参数结束事件](https://github.com/openai/openai-python/blob/main/src/openai/types/responses/response_function_call_arguments_done_event.py)带有完整 arguments、item_id 和 output_index，不要求携带工具名称或 call_id。因此不能用是否已经开始向宿主交付调用来判断参数是否结束。

```text
server/
├── src/provider/openai_responses.rs              # Rust 跟踪各输出项的参数完成状态
├── src/plugin/sdk/protocol/openai_responses.ts   # 插件 HTTP 和 WebSocket 执行相同校验
├── tests/responses_tool_history.rs               # 错误不得返回可派发调用，重复结束不得重复追加
└── plugins/build-in/codex-auth/websocket_test.ts # 错误不得确认连接或发送成功结束事件
```

首帧仍可用空串占位。参数结束事件必须给出非空白的快照，结束后禁止非空增量及不同快照。完全相同的快照可重复，后续输出项仍可补充调用 ID 和名称，或省略已经给出的参数。无参数工具可显式传 `{}`。

## 验证

- [11 组回放](reproductions/issue379_arguments.py)全部通过。7 组异常均保持原输入重试，只有正确调用执行，模型历史和数据库没有错误调用。4 组合法顺序各自只执行一次。复跑[原有 15 组](reproductions/issue214_379_todos.py)通过。
- Rust Responses 历史和 WebSocket 41 项，插件 17 项通过。工作区 64 个目标、1,610 项 Rust 测试通过，较 1,607 项增加本项和 [#327 的两项](2026-12-17-issue327-late-pause.md)。无忽略，格式、严格 Clippy、文档测试通过。
- 仅使用本地回环和一次性 SQLite。没有在真实 xAI、MiMo 或 Cursor 界面验收，不改变原 Issue 完成状态。
