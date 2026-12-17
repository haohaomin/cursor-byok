# #126、#110 与 PR #423 的工具输入回放

内置 Anthropic 适配器会丢失首帧直接提供的完整参数。模拟网关先提供一份完整参数，又提供不同的增量时，旧服务还会按后一份内容派发工具。此处独立修复，原帖渠道和原始帧仍未知。

[官方示例](https://platform.claude.com/docs/en/build-with-claude/streaming)用空对象开始工具块，再用 input_json_delta 提供参数。非空首帧、重复、冲突和乱序帧均为本地合成边界。

```text
server/src/
├── provider/anthropic.rs        # 识别内容块和最终停止原因
├── provider/anthropic/tools.rs  # 校验身份、首帧和同一序号后续参数
└── run/model_cycle.rs           # 在对外发送工具事件前拦截空白身份
```

| 输入 | 旧行为 | 现行为 |
| --- | --- | --- |
| 完整首帧，直接结束、空增量或 EOF | 三组只完成目录发现，工具返回错误 | 保留嵌套参数，派发一次 |
| 两次完整输入内容一致 | 依赖后续流 | 按 JSON 值比较，字段顺序不影响结果 |
| 冲突或错误首帧，随后给出可解析的另一份 | 两组错误派发被模拟客户端拦截 | 错误响应不派发，普通失败重试后只交付修正输入 |
| 空或全空格 ID | 可留下未完成记录，或按空格 ID 执行 | 缺失和空白身份均不可执行 |
| 坏参数、迟到增量同时遇到拒绝或截断 | 中间补丁曾提前退出并触发重试 | 保留终止原因，拒绝或截断均不派发、不重试 |

- [模拟认证、目录发现与调用](reproductions/issue126_anthropic.py)覆盖直接 Run 和 BidiAppend/RunSSE 各 7 组，核对随机返回值、模型历史和数据库。
- [拒绝与截断](reproductions/pr423_truncation.py)累计 40 组，已含[上一轮](2026-12-17-pr423-truncation.md)的 22 组。另复跑 [MCP](reproductions/issue126_mcp.py) 8 组、[文本与结构化调用](reproductions/issue110_tool_text.py) 6 组和 [Responses](reproductions/issue379_arguments.py) 11 组。共 79 组通过。
- [拒绝专项](../../../server/tests/anthropic_refusal.rs) 13 项、签名 6 项、模型循环 7 项通过。工作区 64 个测试目标 1,621 项通过，逐名比对新增 5 项，无删除或忽略。格式、严格 Clippy 和文档测试通过。

[#126](https://github.com/leookun/cursor-byok/issues/126) 仅有标题，[#110](https://github.com/leookun/cursor-byok/issues/110) 仅凭截图无法确认分帧。原 PR #423、#512、#364 的采用结论不变。未连接真实 MCP 服务或供应商，未发布。
