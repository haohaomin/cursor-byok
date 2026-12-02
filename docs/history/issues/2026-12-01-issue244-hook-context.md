# Issue #244 续修：Hook 附加上下文交付

2026-12-01。已复现并修复客户端 Hook 附加上下文在工具结果中丢失的独立缺口，包括 Shell 退出之后、响应流关闭之前的冲突通知。本地验证、分支/PR 跨平台 CI 和 Codex 审查通过，[PR #88](https://github.com/haohaomin/cursor-byok/pull/88) 已合入（`5066957`），主线 CI 已通过，v1.2.34 已发布并完成资产、签名和更新清单核验；#244 仍为部分完成。

## 触发与证据

上游 [#244](https://github.com/leookun/cursor-byok/issues/244) 的 Agent Store 协议需求仍 OPEN。挂载元数据已由本 fork PR #87 随 v1.2.33 发布，本次只处理客户端已产生的附加上下文，不实现挂载或冲突判定。

- 原始基线 `398b98a`：请求声明 `accept_hook_additional_contexts=true`，但 `ExecClientMessage.hook_additional_contexts` 与 `ShellStream.HookContext` 都未进入完成结果。三项最小协议探针均失败，模型结果仅为 `shell completed without output`。
- 续修基线 `f33f09e`：即使先补上终结事件之前的收集，Shell 仍在 Exit 立即交付结果。新增尾部时序测试失败，证明这种修补仍会漏通知。
- Cursor 3.31.15 的静态制品证据：local-agent-runtime 受控流在 `finally` 发送 `agentStoreConflict` 上下文；workbench 桥在遍历完全部结果后才发送 `StreamClose`。静态源码支持关闭边界的设计，不代表实际运行验收。

## 行为与所有权

```text
客户端 Exec 消息（按同一执行 ID）
  → runtime 收集、去重 Hook 上下文
  ├─ 普通结果：立即生成完成结果
  ├─ 编辑 Read → Write：把已收集上下文移交到写入阶段
  └─ Shell 流：Exit / Backgrounded / Rejected 等只记录首个终态
       → 继续收集尾部上下文，忽略重复终态
       → StreamClose：一次性交付结果
  → canonical ToolResult + Cursor 完成卡片
  → SQLite / 检查点 → 下一次模型请求

等待期间取消 → 清除执行和上下文，不启动额外模型请求
未收到终态就关闭 / Throw → 错误结果保留已收到的上下文
```

终态与响应流关闭属于同一次 Exec 生命周期；不启动恢复 Run，不重跑 Shell，不事后改写已发给模型的历史。未关闭的响应流仍可被取消；没有加入猜测关闭时刻的宽限计时器。仅发终态却始终不关闭的客户端属于未完成的协议流，不能当成完整交付。

```text
server/src/cursor/
├── tools/runtime.rs                   # 执行状态、Hook 收集、Shell 流收尾所有权
├── tools/codec/response.rs             # 解码、终态暂存、关闭交付、编辑阶段衔接
├── tools/tool_call_result/mod.rs       # 完成卡片与模型正文；图片持久化保留正文
├── tools/tool_call_result/gate.rs      # 复用 UTF-8 安全截断
└── conversation/runtime.rs            # Throw 错误也携带已收到的 Hook
server/tests/
├── hook_context.rs                    # 三种输入、尾部、去重、编辑、错误、取消、大小边界
├── tool_presentation/shell_approval.rs # transport、SQLite、下一次请求及检查点的交付断言
├── tool_presentation.rs               # 合成 Shell 客户端发送真实协议的关闭帧
└── tool_round.rs                      # 后台确认后关闭的协议适配
```

Hook 正文去除首尾空白，空白内容不添加提醒；提醒结构标签转义。正常工具输出仍按既有预算裁剪，Hook 使用单独的 32 KiB 正文预算并在截断时提示，避免大工具输出吞掉冲突通知；外层提醒标签保持完整。原始 Hook 元数据保留在原生工具卡片中。这个局部结构转义不是完整的提示词注入防护。

## 验证与范围

- 原始三项失败探针，以及补修中新增的尾部时序失败，均已转绿。
- 9 项 Hook 协议回归通过；相关工具执行/呈现测试合计 64 项通过。
- 图片 Blob 持久化保留 Hook 的专项单元测试通过。
- 新增 transport 集成断言覆盖：Exit 后仍不调用模型，尾部通知经关闭后只进入一次 SQLite 结果、下一次模型请求和原生检查点卡片；等待关闭时取消不交付 Hook。
- 全工作区：52 个 suite，806 passed / 31 ignored / 0 failed；workspace/all-targets Clippy `-D warnings`、格式及差异检查通过。

以上使用合成 protobuf 客户端、真实服务端 transport/SQLite 和 FakeProvider。没有运行真实 Hook、Agent Store 挂载、供应商或 Cursor UI；未改正式 Cursor 安装。Agent Store 冲突如何产生、客户端审批及实际权限强制执行仍未验收。#155 仍保持“完成一半”，没有运行 20 分钟任务。

[结构化证据](2026-12-01-issue244-hook-context-evidence.json)。
