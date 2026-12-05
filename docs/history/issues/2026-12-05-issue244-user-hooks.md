# Issue #244 续修：用户消息上的 Hook 上下文

2026-12-05。核对当前 Cursor 3.33.23 时发现，客户端在 `UserMessage.hook_additional_contexts` 中携带的内容被 BYOK 丢弃。Agent Store 冲突提示可以通过此字段到达用户回合，因此这会让模型继续处理任务时看不到已收到的冲突信息。它是 #244 的一个独立缺口，不代表完整跨代理编排已实现。

当前状态：首次输入链路的四项失败和手动摘要入口的一项失败均已复现并修复。最终代码通过六项输入专项、48 项压缩回归、66 个原生纯函数对照；本地工作区 64 个 suite / 1054 passed / 0 failed / 51 ignored，workspace/all-targets Clippy `-D warnings` 与格式检查通过。最终分支/PR/主线 CI 和 Docker 检查全部通过，[PR #126](https://github.com/haohaomin/cursor-byok/pull/126) 已合入；v1.2.63 已发布，全部资产、签名和更新清单核验通过。真实 Cursor Hook 触发尚未验收。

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

## 合入与发布

- 最终测试提交：`1d336234a3cfa7851320dde93601eeb7f0df2730`。首版 Codex 审查无发现；Sourcery 两项意见经补修/核实后已解决，最终提交的 Sourcery 检查通过且无新增行内意见。没有通过评论触发复审。
- [分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47508162225)、[PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47508166168)、[Docker 检查](https://github.com/haohaomin/cursor-byok/actions/runs/47508165348)、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47509600675) 全部成功。主线 Linux 工作区 1052 passed / 0 failed / 51 ignored；额外插件生命周期检查在 Linux/macOS 为 120 项、Windows 为 119 项，全部通过。
- 合并提交 `8e34c51bea157afad7d8fe7e5dc507a2dd40713d` 与最终测试提交的文件树完全相同。v1.2.63 版本提交 `e15f5e27be6bc6d3436852d10f47d80feb4579af` 仅更新五个版本文件，标签包含于 main。
- [四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47510745407)全部成功；[v1.2.63](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.63) 为正常发布，核验时为 Latest。20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单实际下载核验通过，中文发布说明已回读；未安装或运行发布包。[发布证据](../releases/2026-12-05-v1.2.63-evidence.json)。

## PR #126 审查补修

Sourcery 指出手动摘要特殊入口跳过正常消息编译。已在首版提交 `912e7fc55f94423b4607a90637a8170d927e3528` 复现：摘要模型收到零条前置 Hook。补修只在请求有有效 Hook 时追加摘要输入，并覆盖首次摘要失败、原检查点重试、精确历史和成功摘要。

另一条意见假定 `BackgroundTaskCompletionAction` 可改变 Hook 内容。现有协议没有此字段，`insert_messages::project` 构造的合成用户消息也没有 Hook；初版在 `compile_background` 中新增的调用不可达，已删除。后台通知继续使用既有事件身份，不增加会重复唤醒任务的重试规则。两条意见均记录在本地文档，未发布评论或触发机器人评论。

## 证据与验证边界

基线 `f38c2cc03b58e1f3d3757cd22b34f8af78a2f7f9` 中，协议已声明字段 21，但编译器没有读取它。四项失败基线分别覆盖普通/前置消息、SQLite 与检查点恢复、运行中投递、内容边界；失败均表现为模型输入缺少 Hook，而非连接或审批错误。

专项使用真实 transport、SQLite 和检查点投影，供应商与客户端输入为夹具。覆盖 Agent/Ask/Plan/Debug、普通自定义 Hook 和 `agentStoreConflict`、空白/纯 Hook 前置消息、多字节字符长度、标签转义、重复插入、输入修改、重启恢复及压缩。它们证明接收和投影行为，不证明真实 Cursor 已产生通知或模型会正确处理冲突。

当前安装包版本是 **3.33.23**。`cursor-local-agent-runtime/dist/main.js` SHA-256 为 `8c1cea51a2904a06190ca2b58db0d8ca763e4fbb42a6a88680d5289e791fb344`。定向 REA 分析的原始证据 ID 为 `ev_749b4b9e3c5c7ebe4eeabc38c55587bc5aa42522a46e83832956b056d3f8540f`；只选定清单和 bundle，未覆盖其他 62 个文件，且存在别名/语义节点保留上限。静态源码显示，原生用户渲染器遍历该字段，在普通 Hook 开关关闭时仍保留 `agentStoreConflict`。

另外仅提取并运行无外部依赖的 `bG/wG` 格式化函数，生成 66 个合成输入的预期输出，存为固定回归夹具。没有执行整个安装包或修改 Cursor 安装。字符范围、哈希、REA 限制和失败基线见[结构化证据](2026-12-05-issue244-user-hooks-evidence.json)。

#244 的云端跨代理通信、实际 Agent Store 挂载、冲突屏障与真实通知验收继续保留为未完成。#155 的二十分钟测试仍按用户要求跳过。
