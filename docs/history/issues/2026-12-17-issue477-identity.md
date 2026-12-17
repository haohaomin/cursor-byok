# #477 空消息 ID 的子代理在重启后收到不同输入

在 `111231ca` 上的本地开发树复现。客户端没有传入检查点和消息 ID 时，改正文或增加一条要求会让第二轮从第一轮之前开始。修复仅改变子代理启动入口的缺省 ID。Windows 原报环境的卡住原因仍待确认。

## 复现

[回放脚本](reproductions/issue477_identity.py)在临时 HOME、独立 SQLite 和本地 HTTP 模型上运行。先发送 FIRST_JOB，重启服务后发第二条，再次重启后重传第二条。每次都用不同的传输标识。模型按脚本返回 Done。

| 两种上游协议各测一次 | 改动前的第二次请求 | 改动后和重传 |
| --- | --- | --- |
| 省略快照且更换正文 | 检查点只剩一个回合，模型丢失 FIRST_JOB 和 Done | 两个回合，前缀完整 |
| 省略快照且增加前置要求 | 两条运行时记录，当前分支只见一轮，缺 Done | 两个回合，增加的要求出现一次 |
| 带首轮快照更换正文 | 两个回合 | 两个回合 |
| 带首轮快照重复同文 | 原有回归覆盖 | 第二次输入另起一轮，重传不增加第三轮 |
| 省略快照，仅更换图片 | 新增对照 | 图片变化进入第二轮，相同内容改用带数据的 Blob 引用重传仍是两轮 |

```text
server/src/cursor/compile/
├── run.rs             # 缺 ID 时用客户端位置、正文、Hook、补充要求、选区和图片摘要识别输入
├── break_messages.rs  # 构造实际送给模型的用户消息
└── images.rs          # 校验图片并按引用读取内容
```

运行 `cargo test -p cursor-server --test subagent_admission --test prefix_stability` 及 `cargo build -p cursor-server --bin cursor-server` 后执行 `python3 docs/history/issues/reproductions/issue477_identity.py`。新增的 Rust 测试修复前得到 1 轮，预期 2 轮。修复后准入 19 项、前缀 13 项、Chat 与 Responses 共 10 组及 20 次重启通过。

## 采用范围

[上游 #484](https://github.com/leookun/cursor-byok/pull/484) 的父任务头处理和 [#515 原审查](../pull-requests/2026-10-28-pr515-check.md)的结论保持。单个父任务头仍保留，空父任务头仍拒绝。已有消息 ID 时沿用显式身份，主对话和运行中追问仍要求有效 ID。

完全相同的输入、相同位置且没有身份线索时仍按重传处理。用例只验证本地服务端的检查点和模型请求。没有验证真实供应商、Windows 客户端或作者的界面。
