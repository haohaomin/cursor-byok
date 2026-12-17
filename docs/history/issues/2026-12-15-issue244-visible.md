# #244 完成后的问题仍会唤醒父对话

2026-12-15，在 `codex/issue318-status` 的 `111231ca` 和现有本地改动上复现。[后台卡片](2026-12-15-issue244-attention.md)已经显示完成，旧问题仍可触发模型，甚至在重启后变成一条新用户消息。开发版现按会话和任务判断问题是否仍需投递。

## 复现与结果

修改前 4 项传输回归中 3 项失败。独立服务的 Chat 回放先完成任务再重启，迟到的问题实际追加了 1 个用户回合并触发 1 次模型调用。下表的输入时间单位为毫秒。

| 到达顺序 | 开发版行为 |
| --- | --- |
| 仅记录完成 300 → 重启 → 同一任务提问 500 | 正常结束，无用户回合和模型调用。省略父调用 ID 的成对通知结果相同 |
| 仅记录问题 500 → 旧问题 100 → 可见问题 500 → 重启重传 | 仅问题 500 进入历史一次 |
| 同一批含任务 C 的问题和完成结果，另有共享父调用的任务 D | 两种先后顺序都保留 C 的完成与 D 的问题，批次提醒只附在最后一条有效通知 |
| 同一任务的不同问题时间相同或缺失 | 不据此丢弃，完全相同的消息仍按原有规则去重 |
| 父连接等待模型 → 两个旁路连接分别发来完成和过期问题 → 父连接继续 | 两条旁路请求在父连接恢复前各返回一次 TurnEnded。父连接只产生原来的 1 个用户回合和 1 次模型调用 |

## 状态和投递

```text
server/
├── migrations/0024_cursor_worker_tasks.sql      # 每个会话和任务的完成标志与最新明确提问时间
├── src/cursor/
│   ├── compile/insert_messages.rs               # 复用原有任务标识，保持历史消息 ID
│   ├── checkpoint/subagents.rs                  # 校验批次并合并卡片
│   ├── checkpoint/subagents/notifications.rs    # 汇总整批任务，筛掉已过期的问题
│   └── conversation/background.rs               # 沿用原有可见事件去重和投递
└── src/store/cursor_worker_tasks.rs             # 在同一事务中写任务和卡片

AgentRunRequest.action → 校验可见事件 → 汇总同批任务
  → SQLite 事务合并任务记录和卡片 → 提交成功
  → 过期问题只记录状态 → 无其他可见事件时直接结束
  → 有效事件保持原顺序 → 去重 → 交给当前父任务或开始新一轮
```

任务沿用种类、任务 ID、子代理 ID 和父工具调用 ID 组成的标识。父调用可跨任务复用，卡片本身无法区分这些任务。升级仅新建表，旧卡片和旧消息保持原样。升级前未记录的任务、标识变化或缺失造成的关联无法可靠推断。删除会话时一并清理任务。失败的卡片写入不会留下完成标志。

## 验证

- [传输回归](../../../server/tests/conversation_delivery/worker_notifications/attention.rs)和现有状态、通知用例共 31 项通过。存储和检查点定向测试 16 项通过，含临时 SQLite 从 23 升至 24、两个连接并发写入、重开、会话隔离、约束和回滚。
- [独立服务回放](reproductions/issue244_visible_attention.py)使用本地模拟客户端和模拟供应商。Chat 和 Responses 各发送 9 次请求、重启 3 次。每种协议均确认 5 条任务记录、3 条有效通知、2 次模型调用，后一次模型历史保留前缀且未出现过期问题。
- [卡片回放](reproductions/issue244_task_cards.py)复核两种协议共 14 个检查点，任务完成后迟到提醒未使其恢复加载状态。展示使用 Cursor 3.34.8 的隔离函数。

## 完整回归

- Rust 全工作区 64 个目标共 1,480 项通过，0 失败、0 忽略，逐项核对上轮 1,472 项无遗漏。新增 5 项通知和 3 项存储测试。严格 Clippy 通过，3 个文档测试目标均无用例。
- 复跑[项目消息恢复](reproductions/issue244_project_recovery.py)、[目标续跑](reproductions/issue327_goal_recovery.py)、[父任务更正](reproductions/issue244_corrections.py)、[通知合批](reproductions/issue244_notifications.py)和 [Await](reproductions/issue244_await.py)。两种协议均通过，4 次无响应等待在 29.98 到 30.04 秒间结束。[子代理首包重试](reproductions/issue477_admission.py)的两种入口共 8 组通过。

## PR #513 写入失败后的恢复

[上游 PR #513](https://github.com/leookun/cursor-byok/pull/513) 仍开放，目标 main，head `87ee81dced16f0342b610e0a47d4f9b8e2515db8`。17 个文件，无审查、评论和 head 检查，时间线关联 [#515](https://github.com/leookun/cursor-byok/pull/515)。沿用[连接归还检查](../pull-requests/2026-10-27-pr513-recovery.md)和[子代理入口结论](../pull-requests/2026-10-28-pr515-check.md)。

[通知事务回放](reproductions/pr513_notification_recovery.py)在每个临时数据库先保存一个待确认问题，随后对同一任务提交可见完成通知。

| 失败点 | 结果 |
| --- | --- |
| 卡片更新后由 SQLite 触发自动回滚 | 客户端收到对应错误，任务、卡片、检查点、消息和运行记录与写入前一致 |
| 卡片更新后写入延迟外键，在提交时失败 | 客户端收到外键错误，所有记录仍与写入前一致，外键检查通过 |

Chat 和 Responses 各运行 7 次请求。两次失败均未触发模型，移除故障后继续发送问题与完成通知，各成功投递 1 次。重复完成与迟到问题没有追加用户回合。全程没有重启，最终每种协议均为 2 个用户回合和 2 次模型调用。连接池单槽复用另由全量中的 7 项 [Store 事务测试](../../../server/tests/store_transaction_recovery.rs)覆盖。未发现需要追加的生产改动。

## 采用范围

[上游 #244](https://github.com/leookun/cursor-byok/issues/244) 仍开放，原帖涉及 Cursor 3.14.7 的完整编排。[PR #245](https://github.com/leookun/cursor-byok/pull/245) 仍开放，目标 main，head `a29f7190b2cdc724515cfe55c3ee481b41cc321c`，26 个文件，无评论、审查或 head 检查。保留 Rust 的 Task 与 Await，沿用[原补丁审查结论](2026-11-27-issue244-orchestration-check.md)。

验证限于独立连接提交的运行请求。未验收原生 UI、真实供应商、同连接追加动作及[跨代理授权与实际投递](2026-12-11-issue244-send-to-agent.md)。#244 保留部分完成。
