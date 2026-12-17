# PR #423 后续检查，截断原因被后续帧覆盖

[上游 PR #423](https://github.com/leookun/cursor-byok/pull/423)的拒绝处理已随 v1.0.5 发布。[原修复](../pull-requests/2026-09-30-pr423-fix-result.md)保留了拒绝标志。本次沿着 [#110 三种协议的工具回放](2026-12-15-issue110-tool-text.md)验证相邻的截断分支。

[Anthropic 文档](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons)分别说明达到输出额度和用尽上下文窗口。这两种原因在项目中均表示响应未完整结束。

```text
tool_use 内容块 → message_delta 截断 → 又一条 message_delta → message_stop 或 EOF
修复前                                    替换此前原因      工具执行
修复后                                    保留截断和用量    不执行、不重试
```

用模拟 SSE 刻意发出互相冲突的结束原因。修复前八组都多执行一次 TodoWrite，有成功卡片、SQLite 成功记录和下一次模型请求。Rust 也返回可派发的 Read。没有执行任何真实文件读取。

- [内置适配器](../../../server/src/provider/anthropic.rs)一旦识别截断便保留到本次响应结束。正常流、仅补发用量和原有拒绝处理不变。
- [专项](../../../server/tests/anthropic_refusal.rs) 9 项通过。新增回归覆盖两种截断原因、三种后续结束原因、两种结束方式，检查不重试及用量保留。
- [独立回放](reproductions/pr423_truncation.py)共 22 组通过。截断和拒绝均只请求一次模型，没有工具结果或成功卡片。正常对照中的待办只执行一次。另复测 [#110 文本与结构化输出](reproductions/issue110_tool_text.py) 6 组、[Responses 参数完成](reproductions/issue379_arguments.py) 11 组。
- 本轮 64 个目标 1,616 项 Rust 测试通过，含本项和 [#300 两项](2026-12-17-issue300-stdout.md)，没有删减或忽略。格式、严格 Clippy 和文档测试通过。

没有证据表明真实 Anthropic、MiniMax 曾发送这些冲突帧。维持原 PR 和 Issue 状态，补丁尚未发布。
