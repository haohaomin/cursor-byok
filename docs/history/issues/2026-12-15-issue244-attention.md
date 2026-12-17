# 后台任务等待用户时的通知顺序

2026-12-15，在 `codex/issue318-status` 的 `111231ca` 和现有本地改动上，复现并修复 [#244](https://github.com/leookun/cursor-byok/issues/244) 后台任务状态的三个独立问题。旧提醒曾覆盖较新的问题，迟到提醒会挡住任务结果更正，携带成功字段的提醒还会提前结束任务。原有[同一时间更正](2026-12-15-issue244-corrections.md)和[压缩后的检查点恢复](2026-12-15-issue327-checkpoint.md)继续生效。

## 复现和修复

下表数字是模拟客户端提供的事件时间戳，单位为毫秒。每组使用同一个父工具调用 ID。

| 输入顺序 | 修改前 | 开发版 |
| --- | --- | --- |
| 新问题 400 → 旧问题 200 | 显示旧问题 | 保留新问题和时间 400 |
| 成功 300 → 提醒 500 → 错误更正 300 | 成功时间被改成 500，更正被丢弃 | 成功记录保持原样，随后接受错误更正 300 |
| 后台任务 → 等待用户，附带成功字段 | 任务状态变为成功 | 保留后台状态并显示所需输入 |

```text
server/
├── src/cursor/checkpoint/
│   ├── subagents.rs                    # 按提醒与结束通知的含义合并状态
│   └── subagents_tests.rs              # 验证提醒不能提前结束任务
└── tests/conversation_delivery/
    └── subagent_state.rs               # 验证乱序提醒、结果更正和模型调用次数

运行中 → 较新提醒 → 更新问题，保留运行状态
运行中 → 真正完成 → 记录结果，允许完成时间早于提醒
已结束 → 等待用户 → 结果和完成时间均保持不变
已结束 → 完成更正 → 相同时间允许更正，较早结果被忽略
```

本次只修改任务状态合并。可见通知是否交给模型仍由原有的投递流程决定。显式给出的时间用于比较先后，缺少时间时无法证明真实发生顺序。

## 验证

- 修改前两项传输测试失败，错误状态预期为 4、实际为 3，另一项收到旧问题。单元测试中预期后台状态 2、实际为成功 3。修改后 5 项单元与 26 项传输测试全部通过。
- [状态回放](reproductions/issue244_attention.py)使用临时数据库并两次重启服务，核对客户端收到的状态和 SQLite。修复前 Chat 的三项判断均为假。修复后两种模型配置下各 5 次仅记录状态的请求均通过，模型调用为零。
- [Task 卡片回放](reproductions/issue244_task_cards.py)让模拟模型调用 Task，模拟执行器返回已转后台。服务重启后，每个连接都只能使用自己实际接收并校验的字节。解码真实回合、用户消息、步骤和任务索引后，把结果交给 [Cursor 3.34.8 Glass 隔离显示函数](reproductions/issue244_dispatch_steps.mjs)。Chat 与 Responses 各 2 次模型调用、2 次重启、7 个最终检查点。加载中、等待用户、成功、迟到提醒、错误更正、旧结果、取消依次显示为运行中、运行中、成功、成功、错误、错误、取消。完成后没有回到加载状态，步骤 ID 始终相同。

## 完整回归

- 重跑[项目消息](reproductions/issue244_project_recovery.py)、[目标续跑](reproductions/issue327_goal_recovery.py)、[父对话更正](reproductions/issue244_corrections.py)、[批次去重](reproductions/issue244_notifications.py)和 [Await](reproductions/issue244_await.py)。两种协议均通过。Await 各 5 张卡片与模型和数据库一致。四次模拟无响应的等待在 30.002 至 30.015 秒间结束。
- [#477 的首包准入](reproductions/issue477_admission.py)分别验证父子连接和直接发起子任务，各 4 组。无效首包返回 400，客户端用相同请求 ID 重试成功，全部运行完成。该组只使用模拟 Chat 供应商。
- Rust 全工作区含默认忽略用例，64 个目标共 1,472 项通过，0 失败、0 忽略。逐项保留上轮 1,469 项，新增三项后台提醒回归。严格 Clippy、格式及差异检查通过。

## 关联 PR 与验收边界

[上游 PR #245](https://github.com/leookun/cursor-byok/pull/245) 的 `a29f7190b2cd` 仍按原结论处理，保留 Rust 的 Task 和 Await。[#477](https://github.com/leookun/cursor-byok/issues/477) 关联的 [PR #484](https://github.com/leookun/cursor-byok/pull/484) 仍开放，head `ea5864a20e4de0a830e53e27c37e0b285caeb21f`，目标 main，非草稿，5 个文件。1 条批准审查、1 条 macOS 通过反馈，未见 head 检查。父请求头及消息 ID 由[现有准入逻辑](2026-12-14-issue477-admission.md)覆盖，没有重复合入上游补丁。

没有在原生窗口操作或调用实际供应商。上述卡片函数只验证占位状态，无法断定原作者的 Planning next moves 卡住由此导致。完整项目编排、跨代理投递和原环境验收仍待完成。两条 Issue 均保留部分完成。
