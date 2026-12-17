# Issue #499：Connection failed 与 PR #498 线索

2026-12-12，当前 checkout `28cfd893`。上游 #499 仍 OPEN，正文只有通用 `Connection failed` 截图；评论补充了比原帖更具体的线索：一位用户称实测 PR #498 可以解决，另一位用户随后回复“确实管用”。

PR #498（标题 `fix(remote-ssh): restore BYOK for Cursor 3.21+ SSH (#469)`）仍 OPEN、未合入，目标是 Cursor 3.21+ Remote SSH 路由：要求在 `Remote [SSH: host]` 设置中使用 `cursorAgentHost.remoteInferenceRoute: "always"`，并修复远程 Agent 的路径、WebFetch 和相关路由。它关闭的是 #469，不能自动视为 #499 的正式修复，也不能把两项 Issue 的所有连接失败症状视为同一根因。

```text
#499 原始证据：通用 IDE Connection failed
  → 用户评论：PR #498 可解决（用户实测，但无日志/版本/复现矩阵）
  → PR #498：Remote SSH 路由修复，仍未合入
  → 当前分支：没有把该 PR 当作已合入或已发布修复
```

当前仍缺 Cursor/BYOK 版本、是否 Remote SSH、失败时的 Agent 请求/代理日志和供应商响应。#499 状态从“只有截图”更新为“有用户指向 PR #498 的待验证线索”，仍未解决。没有修改生产代码、没有评论上游、没有推送、触发 Actions 或发布。
