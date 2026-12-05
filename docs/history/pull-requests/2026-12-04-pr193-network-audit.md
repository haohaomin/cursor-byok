# PR #193：旧网络组合补丁不直接采用

日期：2026-12-04。来源 [上游 PR #193](https://github.com/leookun/cursor-byok/pull/193)，固定 head `3e5e035043bb8b04393c10a8f93ad82e687214cf`，作者 drvcode-code，29 文件。查询时 OPEN、非草稿，无评论/review/可见 CI；作者自报的 Go build 不属于本轮验证。

后续更新：下表保留初审时的实现状态。原生 Responses WebSocket 已由本 fork PR #122 独立实现并合入，最新验证和交付见[续修记录](2026-12-04-pr193-responses-websocket.md)；Codex 插件 WebSocket 已由 PR #124 合入并随 v1.2.61 发布，见[插件续修](2026-12-04-pr193-plugin-websocket.md)。MCP 网关已由 PR #125 独立实现、合入并随 v1.2.62 发布核验，见[网关实现](2026-12-05-pr193-mcp-gateway.md)；原组件 Origin/Host 缺口的失败证据保留在[隔离复核](2026-12-05-pr193-mcp-audit.md)。

本轮原函数隔离探针 1 通过、2 失败：IPv4 对照通过；`[::1]:8080` 被错误识别为非回环；普通 Responses 帧转换删除 `max_output_tokens` 和 metadata。仅运行提取后的纯函数与 Go 标准库，没有网络/账号请求。

当前 Rust 生产代理另完成两项隔离网络探针，每项分别覆盖 IPv4 和 IPv6：HTTP 两段响应在完成前即可读取，CONNECT 可双向传递原始字节。使用 macOS 临时端口和内存 CA，没有安装系统证书；CONNECT 探针不是 TLS 证书握手验收，也不是 MCP JSON-RPC 业务验收。临时测试注入运行后，原测试源文件已逐字节还原。

当前四个目标分别处理：

| 目标 | 当前实现和采用决定 |
| --- | --- |
| Responses WebSocket | 当前无此传输。HTTP/SSE Fast 参数不等价于 WS，也不能证明作者所说 1.5x。原补丁无区分地删除普通 API 参数、强制 Codex 身份，不能采用；后续须按官方协议、模型/凭据能力单独设计。 |
| MCP hub | 当前有客户端执行的动态 MCP 和 GetMcpTools/CallMcpTool，但没有独立聚合端点/管理页。原补丁关闭 localhost protection；不直接移植，先明确认证、Origin/Host 检查、后端身份、取消与会话隔离。 |
| 回环放行 | 当前 Rust 只拦截 Cursor 域名，其他主机不改写至后端；无旧 Go goproxy 路径。IPv6 原函数存在已复现错误，不移植。本机 IPv4/IPv6 HTTP 流与 CONNECT 隔离探针通过；真实 Cursor/MCP 业务未验收。 |
| 统计抗崩溃 | 当前 SQLite WAL + FULL，与旧 usage.json 不同。不移植损坏文件当作空统计的恢复逻辑，不声称做过断电验收。 |

官方 [WebSocket 文档](https://developers.openai.com/api/docs/guides/websocket-mode)将持久连接及逐轮输入作为传输能力；[Fast 文档](https://developers.openai.com/api/docs/guides/fast-mode)也提供普通 HTTP 请求参数示例，因此不能将 Fast 简化为只有 WS/Codex 身份生效。未测试付费服务速度。

该审查不意味着独立 WS 和 MCP 网关需求已完成。本轮没有修改生产代码，也未运行真实供应商、Cursor 或 MCP 后端。

[结构化证据](2026-12-04-pr193-network-audit-evidence.json)。
