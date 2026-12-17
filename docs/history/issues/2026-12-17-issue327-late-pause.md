# #327 目标结束后收到旧暂停通知

[上游问题](https://github.com/leookun/cursor-byok/issues/327)报告 beta5 缺少 CreateGoal，原功能已随个人仓库 PR #65 和 v1.2.13 交付。本次复查发现另一个问题，补丁仅在本地。

```text
用户消息 → CreateGoal → Active，续跑次数为 0
普通追问 → UpdateGoal → Complete，续跑次数仍为 0
重启 → 旧 Paused 通知 → 再重启 → 用户提问 → 自动通知
修复前    覆盖为 Paused                 恢复 Active   额外模型请求
修复后    返回 Complete                 保持 Complete 无模型请求
```

- 明确 CLEARED 和工具栏移除目标字段也能复现。手动摘要压缩历史后，旧 Active 快照比当前根长，原先按长度判断会漏掉旧通知并直接请求模型。
- `server/src/cursor/goals/action.rs` 在身份校验之后判断当前状态是否已结束或已移除目标。只拦截能从同一历史或后代关系（含摘要存档）确认的旧状态。自动通知返回当前检查点，用户主动提问保留选择的分支和正文，仅纠正目标。真正暂停的目标仍可随用户消息继续。
- `server/tests/tool_presentation/goals.rs` 两项新增回归先失败，修复后 19 项专项通过。
- [回放](reproductions/issue327_late_pause.py)采用临时 SQLite 和回环模型。Chat、Responses 各 9 组，36 次重启，检查通知前后轮次和摘要存档、目标状态及模型请求数。覆盖普通完成、摘要后完成状态、两种清除表示、摘要前的活动和暂停快照、旧状态随用户消息重传及正常暂停恢复。18 组通过。

真实 Cursor 工具栏时序及供应商仍待验证。这里的目标属于项目中的 Cursor 会话。
