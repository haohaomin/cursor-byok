# #244、#251 运行中的追问切换了子代理角色

2026-12-17，本地基线 `111231ca` 加隔离工作树改动。[#244](https://github.com/leookun/cursor-byok/issues/244) 的编排范围和 [#251](https://github.com/leookun/cursor-byok/issues/251) 的自定义角色相关。此前的角色与面板发布记录保持。此次复现发生在模型请求中后续的用户消息，和首轮角色选择分开验证。

## 实际收到的文字

使用[独立回放](reproductions/issue244_live_role.py)。主对话或子代理先发一次 Read。客户端同批返回结果并两次提交相同追问。逐组检查 Chat 和 Responses 收到的最后一条用户消息、交付确认次数及 SQLite 工具结果，重启后再比较已发送前缀。

| 观察位置 | 修复前 | 修复后 |
| --- | --- | --- |
| 子代理运行中收到追问或用户注入 | 4 组初始为 Task，追问出现主 Agent 提示 | 4 组两次都是 Task |
| 主对话 | 4 组都是主 Agent | 4 组仍是主 Agent |
| 上下文注入 | 4 组丢失输入自带的提醒 | 提醒和 Hook 各一次 |
| 普通追问 | 两段前置文字之间出现字面量 `\n\n` | 段落间使用真实空行 |
| 首轮前置消息与提醒 | 新增 Rust 回归先失败，结构结束标签原样进入模板 | 只转义输入中的结构结束标签，保留模板和 Hook 的包装 |

```text
server/src/cursor/
├── compile/
│   ├── run.rs                        # 按运行角色选择首轮和后续模板
│   └── break_messages.rs             # 统一前置消息、提醒、换行和结构标签处理
└── conversation/output/injection.rs   # 按本轮有效模式更新编辑权限，另传提示词角色

首轮 → 原有模型前缀 → 追问或用户注入 → 同一角色继续 → 重启复用历史
```

[运行中追问](../../../server/tests/user_hook_context/live.rs)覆盖连续两种输入。六组专项共 169 项通过。另跑[只读角色](reproductions/issue251_readonly.py) 8 组、[准入重试](reproductions/issue477_admission.py)及[空 ID 子代理](2026-12-17-issue477-identity.md) 10 组。64 个 Rust 目标共 1,603 项通过，较上一轮新增两项，无移除、无忽略，格式和严格 Clippy 通过。

本地独立修复。个人仓库 #64 的角色选择、上游 #245 的编排和 #375 的恢复上下文 采用范围保持。系统注入、只读角色、审批、动态工具和启动时的身份约束未放宽。未验证真实 Cursor、真实模型、自定义角色面板以及代理之间的消息执行。
