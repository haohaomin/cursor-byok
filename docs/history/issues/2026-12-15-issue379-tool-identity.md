# #379、#102 分帧工具名称及调用 ID

2026-12-15，基线 `111231ca`，工作树 `codex/issue318-status`。开发版修复 Chat 在工具名称和调用 ID 尚未收齐时发出开始事件的问题。没有修改旧历史或 Responses 出站字段。

[上游 #379](https://github.com/leookun/cursor-byok/issues/379) 和 [#102](https://github.com/leookun/cursor-byok/issues/102) 均开放，各有一条评论，未见直接关联 PR。前者没有附原始 Grok 失败请求，后者报告旧历史中的调用 ID 被填到了 Responses 消息的 id 字段。两个原始错误在本轮均未复现，仍列未完成。本次失败由模拟 Chat 分帧独立触发。

## 先复现再修复

| 输入 | 原表现 | 开发版 |
| --- | --- | --- |
| 第一帧 `call_`、`Re`、空参数，第二帧带剩余 ID 与名称并开始传参 | 内置 Chat 已向运行层发送 `call_` | 保留 `call_issue102_read` 和 Read，SQLite 重开、客户端检查点、Responses 续答均配对 |
| 插件收到 `call_`、`Ta`，再收到 `bg`、`sk` | 宿主事件中工具名为 Ta，ID 为 `call_` | 发出一次 `call_bg` 的 Task 开始事件，参数仍分两次传递 |
| 参数已到达，同一序号又收到不同 ID 或工具名 | 内置路径正常返回旧调用，插件报告完成 | 拒绝这次流，不把旧身份交给工具执行器 |
| 两个并行工具有相同 ID 前缀，一个没有参数且较晚补齐名称 | 新增保护用例 | 按序号分别收集，得到 `call_list` 和 `call_read`，无参数工具可正常结束 |

前两类截断和两条路径的身份冲突共四项回归先失败后通过。另增两项并行回归。也覆盖第二帧直接重发完整名称和 ID、参数传递中再次发送相同身份。

```text
server/
├── src/provider/openai_chat.rs              # 内置 Chat 流按序号组装调用
├── src/plugin/sdk/protocol/openai_chat.ts   # 使用 Chat 的插件采用同一开始条件
├── tests/responses_tool_history.rs          # 回环 HTTP → 存储 → 重开 → 检查点 → Responses
└── plugins/build-in/grok-auth/grok_test.ts  # 模拟网络，核对插件事件和失败结果
```

```text
收到工具字段 → 按序号合并名称和 ID → 两者已知且有非空参数 → 发出一次开始事件 → 继续传递参数
                                     └─ 无参数 → 流结束时按原规则收尾
开始后身份变化 → 本次模型输出报错 → 不提交这次工具调用
```

沿用已有片段合并规则，无法从无标记的重复片段区分重发与恰好相同的新字符。参数已经开始后再补不同的 ID 或名称会报错。未修改重试策略、工具存储、模型选择或提示词。未测试原版工作台或真实 xAI 账号。

## 验证

- Rust 的 `responses_tool_history` 全部 13 项通过。Grok 29 项通过，五个内置插件共 208 项通过，Deno 类型检查通过。
- [回环脚本](reproductions/issue214_379_todos.py)对开发版进程运行 7 组 Chat 和 3 组 Responses。分帧组请求 3 次，两项 TodoWrite 都完成。每次出站 Chat 的工具调用 ID 与结果的 `tool_call_id` 一一对应，后续请求保留此前的消息前缀。
- 中途更换 ID 组只提交首个 TodoWrite，第二个待办仍未完成。模拟端持续返回错误时，第二次请求及其 8 次重试共约 40 秒，合计 10 次请求。迟到调用组行为相同。截断、过滤和截断时缺名各 2 次请求。
- 最终 Rust 全工作区 64 个目标共 1,434 项通过，上一轮 1,431 项全部保留。严格 Clippy、Rust 格式和两处 Deno 格式检查通过。重新构建后两种协议的后台更正、批量通知及图片读取回环复测通过。
- [上次结束原因核查](2026-12-14-issue379-chat.md)与[后台通知验证](2026-12-11-issue379-background-responses.md)的范围不变。

```sh
cargo test --offline --locked -p cursor-server --test responses_tool_history
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue214_379_todos.py
(cd server/plugins/build-in/grok-auth && deno test --cached-only --no-lock --allow-read=./plugin.json)
```

回环脚本需要 protoc。若不在 PATH 中，使用环境变量 `PROTOC` 指定。
