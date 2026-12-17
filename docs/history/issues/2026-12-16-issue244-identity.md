# #244 后台通知重复唤醒

2026-12-16，在基于 `111231ca` 的隔离工作树中复现。[#244](https://github.com/leookun/cursor-byok/issues/244) 和 [PR #245](https://github.com/leookun/cursor-byok/pull/245) 的[过期问题过滤](2026-12-15-issue244-visible.md)已有完成状态保护。若完成和提问的关联 ID 首尾空白不同，卡片仍指向同一任务，过滤和历史去重却会将它们当成不同任务。

## 处理

```text
server/src/cursor/checkpoint/
├── subagents.rs                # 接收后台通知，先统一关联 ID，再更新任务状态
└── subagents/notifications.rs  # 处理三个可选 ID，按任务筛选待投递的问题

接收通知 → 清除关联 ID 首尾空白 → 判断同批冲突和已保存状态 → 更新卡片和可见消息
服务重启 → 加载保存的任务及历史 → 重传只确认，另一线程的问题继续投递
```

只处理 `tool_call_id`、`subagent_id` 和 `thread_id`，纯空白按缺失处理。此次处理不改写任务 ID、标题、正文或时间，不按任务名推断缺少的关联 ID。未迁移旧库中已带空白的键。

## 验证

[独立回放](reproductions/issue244_identity.py)使用临时目录和 SQLite、回环模型服务。修复前在 Chat 复现三组，修复后在 Chat 和 Responses 各验证三组。

| 输入 | 修复前 | 修复后 |
| --- | --- | --- |
| 仅记录完成，重启后收到同一任务的问题 | 新增一次模型调用 | 无用户回合和模型调用 |
| 首次提问带空格，重启后按规范 ID 重传 | 新增一次模型调用 | 无新增调用 |
| 同一批含带空格和不带空格的相同问题 | 两个用户回合 | 一个用户回合 |

后两组再发给另一线程，任务、内容和时间均相同，仍新增一次调用。历史保留上次请求的完整前缀。[传输回归](../../../server/tests/conversation_delivery/worker_notifications/attention.rs)的两项新增用例先失败再通过，后台通知共 20 项通过。

另复核 [Agent Host 隔离方法](reproductions/issue244_notifications.mjs)、[通知顺序](reproductions/issue244_notifications.py)、[任务卡片](reproductions/issue244_task_cards.py)及[子代理准入](reproductions/issue477_admission.py)。未使用真实账号或操作原生窗口。未改变 PR 采用范围，完整项目编排和跨代理投递仍待验证。

Rust 全工作区 64 个目标共 1,545 项通过，逐名保留上一轮 1,543 项。严格 Clippy 和三个无用例文档目标通过。
