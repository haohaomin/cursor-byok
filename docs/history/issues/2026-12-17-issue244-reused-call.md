# 不同子代理复用调用 ID 与父任务压缩后重传

2026-12-17，基线 `111231ca` 加隔离树累计修改。关联 [#244](https://github.com/leookun/cursor-byok/issues/244)、[#172](https://github.com/leookun/cursor-byok/issues/172)、[#504](https://github.com/leookun/cursor-byok/issues/504)、[PR #245](https://github.com/leookun/cursor-byok/pull/245) 和 [PR #424](https://github.com/leookun/cursor-byok/pull/424)。本次独立修复后台任务状态归属，沿用此前的 PR 采用范围。

## 两个子代理共用调用 ID

同一父对话先后发出两次 Task，模型均返回 `common`。客户端为它们分别返回子代理 `first` 和 `second`。界面的状态表按工具调用 ID 存储，一次只能展示该键的一个任务。原实现按状态和时间直接合并，没有核对关联子代理。

| 时机 | 原行为 | 修复后 |
| --- | --- | --- |
| first 先完成，再启动 second | 新任务显示 first 成功 | second 在后台 |
| second 已启动，first 迟到报错，时间 300 | 新任务变成 first 失败 | second 仍在后台 |
| second 的成功通知时间 200 | 被 first 的 300 挡住，重启后仍错误 | second 成功，重启后仍正确 |

```text
server/src/cursor/checkpoint/
├── builder.rs            # 接收后台启动回执，按父调用 ID 建立当前任务卡片
├── subagents.rs          # 应用通知和合并持久记录时先核对子代理，再比较时间与终态
└── subagents_tests.rs    # 覆盖不同子代理、较晚通知、同一子代理的云端别名
```

已知不同子代理不能互相覆盖。允许未取得子代理 ID 的前台转后台交接，也允许本地 ID 与其云端引用对应。没有改变原始工具 ID、消息去重规则或数据库结构。两次使用相同工具 ID 且子代理身份也相同的情况，现有卡片字段不能独立区分两次执行。

- 原实现新增的两个断言均失败。修复后 8 项状态单测通过。[服务回放](reproductions/issue244_reused_call.py)在 Chat、Responses 分别验证先完成、迟到、可见迟到，共 6 组、12 次重启。每步同时核对界面检查点及 SQLite。旧任务的可见结果仍产生一次模型调用，纯状态通知不唤醒模型。
- [父任务自动压缩回放](reproductions/issue244_fork_compaction.py)覆盖前台、后台完成早于重传和晚于重传。两协议共 6 组、12 次重启，每组 10 次模型请求。父任务从旧待处理检查点恢复，保留摘要，未重复创建子代理，后续明确指定的续跑仍接到原子对话。子对话未受到父任务摘要影响。仅在隔离 VM 调用[固定哈希的本地分支函数](reproductions/issue244_fork.mjs)。

未使用真实供应商、云端子代理或生产客户端。未实现跨代理发信，未复现 #477 原作者的 Windows 环境。现有检查不等于 #244 所有功能已完成。
