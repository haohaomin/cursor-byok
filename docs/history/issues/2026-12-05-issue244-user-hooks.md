# Issue #244 续修：用户消息上的 Hook 上下文

2026-12-05。核对当前 Cursor 3.33.23 时发现，客户端在 `UserMessage.hook_additional_contexts` 中携带的内容被 BYOK 丢弃。Agent Store 冲突提示可以通过此字段到达用户回合，因此这会让模型继续处理任务时看不到已收到的冲突信息。它是 #244 的一个独立缺口，不代表完整跨代理编排已实现。

当前状态：四项失败基线已复现并修复；六项输入链路专项、66 个原生纯函数对照用例通过。首轮工作区全量 64 个 suite / 1053 passed / 0 failed / 51 ignored，Clippy 和格式检查通过；PR #126 审查后另补手动摘要入口并增加失败/重试回归，最终全量检查与交付进行中。真实 Cursor Hook 触发尚未验收。

## 输入路径与修复

```text
server/src/cursor/compile/
├── hooks.rs           # 按用户 Hook 契约过滤、转义和渲染内容
├── run.rs             # 新回合及 prepend_user_messages 的输入投影
└── break_messages.rs  # 运行中消息、UserContext 注入和事件身份编译

UserMessage（原始 text + Hook 列表）
    → 对应 runtime 事件的正文
    → 语义事件 ID → SQLite 持久化 → provider history
    → Cursor 检查点编码 → 重启后按已保存正文恢复
```

- Hook 属于当前用户事件，不进入静态 system prompt 或 request-context。未发生压缩时，后续请求保持之前的完整历史前缀；重复输入复用原消息和时间戳。
- 新请求、运行中 `UserMessageAction`、`InjectContextAction.UserContext` 均读取该字段。前置消息即使没有正文，也会保留有效 Hook。
- 每条内容分别裁剪首尾 ECMAScript 空白；空白或超过 10,000 个 UTF-16 单元的内容不投影。合法条目依序包在独立 `system_reminder` 中，内部同名标签按原生规则加下划线，已转义标签保持原状。
- `/summarize` 携带的普通或前置 Hook 先保存为独立 runtime 事件，再送入摘要输入；供应商失败后通知仍在检查点中，相同输入重试复用该事件。
- 只修改 Hook 内容时，新的语义事件 ID 会区分修改后的输入；相同输入的重试仍然幂等。自动压缩把旧 Hook 随旧回合送入摘要，新回合 Hook 保留在摘要外。
- 既有工具结果 Hook 的 32 KiB 字节预算及 Shell 尾部处理不变；用户 Hook 和工具结果 Hook 在原生客户端中是不同契约。

## PR #126 审查补修

Sourcery 指出手动摘要特殊入口跳过正常消息编译。已在首版提交 `912e7fc55f94423b4607a90637a8170d927e3528` 复现：摘要模型收到零条前置 Hook。补修只在请求有有效 Hook 时追加摘要输入，并覆盖首次摘要失败、原检查点重试、精确历史和成功摘要。

另一条意见假定 `BackgroundTaskCompletionAction` 可改变 Hook 内容。现有协议没有此字段，`insert_messages::project` 构造的合成用户消息也没有 Hook；初版在 `compile_background` 中新增的调用不可达，已删除。后台通知继续使用既有事件身份，不增加会重复唤醒任务的重试规则。两条意见均记录在本地文档，未发布评论或触发机器人评论。

## 证据与验证边界

基线 `f38c2cc03b58e1f3d3757cd22b34f8af78a2f7f9` 中，协议已声明字段 21，但编译器没有读取它。四项失败基线分别覆盖普通/前置消息、SQLite 与检查点恢复、运行中投递、内容边界；失败均表现为模型输入缺少 Hook，而非连接或审批错误。

专项使用真实 transport、SQLite 和检查点投影，供应商与客户端输入为夹具。覆盖 Agent/Ask/Plan/Debug、普通自定义 Hook 和 `agentStoreConflict`、空白/纯 Hook 前置消息、多字节字符长度、标签转义、重复插入、输入修改、重启恢复及压缩。它们证明接收和投影行为，不证明真实 Cursor 已产生通知或模型会正确处理冲突。

当前安装包版本是 **3.33.23**。`cursor-local-agent-runtime/dist/main.js` SHA-256 为 `8c1cea51a2904a06190ca2b58db0d8ca763e4fbb42a6a88680d5289e791fb344`。定向 REA 分析的原始证据 ID 为 `ev_749b4b9e3c5c7ebe4eeabc38c55587bc5aa42522a46e83832956b056d3f8540f`；只选定清单和 bundle，未覆盖其他 62 个文件，且存在别名/语义节点保留上限。静态源码显示，原生用户渲染器遍历该字段，在普通 Hook 开关关闭时仍保留 `agentStoreConflict`。

另外仅提取并运行无外部依赖的 `bG/wG` 格式化函数，生成 66 个合成输入的预期输出，存为固定回归夹具。没有执行整个安装包或修改 Cursor 安装。字符范围、哈希、REA 限制和失败基线见[结构化证据](2026-12-05-issue244-user-hooks-evidence.json)。

#244 的云端跨代理通信、实际 Agent Store 挂载、冲突屏障与真实通知验收继续保留为未完成。#155 的二十分钟测试仍按用户要求跳过。
