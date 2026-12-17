# #172、#244 前台工具转后台和停止后追问

2026-12-16，在基于 `111231ca` 的隔离工作树上复现。客户端已接受的后台任务原先会被停止动作覆盖成取消，换连接追问时也可能漏掉已经保存的结果。开发版修正了这两处问题。未提交或发布。

## 来源和边界

- [#172 中断丢结果](https://github.com/leookun/cursor-byok/issues/172)、[#244 任务编排](https://github.com/leookun/cursor-byok/issues/244)、[#301 Shell 输出](https://github.com/leookun/cursor-byok/issues/301)和 [#337 追问](https://github.com/leookun/cursor-byok/issues/337)有相关症状。本次独立复现不证明原报告有相同触发条件。
- [#424](https://github.com/leookun/cursor-byok/pull/424) 的 head 为 `9def2906ee87baa3c127662c560044bb40e480d7`，[#245](https://github.com/leookun/cursor-byok/pull/245) 为 `a29f7190b2cdc724515cfe55c3ee481b41cc321c`。沿用[断线恢复审查](2026-12-16-issue244-fork-disconnect.md)的采用结论。本次处理客户端在本地确认转后台后附带的回执。
- [客户端探针](reproductions/issue172_background.mjs)校验本机 Cursor 3.34.8 Glass 的 SHA-256 为 `a414e3b65da453c93c62fa4d8ab9051c73ecb5e604f20006a6e5a7f1144b711b`，单独执行交接与动作写入函数。五个模拟候选中，仅两项有可用回执并写出通知。Task 没有子代理 ID。自动转后台受客户端模式和开关控制，本机代码在 localMode 跳过自动转换。没有操作原生窗口或使用真实供应商。

## 输入和恢复

```text
本地执行器确认 → BackgroundShellAction 或 BackgroundSubagentAction
  → 服务接收通知，继续等待工具回复，不重复要求客户端转后台
  → CancelAction 或同一连接的新消息携带回执
      ├─ 当前批次唯一、工具类型匹配 → 只结算一次，优先采用已有真实终态
      └─ 只有通知、类型错误或调用不唯一 → 不据此结算
  → 停止时保存结果，普通取消仍中止未确认的 Shell 并丢弃尾部 Hook
  → 重启后新的用户消息附停止前的待处理检查点
      ├─ 已停止的同一运行，原回合、历史和工具批次完整匹配 → 恢复已结算结果
      └─ 参数或用户回合改变、缺少提交记录 → 不从该批次导入结果
```

[独立服务](reproductions/issue172_background.py)在修改前收到两种后台通知均报 `invalid_argument`。只发送回执会丢失结果。初步修复后，重启再追问仍能复现数据库有结果、模型收到零条工具输出。第一次全量回归另发现普通停止遗漏 Shell 中止指令，已收紧到仅匹配回执可以确认尚未关流的终态，原有取消用例保持不变。

```text
server/src/cursor/
├── conversation/runtime.rs             # 接收转后台通知，按顺序交付停止信号与回执
├── conversation/output.rs              # 提交已经收到的工具结果，再停止原运行
├── conversation/output/injection.rs    # 排除重复输入后收取追问携带的回执
├── conversation/task.rs                # 跳过已收到后台回执的 Task
├── tools/runtime/interruption.rs       # 匹配活动执行与回执，保留已有终态
├── tools/codec/interrupted.rs          # 编码 Shell 输出及 Task 后台状态
├── compile/run.rs                      # 选择新输入的历史起点
├── checkpoint/builder.rs               # 缺少子代理 ID 时仍按父工具登记，不捏造子对话
├── checkpoint/turns.rs                 # 分支及恢复共同核对前序回合、用户消息和步骤前缀
└── checkpoint/recovery.rs              # 校验本地停止记录和当前分支上的完整工具批次
```

新连接不根据追问自带的回执生成模型结果。仅在没有活动运行、候选批次已全部提交且最后一次提交就是当前已取消或失败运行的末尾时，按原时间、助手内容、调用 ID、名称、参数、历史及用户回合核对。显式 Resume 仍按原有[中断恢复规则](2026-12-15-issue172-stop.md)处理。

## 验证

- Chat、Responses 各 15 组，共 30 组。覆盖停止、同连接追问、无通知但有回执、只有通知、错配、重复、真实终态、Shell 失败和重启换连接。成功的 Shell 只出现一次输出、终端路径和编号。无子代理 ID 的 Task 只说明已转后台、最终结果待定。
- [任务卡片回放](reproductions/issue244_task_cards.py)覆盖直接后台和前台转后台，两种协议共 4 组。每组重启两次并解码 7 个检查点。隔离的客户端显示函数依次给出运行中、运行中、成功、成功、错误、错误、取消。第一张转后台卡片没有子代理 ID，后续通知补上，原工具步骤没有重复。
- [停止回放](reproductions/issue172_stop.py)14 组、[实时追问](reproductions/issue172_steer.py)每种协议 4 次、[混合编辑](reproductions/issue172_stop_edit.py)6 组通过。混合编辑覆盖省略检查点续跑、旧检查点续跑和旧检查点追问。每组保留一条成功编辑、两条取消结果和同一份原文与修改后快照。追问另起一个用户回合，未重派工具。
- Rust 64 个测试目标共 1,534 项通过，逐名保留前轮 1,527 项。新增两项回执匹配、两项后台恢复和三项旧检查点追问与错配测试。严格 Clippy、格式和三个无用例文档目标通过。

仍未覆盖跨代理完整通信、任务未登记时的真实客户端重连、原生停止和撤销按钮。原 Issue 状态保留。
