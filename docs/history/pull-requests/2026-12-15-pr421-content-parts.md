# #421、#501 和 #410 的 Responses 多段文字补全

2026-12-15，在 `codex/issue318-status` 的 `111231ca` 工作树复现同一条回复中第二段丢字。此前已发布的[最终快照修复](../issues/2026-10-02-issue410-fix.md)解决了整条消息缺失的情形。此次新增的多段修复尚未提交或发布。

## 关联记录

| 记录 | 当前依据 |
| --- | --- |
| [PR #421](https://github.com/leookun/cursor-byok/pull/421) | 开放，非草稿，head `8c3cedff1a61`，1 个文件，4 个检查通过。切换输出项时清空缓冲，无法保留迟到事件所需的前文。作者在评论提及 #501 |
| [PR #501](https://github.com/leookun/cursor-byok/pull/501) | 已关闭未合并，head `e1e784df4220`，2 个文件，未返回检查或评论。按输出项保留基线，当前 fork 已有对应处理。多段用例有完整消息快照，掩盖了只收到分段结束事件时的缺口 |
| [Issue #410](https://github.com/leookun/cursor-byok/issues/410) | 上游开放，2 条评论。此前本地验收见旧记录。原 sub2api 流未提供，本轮验证的是独立触发条件 |

两个 PR 的 head 在拉取文件前后保持一致。保留现有输出项隔离，进一步使用每个输出项中的内容序号。未改动模型请求、已经保存的消息或重试策略。

## 复现结果

| 同一条消息的输入 | 修改前 | 修改后 |
| --- | --- | --- |
| 第一段结束，第二段先输出“审”，随后两次收到“审阅通过。” | 第一段。审 | 第一段。审阅通过。 |
| 两段先后收到“甲”和“乙”，消息快照分别补“一”和“二”，再来重复结束帧 | 甲乙 | 甲乙一二 |
| 两段内容都是 ok，第二段又重传一次 | ok | okok |
| 不带分段序号的前缀跨过快照分界 | onetwo | onetwo |

```text
server/
├── src/provider/openai_responses.rs          # 内置流按输出项和内容序号保存已显示文字
├── src/plugin/sdk/protocol/openai_responses.ts  # 插件 HTTP 和 WebSocket 共用补全逻辑
├── tests/responses_text.rs                   # 使用本机 HTTP 服务验证模型一轮输出
└── plugins/build-in/codex-auth/websocket_test.ts  # 模拟两种连接和提交确认
```

```text
增量帧 → output_index 选择消息 → content_index 选择段落 → 立即输出并记录前缀
分段结束 → 对应该段的前缀 → 只发缺少的后缀
消息或响应快照 → 用原数组位置匹配各段 → 已经配对的文字不重复
未标序号的增量 → 沿用当前段落，首次编号前的前缀可以跨段 → 完整快照一致后再分段
```

文字按事件到达顺序显示。后来的快照只能追加缺失文字，无法重排已经显示的交错段落。快照和已显示内容冲突时保留已显示文字。

## 验证

内置 Rust 新增 4 项，修复前 3 项失败、1 项保护用例通过，修复后该目标 20 项全通过。插件新增 1 项，修复前返回“甲一乙”，修复后两种连接各 4 个样例通过。五个插件离线检查和测试通过，Antigravity 61、CodeBuddy 34、Codex 61、Copilot 28、Grok 31，共 215 项。

[回环验证脚本](../issues/reproductions/issue410_parts.py)使用临时数据库和模拟 Responses 服务。每组发起一次 Read，接收审阅文字，重启服务再追问。4 组共 12 次模型请求，Connect 实时文字、SQLite 对应的展示步骤和下一次模型输入逐字相同。首次运行时模拟服务缺少第三次请求的响应，修正脚本后四组重跑均通过。未启动原生 Cursor 或请求外部供应商。

```sh
cargo test --offline --locked -p cursor-server --test responses_text
(cd server/plugins/build-in/codex-auth && deno test --cached-only --no-lock websocket_test.ts)
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue410_parts.py
```

本阶段 Rust 工作区 64 个目标共 1,446 项通过，0 失败、0 忽略，保留上一轮 1,442 项。严格 Clippy、格式和差异检查通过。
