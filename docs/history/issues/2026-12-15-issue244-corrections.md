# #244 后台任务更正与父对话保存

2026-12-15，分支 `codex/issue318-status`，基线 `111231ca`。在核对 [Issue #244](https://github.com/leookun/cursor-byok/issues/244) 与 [PR #245](https://github.com/leookun/cursor-byok/pull/245) 时独立复现。两者均开放。开发版已修复父对话覆盖后台任务更正的问题。原帖的项目协调、跨代理发信和原生界面仍待验，保留部分完成。

## 触发和复现

同一任务先报告成功，稍后在相同的完成时间上修正为失败。仅记录状态的连接已经把失败写入 SQLite。仍在生成的父对话保留了此前的成功快照。旧实现比较两份快照时仅在数据库完成时间严格更晚时保留该结果。

```text
父连接    持有成功 @300 ─── 等待模型 ────────── 保存并发布 → 原来显示成功，修复后显示失败
后台连接                    失败 @300 → 仅记录并确认，模型请求数不变
SQLite    成功 @300 ──────────────────→ 失败 @300 ─────→ 原来回退成功，修复后保留失败
```

| 场景 | 修改前 | 修复后 |
| --- | --- | --- |
| 正常结束，成功更正为失败 | 最终状态 3，预期 4 | 客户端与任务记录均为失败，模型只处理父消息 |
| 取消时，最后一帧已经构建，失败更正为成功 | 父连接退出前未补发新状态 | 退出前补发成功，仍保留已显示的部分工具调用 |
| Chat 回环，后台连接在模型回复前更正 | 先读到 corrected-result，父对话结束后再次读到 old-result | 最终更新和 SQLite 都保留 corrected-result |
| 重启测试服务，下一轮仍携带原成功快照 | 修复前第一轮断言已失败 | Chat 和 Responses 两轮均保留失败，模型历史前缀一致 |

## 合并规则

```text
server/src/cursor/
├── checkpoint/subagents.rs       # 显式通知可更正同一时间的结果，父快照合并时保留已记录的更正
├── checkpoint/worker.rs          # 正常结束前持久化并发布，沿用原有流程
└── conversation/registry.rs      # 取消或失败时释放连接前刷新最后一帧，沿用原有流程
```

终态优先于运行中。同为终态或同为非终态时，有明确时间的记录优先于时间相同或更旧的快照。更晚的终态仍可更新。没有改变通知的任务归属、去重、唤醒规则或数据库结构，也没有改写模型消息。该规则只能区分显式通知与快照，若发送方把内容矛盾的旧通知当作同时间的新更正再次提交，单凭完成时间无法判断先后。

[Cursor 3.34.8 隔离对照](reproductions/issue244_notifications.mjs) 运行安装包中通知合并和状态替换函数，使用枚举及 Protobuf 构造、克隆替身。四组通知与三组替换对照通过。原生方法允许显式同时间更正，替换时同时间仍接受替换方。BYOK 的父快照来自更正前的运行，因此本地合并在时间相同时保留已记录的结果。原生无时间的 attention 提醒能更新详情并保留终态，未改变这一行为。未操作真实 Cursor 窗口。

## 验证与关联 PR

- 两项 Rust 回归先失败后通过，分别位于 [父对话保存](../../../server/tests/conversation_delivery/subagent_state.rs)及[取消时释放连接](../../../server/src/cursor/conversation/registry_tests.rs)。首次失败用例分别用时 2.15 秒与 0.10 秒。两项各重复五轮通过。正常结束使用模型回包控制顺序，取消测试将更正插入最终帧与释放之间。
- [服务回环](reproductions/issue244_corrections.py)使用开发版二进制、临时数据库、合成 Connect 客户端和本机模拟模型。Chat 与 Responses 各两次请求，状态通知不进入模型历史。实际工作台是否发送这类更正仍待验证。
- 该阶段 Rust 全工作区 64 个目标共 1,431 项通过，逐项保留前次 1,429 项。严格 Clippy 通过。
- [前次批次交付记录](2026-12-14-issue244-notification-threads.md)及[跨代理通信限制](2026-12-11-issue244-send-to-agent.md)继续适用。两种协议各复跑三批通知，收到三条消息、两次模型回复，倒序重传未增加调用。

| 上游 PR 与 head | 本轮核对 | 处理 |
| --- | --- | --- |
| [#245](https://github.com/leookun/cursor-byok/pull/245) `a29f7190b2cd` | main，非草稿，2 个提交，26 个文件，未见评论、评审或 head 检查 | 旧 Go 补丁让 create-agent 引用已有调用转入后台，无法直接提供新建和现代发信能力。保留现有 Task 与 Await，本轮修复独立实现 |
| [#424](https://github.com/leookun/cursor-byok/pull/424) `9def2906ee87` | 1 个文件，四项检查通过 | 中断时保留 Task 结果已有单独实现，未重复移植 |
| [#484](https://github.com/leookun/cursor-byok/pull/484) `ea5864a20e4d`、[#513](https://github.com/leookun/cursor-byok/pull/513) `87ee81dced16`、[#515](https://github.com/leookun/cursor-byok/pull/515) `ef0bd94b8681` | 分别 5、17、6 个文件，未见 head 检查。#484 有一条 macOS 可用反馈 | 保留现有[父连接绑定与重试](2026-12-14-issue477-admission.md)和独立的消息身份。未采用旧补丁，未把 #477 原报告或 #172 中断后遗忘判为解决 |
