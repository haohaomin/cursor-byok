# #379：后台完成通知的 Responses 工具关联

2026-12-11，基线 `d86ebe9d`。当前生产链路未复现缺少工具关联 ID；新增两项回归通过，未修改生产代码。原 Grok 请求、账号和真实 Cursor 通知未取得，#379 仍未完成。

## 原始证据与字段契约

[上游 #379](https://github.com/leookun/cursor-byok/issues/379) 仍 OPEN，正文为空；唯一评论建议使用 `/v1/chat/completions`，没有附原始失败请求。标题称 Grok Responses 后台回调缺少 `tool_call_id`。

本轮查看 [xAI 官方 Function calling 文档](https://docs.grok.com/developers/tools/function-calling)：Responses 的 `function_call_output` 使用 `call_id`，对应返回的 `function_call.call_id`；Chat 工具结果才使用 `tool_call_id`。当前 `server/src/provider/openai_responses.rs` 遵循前者。不能只按标题向 Responses 添加 Chat 字段，也不能根据评论认定 Responses 不支持后台任务。

## 覆盖路径

```text
server/
├── tests/conversation_delivery/responses_background.rs  # 本轮 HTTP 与通知生命周期回归
├── src/cursor/                                         # 完成通知接入、历史恢复和 Run 生命周期
├── src/store/                                          # 临时 SQLite 保存与重开
└── src/provider/openai_responses.rs                     # 实际 Responses HTTP 序列化

合成 Cursor 历史：用户请求 → 工具调用 → 后台启动结果 → 等待文字
  → 完成通知（有 tool_call_id）
  → TransportRegistry → 历史恢复 → 实际 Responses provider → 回环 HTTP 校验
  → 完成检查点 → 关闭 registry 和数据库 → 重开数据库
  → 新完成通知（省略 tool_call_id）→ 新 Run → 同一路径
每次通知重传 → 去重 → 无新增 HTTP 请求
```

Shell 与子代理各一项测试，各执行两次完成通知，共检查四个实际 HTTP 请求：

- 旧工具调用与结果仍各一份，`function_call.call_id` 与 `function_call_output.call_id` 对应；回环服务遇到缺失/错配/重复则返回 HTTP 400。
- 完成通知作为 user 角色的 `system_notification` 追加；不伪造第二份旧工具结果。
- 省略通知工具 ID 不丢失历史中的调用 ID。
- 重开 SQLite 和重新创建 registry 后，后一请求保留前一请求的完整结构前缀和相同 instructions。
- 两次通知各重传一次，均无新增模型请求。

初次测试夹具遗漏了必需的 system 根消息，被当前实现正确拒绝；修正夹具后通过。这不是生产故障复现。

## 验证与边界

| 验证 | 结果 |
| --- | --- |
| 新增 `responses_background` | 2 通过 |
| 当前 HEAD 重跑 `responses_background` | 2 通过、0 失败（4.32 s） |
| `conversation_delivery` | 37 通过，包含上述 2 项 |
| `responses_text` | 16 通过 |
| `responses_tool_history` | 6 通过 |
| 相关套件合计 | 59 通过，0 失败、0 忽略 |
| 新测试目标 Clippy、格式、diff 检查 | 通过 |

命令使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`：

```sh
cargo test --locked -p cursor-server --test conversation_delivery --test responses_tool_history --test responses_text
cargo clippy --locked -p cursor-server --test conversation_delivery -- -D warnings
cargo fmt --all -- --check
```

这是生产 provider/transport 与临时数据库的集成回归；工具启动历史和客户端完成通知均由夹具提供，未启动真实子进程或子代理，也不是 Grok 服务端校验。下一步仍需要原报告的脱敏出站请求、HTTP 错误和模型/版本，确认是字段名混淆、历史缺失还是供应商专有约束。已存在的 [#102 历史回放回归](2026-11-24-issue102-check.md)继续保留，两者覆盖不同边界。

本轮不改完成标记或优先级，主表仍为 13 / 49 / 38；未推送、触发 Actions 或发布，未操作正式应用及数据。

## 2026-12-14 两种 HTTP 请求与内置 Grok 插件

[后台通知回归](../../../server/tests/conversation_delivery/responses_background.rs)现对同一份历史运行两种供应商接口。Shell、子代理各覆盖一次带工具 ID 的通知和一次重开数据库后省略 ID 的通知，四项测试通过，共八次回环 HTTP 请求。重传均未重复出站。

| 接口 | 调用 | 工具结果 |
| --- | --- | --- |
| Chat | `tool_calls[].id` | `tool_call_id` |
| Responses | `function_call.call_id` | `function_call_output.call_id` |

[内置 Grok 插件](../../../server/plugins/build-in/grok-auth/grok_test.ts)的模拟网络另行检查两次工具调用、结果和完成通知。插件套件 24 项通过。未修改生产代码。未取得原帖请求、服务端错误详情或真实账号，仍无法确认其失败点。

本轮完整 conversation_delivery 共 53 项通过，已含四项通知配对用例。对应工作区 64 个目标共 1315 项通过，无失败或忽略。该轮运行早于后续模型目录和文件读取修复。

## 2026-12-14 后续验证

[Chat 工具调用结束判断](2026-12-14-issue379-chat.md)已独立复现并修复普通 stop 阻止工具执行、后续帧覆盖截断与过滤的问题。Grok 插件现有 26 项通过。未复现原报告的后台回调缺 ID。
