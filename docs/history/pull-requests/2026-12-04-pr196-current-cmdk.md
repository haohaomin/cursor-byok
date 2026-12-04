# PR #196 / Issue #36：当前 Ctrl+K 入口与旧补丁边界

日期：2026-12-04。基线 `69cc223955641919dd53a66350e1eef3a9dfbf32`；本机 Cursor 3.31.15。来源 [上游 PR #196](https://github.com/leookun/cursor-byok/pull/196)，固定 head `f5c76d330068d5907c04eb0b9efc63a587009592`。

**不采用旧 CmdK/StreamEdit 补丁。当前客户端已把编辑器和终端的 Ctrl/Cmd+K 重定向到 Agent；补齐旧 RPC 不能单独恢复原快速编辑界面。本轮没有生产代码改动，也不把旧的独立终端生成需求标为已完成。**

## 原需求与补丁

[#36](https://github.com/leookun/cursor-byok/issues/36) 报告 Ctrl+K 连接错误，希望继续在终端用自然语言生成命令。正文未提供版本或请求样本，唯一评论同样要求适配。

#196 仍 OPEN、非草稿，无审查、评论或 CI；21 文件、+1908/-52，涉及旧 Go 服务端和 Vue 前端。它新增 CmdK、StreamEdit、终端生成、上下文重传/排序，以及独立模型选择器。正文的八项验收均未勾选。`git apply --check` 在当前仓库失败，旧 frontend/internal/prompt 路径已不存在。

补丁的模型选择还会在显式模型解析失败后尝试独立设置、最近 Agent 模型和第一渠道，并修改旧 Glass 门控。这里只记录源码行为，没有在旧 Go 应用运行它；不把“有协议类型”或“无冲突”作为可直接采用的证据。

## 当前客户端证据

只读核对已安装应用的 `workbench.desktop.main.js` 和 `workbench.glass.main.js`，保留完整文件 SHA-256 与提取字节范围。

- 两个包都定义 `cursor.cmdK.redirectToChat`，标题为“Add Selection to Agent”。处理函数调用 `aichat.newchataction`，首次显示一次迁移提示。
- 注册的 Ctrl/Cmd+K 条件包含编辑器或终端聚焦，并受包中上下文条件限制；不能据此声称所有窗口模式一定触发。
- 旧 `cursorai.action.generateInTerminal` 与 `aipopup.action.modal.generate` 都注册为上述重定向的别名。
- IDE 中 `aichat.newchataction` 经 Open Chat 动作进入 `composer.startComposerPrompt2`；其源码按当前聊天、聚焦及已有选区决定是否插入选区。这不是无条件新建会话，也不是按键后立即发起模型请求。
- 包中仍保留旧 CmdK protobuf 和客户端构造器，不能由这些声明推断快捷键仍调用旧 RPC。

使用 REA CLI 解析两个精确提取片段，Evidence ID 为 `ev_b7be5d00e06833715a439e798602353d2b896a12f791512bcf44ca56f84969ab`；两文件解析成功、无语法失败。这个范围的图完整不代表整包分析完整，外部服务和全局变量的语义仍未知。MCP 未连接，使用已有 CLI 与已安装的受支持 Node；没有修复 MCP 配置、安装分析引擎或修改 Cursor 文件。

## 当前执行路径

```text
Cursor 3.31.15
  Ctrl/Cmd+K 或旧命令别名
    → redirectToChat → Open Chat → 打开/切换聊天并按状态插入选区
    → 用户提交请求后形成 AgentRunRequest.selected_context
BYOK
  server/src/api/cursor/{handlers,bidi}.rs       # 按请求模型路由 Agent 输入
    → cursor/compile/context.rs                 # 投影代码/终端选区
    → cursor/compile/break_messages.rs          # 将选区附到本轮用户内容
    → run/engine.rs → provider                  # 所选模型处理请求
    → cursor/conversation/output.rs            # 结果、检查点与客户端输出

旧 CmdK / StreamEdit 路径
  → 当前 handlers.rs 的官方透传                # 没有本地快速编辑处理器
```

## 验证及未完成项

- 原始重定向处理函数在隔离宿主替身中执行：两个包 × 两种平台提示分支 × 直接动作/两个别名，共 12 项通过。确认命令目标、编辑器/终端条件的结构和提示只显示一次。没有执行真实按键、打开窗口或调用官方服务；非 macOS 提示分支不是 Windows/Linux 实机验收。
- 两项临时端到端探针通过：合成代码选区及终端选区经 Agent 传输、编译、检查点 ACK，完整且只出现一次地进入 FakeProvider；远程 URI 与中文内容保留，不触发工具执行。它们不证明真实客户端一定上传选区，也不证明模型实际按需编辑或生成正确命令。
- 临时测试逐字节比对后从测试目录移除，原文件与日志摘要保留在证据目录；未改生产代码、未重复全工作区测试、未调用付费模型或正式账号。

本轮完成当前客户端契约与原补丁采用决策。真实 Ctrl/Cmd+K 的聚焦、选区插入和模型处理尚未验收；旧版独立行内快改、终端 Generate-in-Terminal、专用模型选择器仍未提供。#36 保持未完成；不恢复过时客户端路径，不以 Agent 入口替代原需求的完成标准。

[结构化证据](2026-12-04-pr196-current-cmdk-evidence.json)。
