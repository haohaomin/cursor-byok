# Responses WebSocket

在 OpenAI API 模型或渠道中选择 **Responses API**，将服务器地址填写为支持该协议的 `wss://` 地址，例如 `wss://api.openai.com`。系统会追加 `/v1/responses`；使用完整请求地址时，填写 `wss://api.openai.com/v1/responses` 并勾选“使用完整请求地址”。密钥仍填写在 API Key 字段。

| 配置 | 请求方式 |
| --- | --- |
| `https://` / `http://` | 原有 HTTP + SSE |
| `wss://` / `ws://`，Responses API | WebSocket；`ws://` 可用于本机测试服务 |
| WebSocket 地址配 Chat Completions 或 Anthropic | 保存时报配置错误 |

外部 `/byok/v1/responses` 和 Chat Completions HTTP 接口通过现有模型适配层调用此类模型，支持文本、工具和普通流式响应；它们不提供入站 WebSocket 或跨 HTTP 请求的响应 ID 链，也不承诺透传供应商扩展字段。显式请求 `previous_response_id`、`conversation` 或后台生成会返回配置错误，应提交完整输入。

供应商必须实现 Responses WebSocket，仅支持 HTTP Responses 的接口不能通过改 URL 获得该功能。连接失败会显示错误，不自动切换到 HTTP。

v1.2.61 起，Codex 插件另提供 **OpenAI Codex (WebSocket)**。在插件页同步现有 ChatGPT 账号的模型后，选择名称带 **(WebSocket)** 的模型即可；原有 Codex 模型继续使用 HTTP/SSE，两组模型共用已有账号、额度和刷新逻辑。WebSocket 模型目录仍通过 HTTPS 获取，上游模型 ID 不变。此能力的合入与发布状态见[插件实现记录](history/pull-requests/2026-12-04-pr193-plugin-websocket.md)。

同一个 Run（一次 Agent 执行）内的工具轮次复用连接，收到完整响应后按已确认的响应 ID 续传新增输入。新 Run、取消或异常结束后不沿用旧连接状态；凭据或代理变更在下一次模型调用获取连接时生效，不中断已经发出的请求。上下文压缩、历史或模型配置变化时发送完整输入，数据库中的历史和检查点保持完整。

插件连接还按插件、Provider 和账号隔离，只允许访问清单声明的 WSS 主机。宿主收到终态后，仍须等插件解析成功确认，才允许下一次调用复用连接；没有终态、解析失败、调用被丢弃或取消时关闭该连接。明确返回 `response.incomplete` 时可复用连接，但清除续传状态，下一次调用发送完整历史。不会通过关闭证书验证、追加权限或重放不明状态的请求来恢复连接。

只有服务端明确返回 `previous_response_not_found`，且尚未开始生成本轮响应时，才在原连接上重发一次完整上下文；普通断线不会触发该重发。请求仍受总超时和现有模型输出空闲超时约束，WebSocket 心跳不算模型输出。

“获取模型”和“目录测速”使用对应的 HTTPS/HTTP 模型目录，不通过 WebSocket 调用模型。代理、API Key、自定义请求头、输出上限、元数据和 Fast 参数仍按既有配置生效；WebSocket 本身不承诺特定速度提升。

本实现遵循 [OpenAI WebSocket 模式](https://developers.openai.com/api/docs/guides/websocket-mode) 的响应创建和增量续传协议。当前已通过本地 WebSocket、代理/TLS 和浏览器隔离验证；真实供应商、Cursor 及性能收益尚未验收。合入与发布状态见[工作状态](work-status.md)。
