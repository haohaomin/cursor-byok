# #251 自定义角色在 Task 的参数定义中不可选

父对话收到自定义角色目录，但 Chat、Responses 和 Anthropic 的 Task.subagent_type 都只允许九个内置名称。客户端若传入自定义名称，服务原本可以正确派发。严格遵循参数定义的调用方却不能生成这个值。

- [静态工具清单](../../../server/prompt/cursor/tools.json)保留内置角色说明，类型使用字符串，明确从最新目录原样选择自定义名称。未把运行时目录写入工具定义。
- [目录投影](../../../server/src/cursor/compile/context.rs)在清空目录时也发出空的 subagents 节，标明旧名称已失效。名称和描述放在上下文中，父模型不接收子角色正文。
- [工具摘要](../../../server/tests/prefix_stability.rs)按七份模式清单和有序参数重新计算。仅含 Task 的 Agent、Ask、Plan、Debug、Multitask 发生预期变化。
- [角色测试](../../../server/tests/subagent_admission/custom_roles.rs)先复现枚举排除问题。修改后，准入及角色 24 项、前缀 13 项、子代理模型上下文 2 项、用户 Hook 50 项均通过，服务二进制编译通过。
- [三种协议的实际请求](reproductions/issue251_task_schema.py)各四轮。My-Inspector 只读、my-inspector 可写，服务重启后切回首个角色，再清空目录使用 generalPurpose。12 次模拟派发通过。检查工具、系统指令、模型历史和只读标记。Anthropic 按角色和内容块比较，允许末尾缓存标记移动及相邻同角色消息合并。

上次[角色恢复](2026-12-17-issue251-restart.md)对应 1,625 项工作区测试。此后新增一项测试、调整目录和静态工具定义，交接前仅复跑了以上专项。接手后应复跑工作区测试、严格 Clippy 和文档测试。没有真实模型自主选择自定义角色或原生 Cursor 验收证据。
