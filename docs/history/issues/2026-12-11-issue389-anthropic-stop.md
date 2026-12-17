# Issue #389：Anthropic 审批停止原因后的内容修复

日期：2026-12-11。基线 `6e2dc74d`。上游 Issue 仍 OPEN，未新增可复现的原生客户端信息；已有实现和发布状态见[原记录](2026-12-03-issue389-auto-review.md)。本轮发现并修复独立的审批流完整性缺口，不认定它是原截图故障的根因。

## 失败基线

使用本地随机端口 HTTP/SSE 服务，调用真实 `AnthropicProvider` 及独立审批分类器，未使用外部账号、未执行任何 Shell 或 MCP 动作。两项新增测试在未改生产代码时均失败：

1. 模型先输出未闭合的批准 JSON，随后 `message_delta.stop_reason=end_turn`，再发送文字将 JSON 补全，最后 `message_stop`。原实现返回 Allow，预期为拒绝异常流。
2. 完整批准 JSON 后先发送 `stop_reason=max_tokens`，再发送 `stop_reason=end_turn`，最后 `message_stop`。原实现覆盖停止原因后返回 Allow，预期为拒绝异常流。

同组正常终止检查与用量/ping 对照通过；失败基线结果为 **2 通过、2 失败**，日志 `/tmp/issue389-anthropic-before.log`。

## 修改

```text
server/src/provider/anthropic.rs                   # 审批调用在停止原因后拒绝新内容和重复停止原因
server/src/cursor/tools/auto_review/provider_tests.rs # 实际 HTTP/SSE 的两项失败回归及正常尾部对照
```

仅当调用要求严格完成（`require_explicit_completion`）时，收到第一个停止原因后禁止 `message_start`、内容块事件和新的非空停止原因。继续接受用量尾包和 ping，并仍要求 `message_stop` 才能完成审批；错误向既有拒绝/人工审批路径传播。普通对话调用的处理策略未改。

Anthropic 官方[流式消息文档](https://platform.claude.com/docs/en/build-with-claude/streaming)规定内容块在 message_delta 前结束、最终使用 message_stop，允许流中出现 ping；[停止原因文档](https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons)说明流式停止原因在 message_delta 中提供。修复据此保留正常尾部事件。

## 验证与边界

修复后自动审批 Worker/预算/三种供应商 HTTP 流专项 **12 通过、0 失败**，包括正常用量/ping 对照。日志 `/tmp/issue389-anthropic-after.log`。

真实 Cursor Auto-review 开关、Hook、人工审批卡片与真实供应商判断质量仍未验收；#389 保持部分完成。本轮未操作安装版数据、推送、触发 Actions 或发布。
