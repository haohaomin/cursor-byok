# #444、#214 摘要后仍能读取当前分支的待办

[上游 #444](https://github.com/leookun/cursor-byok/issues/444)描述压缩后重复执行，同类的 [#214](https://github.com/leookun/cursor-byok/issues/214)反映任务未全部完成就停下。[上一轮纠正回放](2026-12-17-issue214-invalid-todo.md)验证了检查点保留待办，当时更新所需的任务 ID 由脚本直接给出。新回放把第二项 ID 随机化，模拟模型只能从本次请求找到 ID 才能发出状态更新。

## 修复前后

当摘要模型固定只输出 `DIGEST_ONLY`，手动或自动压缩后，10 组均有完整的待办卡片和依赖，模型请求却没有第二项的 ID，数据库只保存创建操作。修复后 10 组都能从当前请求读出 ID、正文，完成第二项，每组只有一次创建和一次更新。重启后两项状态都是已完成，依赖未丢失。

```text
server/src/
├── run/
│   ├── event.rs                    # 摘要成功后向当前会话请求可选的历史数据
│   ├── engine.rs                   # 手动摘要提交之前接入快照
│   └── engine/compaction.rs        # 自动和手动共用预算检查与替换顺序
└── cursor/
    ├── conversation/output.rs      # 以本次运行已合并的清单为准
    ├── checkpoint/derived.rs       # 若本轮未写待办，仅读选中检查点的本地数据
    └── todos.rs                    # 取 ID、正文、状态和依赖，转义结构标签
```

```text
摘要成功 → 读取清单 → 检查预算 → 一次替换模型历史 → 发布原生检查点
                         ↓
最新请求上下文 → 待办快照（可选）→ 原始摘要 → 当前未答输入 → 后续追问
```

只要还有待处理或进行中的任务，就保留整份清单以说明依赖和已完成事项。全部结束、清空、缺少本地数据时省略。快照受已有摘要输出额度及当前请求输入预算约束，过大则整份省略。不会为了补齐可选数据向客户端请求文件。摘要正文、原始卡片和存档仍各自保留。普通续答不改写先前快照，下一次压缩按当时状态重建。没有强制模型继续的循环。

## 证据

- [随机 ID](reproductions/issue444_checklist.py)覆盖 Chat、Responses 的自动压缩原地续答，以及自动与手动摘要后带或不带检查点重启，10 组共 18 次重启。检查后续请求前缀、卡片和 SQLite。
- [连续摘要与分支](reproductions/issue444_checklist_branches.py)覆盖回滚、在当前分支继续、完成、清空、替换，10 组、30 次重启。另一个分支、额外字段和已经清除的任务均未进入新快照。
- [三项回归](../../../server/tests/compaction/retention.rs)中两项先失败，覆盖未答消息顺序、结束标签、客户端单独提供的清单、进行中与终态、输出额度、输入预算及缺失数据。
- 复跑[待办纠正](reproductions/issue214_compaction.py) 6 组、[追问与停止](reproductions/issue337_summary.py) 24 组、[重复压缩](reproductions/issue444_repeat.py) 4 组、[实时插入](reproductions/issue444_live.py) 4 组、[超长摘要](reproductions/issue444_oversize.py) 2 组、[重试预算](reproductions/issue444_retry_budget.py) 2 组通过。

仅在隔离服务、临时 SQLite 和回环模型验证。能看到任务信息不代表真实模型一定会继续或停止重复执行。未取得原 Grok、MiMo 的请求记录，保留原完成状态及 PR #378、#353 的采用范围。

本轮全量检查覆盖 64 个目标、1,613 项 Rust 测试，新增三项、未删除既有测试。格式、严格 Clippy 与文档测试通过。
