# #244、#504 分支已启动，父对话断线后重复派发

2026-12-15 至 16 日，在基于 `111231ca` 的 `codex/issue318-status` 隔离工作树复现并修复。父任务在断线结算时能确认唯一子对话的，重启后不重复创建分支。丢失的原生结果按错误处理，并把子代理 ID 告知模型。尚未提交或发布。

## 来源

[上游 #244](https://github.com/leookun/cursor-byok/issues/244) 与 [#504](https://github.com/leookun/cursor-byok/issues/504) 都开放且无评论。#504 报告有步骤重复，但未提供能证明本次分支故障的原始会话。这是对[本地 Task 分支](2026-12-15-issue244-fork.md)的独立补修。

| PR | 复核的 head | 处理 |
| --- | --- | --- |
| [#245 编排工具](https://github.com/leookun/cursor-byok/pull/245) | `a29f7190b2cdc724515cfe55c3ee481b41cc321c` | 仍开放，无评论或审查。沿用[原评估](2026-11-27-issue244-orchestration-check.md)，在 Rust 现有 Task 路径实现 |
| [#424 中断后保留输出](https://github.com/leookun/cursor-byok/pull/424) | `9def2906ee87baa3c127662c560044bb40e480d7` | 仍开放，无评论或审查。已有[实际结果的收取与恢复](2026-12-15-issue172-stop.md)继续保留，本次处理没有收到结果的情况 |

## 复现与修复

[客户端函数探针](reproductions/issue244_fork_replay.mjs)校验本机 Cursor 3.34.8 Glass 哈希，提取实际缓存和重放目标选择函数。同一执行器的并发调用和成功后重传都只创建一次。换新执行器后，普通 Task 能按工具 ID 找到已有子代理，带 `forkAgentId` 的 Task 跳过查询，替身记录第二次创建。探针没有证明原生窗口每次断线都会换执行器。

[服务回放](reproductions/issue244_fork_disconnect.py)在两条 Connect 连接上运行父子对话。第一次测试先完成子运行，故意不交付原生 Task 结果，关闭父流。旧版把子运行记作 root，父工具状态为 unfinished，服务重启后重传原检查点会再次发出分支请求。另用写锁复现父任务等待结算时子运行先登记，事务外的查询漏掉该子运行。

```text
父对话发出 Task(resume="self") → 客户端复制父历史 → 子连接携带父请求和工具 ID
  → 核对活动父运行、待处理批次、角色、提示、根提示、摘要和回合 → 子运行登记父运行与工具 ID
父流断开 → 关闭收件通道 → 在同一 SQLite 写事务内查询子运行并结算调用
  ├─ 唯一已登记子对话 → 保存带 ID 的错误，不生成成功卡片 → 重启恢复不重派
  └─ 未确认或有歧义 → 保存未完成状态 → 恢复可重试
父运行完成结算 → 传输关闭。子连接独立结束
```

```text
server/
├── build.rs                                # 新增 SQL 文件时重新嵌入迁移清单
├── migrations/0025_index_subagent_parent_task.sql  # 仅索引子运行的父运行、调用和对话 ID
├── src/
│   ├── cursor/compile/fork.rs              # 验证分支与本轮父任务的关联
│   ├── cursor/conversation/runtime.rs      # 断线等待运行完成结算
│   ├── cursor/checkpoint/recovery.rs       # 按相同批次恢复已结算的调用
│   ├── model/tool.rs                       # 向模型说明缺失的结果和已有子代理 ID
│   ├── run/interruption.rs                 # 区分用户停止和断线
│   └── store/
│       ├── runs.rs                         # 查询活动 Task 和唯一子对话
│       └── tool_rounds.rs                  # 比较待处理批次，在写事务里确定是否可重试
└── tests/issue172_repro/fork.rs            # 复制历史、断线、重启和错配对照
```

## 验证与限制

- Chat、Responses 各验证子运行已结束和仍在等待模型两种时序。共四组，每组重启一次，重传同一待处理检查点两次。每组只有一次子运行，模型每次只看到一份错误和一个子代理 ID，未保存虚假的成功卡片。等待模型的组在确认父流取消和错误落库后才放行子模型。
- [前后台分支与续跑](reproductions/issue244_fork.py)四组及[停止与回执同批](reproductions/issue172_stop.py)的 self 前后台四组通过。后者只模拟收到原生结果。六种错配对照覆盖历史、工具批次、调用 ID、提示、角色和缺失父请求。子连接仍能单独执行，父工具可重试。
- 临时库从第 24 版升级。索引前查询计划为 `SCAN runs`，升级后使用 `runs_parent_task` 查找。原有同一子对话的两次运行仍能关联。两个不同子对话或同一父运行跨批次复用调用 ID 时不推断归属。新增迁移首次未触发重新编译，已补构建目录监听。
- 64 个 Rust 测试目标合计 1,506 项通过，逐名保留上轮 1,501 项。初轮服务库默认跳过 58 项，指定本机 Deno 和隔离 Semble 模型缓存后重跑该库，711 项全部通过。最终合计零失败、零忽略、零过滤。格式、严格 Clippy 和三个无用例的文档目标通过。

本轮保证截至父工具结算事务开始时已登记的子运行。后续另验证了[未结算时异常重启](2026-12-16-issue244-fork-restart.md)。更晚才到达的子请求、缺少可靠关联的分支、真实客户端重连策略与实际供应商未验收。未实现跨代理完整投递与 Projects 编排。保留 #244 和 #504 的原状态。
