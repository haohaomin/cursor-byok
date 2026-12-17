# #53、#174 与 PR #496 的流内错误、重试和模型切换

2026-12-15，分支 `codex/issue318-status`，基线 `111231ca`。本地开发版独立修复了流内错误分类丢失，以及校验错误触发插件账号冷却。未改变八次重试预算或模型组的绑定规则。

[上游 #53](https://github.com/leookun/cursor-byok/issues/53) 报告 HTTP 400 输入校验失败，两条评论建议核对协议。此前已修复[服务端重试建议](2026-12-13-issue53-fix.md)。[上游 #174](https://github.com/leookun/cursor-byok/issues/174) 报告 503 后追加重复提示及恢复丢字，仍无评论。两者均开放，未找到直接关联的 PR。此次核对 [PR #496](https://github.com/leookun/cursor-byok/pull/496) 是因为它要求输出前按错误类型切换目标。版本 `fda59c5157a057b9f7b603cfafb88d93faba8d1e`，目标 main，开放、非草稿，100 个文件、2 个提交，未见评论、评审或 head 检查。原补丁跨连接竞态见[之前的审查](../pull-requests/2026-12-03-pr496-alias-audit.md)，本次保留 fork 独立实现。

## 失败基线

- Chat 的 HTTP 200 流内错误含 `code: null` 和 `type: invalid_request_error` 时，旧实现丢失类型，模型组 5 秒后再次请求主模型。基线回环耗时 7.267 秒，模拟端第二次返回成功，掩盖了第一次拒绝。
- Deno 插件进程中，顶层 `type: error` 加错误码后跟普通停止帧，Chat 路径误报正常完成。Responses 的 `response.failed` 将测试指令标记和其余响应一起写入错误信息。数字状态 400 和错误码冲突时，Chat 曾保留可重试的服务端错误。
- Grok、Codex 的结构化校验错误含额度字样时，旧实现返回资源错误。Grok、Codex、CodeBuddy 的普通 HTTP 400 校验错误回显额度字样也会触发错误冷却。额外对照真实额度信号及重置时长，确保拒绝输入不会影响其他账号。

## 处理顺序

参照 [OpenAI Responses 事件](https://developers.openai.com/api/reference/typescript/resources/responses)、[响应错误码](https://developers.openai.com/api/reference/resources/responses/methods/retrieve)和 [Claude 流式错误](https://platform.claude.com/docs/en/api/errors)。解析顶层错误和嵌套响应中的错误。数字状态优先，已识别的错误码其次，空值或未识别的错误码仍可采用明确的错误类型。宿主不从错误正文决定是否切换模型。插件收到 400 或 422 时不再用回显的额度关键词触发冷却。只有文本且缺少结构化分类的流内错误仍沿用原插件的文本判断。

```text
server/
├── src/provider/
│   ├── mod.rs                     # 内置协议提取错误字段及说明
│   ├── failure.rs                 # 内置和插件共用错误分类
│   └── router/aliases.rs          # 既有模型组只允许在首段输出前切换目标
├── src/plugin/
│   ├── sdk/provider.ts            # 传递流内错误码、类型和说明
│   ├── sdk/protocol/              # Chat 与 Responses 停止解析错误帧，不回传整份失败响应
│   └── registry/provider_failure.rs # 插件结果转为宿主错误
└── plugins/build-in/              # Grok、Codex、CodeBuddy 的账号冷却判断
```

## 服务验证

[回环脚本](reproductions/issue53_stream_errors.py)调用实际开发服务、临时 SQLite、两组模拟 API 目标、Connect 和项目 Protobuf。不连接真实供应商。下表耗时从发送首包到协议流结束，包含本地编解码、重试等待及结束处理。

| 协议与触发 | 出站模型 | 秒 |
| --- | --- | ---: |
| Chat HTTP 400 | 主 | 0.299 |
| Chat 流内无效请求，code 为空 | 主 | 0.240 |
| Responses 无效提示 | 主 | 0.238 |
| Responses 数字状态 400 与服务端错误码冲突 | 主 | 0.225 |
| Chat 首段输出前过载 | 主 → 备用 | 2.232 |
| Responses 首段输出前限流 | 主 → 备用 | 2.219 |
| Chat 部分输出后过载 | 主 → 原主模型 | 7.317 |
| Responses 部分输出后限流 | 主 → 原主模型 | 7.446 |

前四项都只调用一次，解码到 `ERROR_PROVIDER_ERROR`、`is_retryable=false`、`should_show_immediate_error=true`。后两项重试时，模型、工具和原历史前缀完全相同，仅追加已显示的助手文字与一条中断继续提示，未追加模式提醒。最初检查整份请求相等遗漏了[已保存的中断消息对](../../../server/src/run/interruption.rs)，已改为逐字段检查。未改变历史恢复逻辑。对照[重启后的恢复](2026-12-11-issue174-http-recovery.md)。

Rust 全工作区 64 个目标共 1,437 项通过，0 失败、0 忽略。逐项保留前次 1,434 项，新增 1 项内置 HTTP 回归、2 项插件进程回归。严格 Clippy 通过。五个插件共 214 项通过，Antigravity 61、CodeBuddy 34、Codex 60、Copilot 28、Grok 31。使用合成凭据和本机模拟网络。没有把这些测试计作真实工作台重连、账号可用性或原供应商验收。#53 与 #174 保持部分完成。[工具调用中途更换 ID](2026-12-15-issue379-tool-identity.md)等无明确供应商拒绝的协议异常仍按原策略重试。

```sh
cargo test --offline --locked -p cursor-server --lib --test responses_tool_history structured_stream_error -- --include-ignored
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue53_stream_errors.py
```

Rust 插件进程测试需要设置 `DENO_TEST_EXECUTABLE`。脚本使用 protoc，可通过 `PROTOC` 指定路径。
