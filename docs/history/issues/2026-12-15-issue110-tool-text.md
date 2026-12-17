# Issue #110 的正文标记与结构化调用

2026-12-15 复核[原帖及评论](https://github.com/leookun/cursor-byok/issues/110)。仍开放，唯一评论询问渠道，时间线未见关联 PR。[上次核查](2026-12-12-issue110-evidence-gap.md)少算了一张图。本次读到两张原图。

- [第一次输出](https://github.com/user-attachments/assets/a46c2f55-784f-4b75-b306-b55d383f29fa)出现 `<tool_call>`、多段 `minimax` 分隔符、待办状态和任务内容。
- [用户追问后](https://github.com/user-attachments/assets/95df73f7-2e41-4a07-a110-e09133087dee)重复出现分隔符和工具标记，中间列出多条文件路径，末尾有 `</tool_call>`。两张图都没有显示原始供应商事件。

## 可复现的部分

用本地 cursor-server、临时数据库和模拟 HTTP/SSE 分别传入含相似标记的普通文本与正式工具调用。文本使用合成路径。结构化对照先更新待办，再读取模拟文件，最后正常结束。没有请求真实 MiniMax 服务或执行原图里的内容。

| 入口 | 正文标记 | 结构化输入 |
| --- | --- | --- |
| Chat Completions | `delta.content` | `delta.tool_calls` |
| Responses | `output_text` | `function_call` |
| Anthropic Messages | `text_delta` | `tool_use` 与 `input_json_delta` |

六组回放全部符合预期。正文组只有一次模型请求，文本原样交付，结束原因为 `stop`，工具记录为零。结构化组都有三次模型请求，依次为 `tool_use → tool_use → stop`，各生成一张待办成功卡片、一次 Read 执行，最后的模型请求含读取结果。三种接口都通过 RunSSE 交付，并比对临时 SQLite 的运行状态和调用记录。可参考 [MiniMax 的 Anthropic 接口说明](https://platform.minimaxi.com/docs/api-reference/text-anthropic-api)和[流式工具参数格式](https://platform.claude.com/docs/en/build-with-claude/streaming)。

```sh
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue110_tool_text.py
```

[回放脚本](reproductions/issue110_tool_text.py)使用 protoc，路径可由 PROTOC、PROTOC_INCLUDE 指定。

## 仍需确认

截图只证明标记出现在可见正文。还需在失败调用详情中对照请求体的模型、工具声明与响应流的事件类型、结束原因，以及是否经过插件或中转。若上游只返回正文，当前行为能复现截图现象。若原响应确有结构化事件，则应按原始分帧重放。不能将任意正文中的工具示例直接执行。#110 保持未解决。
