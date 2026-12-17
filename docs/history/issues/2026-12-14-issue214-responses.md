# #214 和 #102 的 Responses 工具调用与结束状态

2026-12-14，开发分支 `codex/issue318-status`，基线 `111231ca`。已独立复现并修复一种待办提前停止。中转只在 `response.completed.response.output` 给出第二次 TodoWrite 时，服务端原先漏掉该调用，把这轮记成正常结束。模型没有发出工具调用时，仍允许正常结束，不因存在待办而强制续跑。

[上游 #214](https://github.com/leookun/cursor-byok/issues/214) 仍开放。原帖指向 opencode-mimo-v2.5，正文与两条评论没有说明使用 Chat 还是 Responses，缺少停止前的原始响应。此前 [gpt-6 High 实机验证](2026-10-14-issue214-check.md)正常完成。[上游 #102](https://github.com/leookun/cursor-byok/issues/102) 仍开放，报告旧历史的 `id` 与 `call_id` 混用，见[历史核查](2026-11-24-issue102-check.md)。本次验证了从最终帧补出的调用也保留正确配对，没有重现旧数据库故障。两项保留未完成。

## 独立服务实测

[复跑脚本](reproductions/issue214_379_todos.py)中的 Responses 部分使用三组独立的临时 HOME、SQLite 和回环端口，按真实协议发送 BidiAppend，读取 RunSSE 的 Connect 帧并回传 KV 应答。供应商为模拟 Responses HTTP 服务。首轮先发送工具项再附相同的最终快照，创建一项已完成、一项待处理的清单。第二轮先输出一段文字，前两组只改变最终快照里是否带有更新待办的工具调用。第三组在第二次调用的参数尚未传完时返回长度截断。

| 场景 | 数据库内模型结束原因 | 保存成功的 TodoWrite | 最后一张待办卡 | 最终回答 |
| --- | --- | --- | --- | --- |
| 修复前，第二轮仅最终快照含工具 | tool_use → stop | call_1 | 1/2 | 缺失 |
| 修复后，相同输入 | tool_use → tool_use → stop | call_1、call_2 | 2/2 | 第三轮收到 |
| 修复后，第二轮仅正常文字 | tool_use → stop | call_1 | 1/2 | 保留第二轮文字，无额外调用 |
| 修复后，第二轮工具参数被截断 | tool_use → length | call_1 | 1/2 | 返回错误，不发 TurnEnded，不重试 |

首次复现与修复后第一次复测记录的 Run 耗时分别为 378 ms 和 624 ms，均为本机夹具单次运行，均显示 completed。由此可见只看 Run 状态不足以判断任务是否完整。脚本另检查每次出站请求保留完整消息前缀，每个调用 ID 各有一次函数调用和一次结果。前两组各收到一次 TurnEnded 和一个正常结束帧。第三组 Run 为 failed，错误类型为 provider，返回 `model stopped before completing the response`，没有 TurnEnded。每组退出后确认两个端口均关闭。不使用正式数据库、Cursor 会话或真实模型账号。

## 实现与验证边界

```text
server/src/
├── provider/openai_responses.rs        # 内置 HTTP 和 WebSocket 共用的帧解码与工具参数补齐
├── plugin/sdk/protocol/
│   └── openai_responses.ts             # 插件的逐项文本、工具和推理回放
└── api/byok/
    ├── output.rs                       # 对外协议转换时按事件顺序记录输出项
    └── output/responses.rs             # 用同一位置生成 Responses 增量与最终输出
```

- 两个解码器按输出位置关联已收到的调用。补齐缺少的参数后缀，参数先于名称和 ID 到达时等待调用信息。已结束的调用不会重复发出。若名称、ID 或最终参数冲突则报错，WebSocket 不确认成功。工具状态不完整时等待结束原因，禁止把残缺项当作正常完成。
- [HTTP 与检查点测试](../../../server/tests/responses_tool_history.rs)覆盖仅有最终快照、部分参数、迟到的调用信息及多个输出项。通过 SQLite 重开、Cursor 检查点编解码并抓取下一轮 HTTP 请求，验证 `function_call.call_id` 与 `function_call_output.call_id` 配对。没有把供应商的工具项 ID 写作调用 ID。
- [WebSocket 回归](../../../server/tests/responses_websocket/recovery.rs)覆盖冲突后丢弃连接和截断结束。[插件测试](../../../server/plugins/build-in/codex-auth/websocket_test.ts)使用模拟传输，覆盖 HTTP 与 WebSocket 的混合输出、推理记录、冲突帧和截断。
- 对外 `/byok/v1/responses` 的协议转换路径也存在独立问题。修复前，工具索引 7、2 与两段文字交错后，四项被并为三项。达到输出上限时，流式和非流式都报告完成。现在工具和文字有各自的输出位置，终止帧与最终数组相符。长度截断报告 `incomplete` 和 `max_output_tokens`，流式发出 `response.incomplete`。见 [OpenAI 流式事件规范](https://developers.openai.com/api/reference/resources/responses/streaming-events)和[网关测试](../../../server/tests/external_api/responses_output.rs)。原生透传路径未改动。

Rust 全工作区覆盖 64 个目标，1,359 项通过，0 失败、0 忽略。逐项对照上轮 1,352 项无缺失，新增 7 项。全工作区 Clippy 严格检查和格式检查通过。五个内置插件类型检查通过，Deno 测试共 199 项通过。

## 复跑

使用项目构建所需的 Rust 工具链、Deno 2.9.6、Python 3 和 protoc。若 protoc 不在 PATH，可用 `PROTOC` 指定二进制，`PROTOC_INCLUDE` 指定含 google/protobuf 的 include 目录。脚本使用项目根目录的调试二进制，同时运行三组 Responses 和五组 Chat 对照。最后一组会等待协议错误的八次重试。

```sh
cargo test --offline --locked -p cursor-server --test responses_tool_history --test responses_websocket snapshot
cargo test --offline --locked -p cursor-server --test external_api responses_output::
deno test --cached-only --no-lock --config server/plugins/build-in/codex-auth/deno.json server/plugins/build-in/codex-auth/websocket_test.ts
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 docs/history/issues/reproductions/issue214_379_todos.py
```
