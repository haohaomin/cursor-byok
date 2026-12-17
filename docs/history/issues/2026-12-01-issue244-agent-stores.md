# Issue #244：Agent Store 挂载上下文

2026-12-01。已复现并修复“客户端提交了挂载路径和只读属性，但模型上下文缺失”的独立缺口。本地验证、PR CI、合入与发布均已完成；#244 保持部分完成。

## 触发、基线与实际结果

- 上游 [#244](https://github.com/leookun/cursor-byok/issues/244) 仍 OPEN，旧提案面向 Cursor 3.14.7；当前原生对照为已安装的 Cursor 3.31.15。
- 基线 `8a63edf`（v1.2.32），`RequestContextEnv.mounted_agent_stores` 已在 protobuf 声明，但上下文编译完全忽略它。发送 self/peer/share/principal 的路径、别名和只读属性时，模型只收到原有 user_info；仅改变这些属性不会生成新 request-context。
- 五项行为测试在基线全部失败。修复后转绿；进一步发现清空列表时应明确声明没有挂载，避免仅凭缺少段落让模型沿用旧路径，该断言也先失败再修复。

## 当前实现

```text
AgentRunRequest（客户端原始路径与挂载元数据）
  → UserMessageAction.request_context / request_context_parts.dynamic_context
  → compile_context → agent_stores::compile
  → request-context:*（内容变化才追加）
  → canonical history + SQLite + Cursor checkpoint
  → provider history（稳定系统提示词；压缩只保留最新上下文）
```

```text
server/src/cursor/compile/
├── agent_stores.rs        # 40 行：投影客户端挂载路径、类别、别名和只读属性
├── context.rs            # 接入挂载段落，并保护新增结构标签
├── mod.rs                # 注册模块与测试
└── agent_store_tests.rs  # 160 行：字段、转义、更新、去重和检查点回归
server/tests/
├── compaction.rs         # 注册真实 transport 测试模块
└── compaction/agent_stores.rs # 208 行：重启、前缀及自动压缩回归
```

行数为当前完整文件实测值，包含注释、空行和测试。生产逻辑只投影客户端已经报告的条目；保持原顺序和路径，不读取服务端 HOME/cwd，不创建目录或自行挂载。空路径不生成虚假条目；未知类别标记 unspecified，不猜测其角色。路径和别名使用已有 XML 属性转义。空挂载列表明确写入“没有报告挂载”，作为可追加、可压缩保留的状态。

只读标记交给模型作为使用约束；此改动不是文件系统权限强制执行。它也不复制原生各实验门控、动态挂载或继承链接的实现。

## 验证

- 5 项编译/检查点专项、2 项真实 transport + SQLite + FakeProvider 集成，共 7 项通过。
- 集成覆盖传统 request_context 和动态 context parts；每一轮重建 TransportRegistry，从数据库和检查点恢复；相同挂载不重复，权限变化、还原与卸载只追加新消息，历史前缀、系统提示词和工具目录保持稳定。
- 自动压缩后只保留最新挂载上下文，旧挂载信息不再作为当前 request-context 出现。
- 本地 macOS 全工作区：51 个 suite、794 passed / 31 ignored / 0 failed；workspace/all-targets Clippy `-D warnings`、全仓格式与差异检查通过。PR #87 跨平台 CI 通过，主线 CI `46559468742` 为 1068 passed / 31 ignored / 0 failed；已随 v1.2.33 发布并完成资产核验。

## 原生证据与边界

Cursor 3.31.15 local-agent-runtime 中 `zue` 把已挂载 store 的路径、类型、别名和 readOnly 写入用户环境提示；`Que` 从 env.mountedAgentStores 取值并应用原生门控。这里只据此确认“挂载信息会进入模型上下文”，未声明当前实现完整复刻原生 Agent Store。

沿用相同制品身份的 REA 证据 `ev_a485fa596bb60a5bf97cc88b22f0197ca1c4331db3c49acfa96d3cc6ff31806b`，本轮补充定点源码读取与三份 bundle 哈希；证据保留文件选择范围、别名边界和 Agent Host 分析内存限制。静态代码不是实际执行。

仍未完成：真实 Cursor 挂载与文件访问、权限/冲突执行、动态挂载、继承字段、云端跨代理 SendToAgent。旧 #245 的工具别名和 Projects 模式 6 不恢复。

另发现独立的 Hook 通知候选缺口：请求声明 accept_hook_additional_contexts=true，但当前结果转换不保留 ExecClientMessage.hook_additional_contexts，ShellStream.HookContext 也被忽略。原生受控流还可能在 terminal 之后发送只有附加上下文的消息；需先复现终态时序、确定持久化/取消边界，再独立修复，未混入本次实现。

未操作正式 Cursor 安装、代理、凭据或数据库，未运行 20 分钟任务，未把 FakeProvider 当成真实供应商或 UI 验收。

[结构化证据](2026-12-01-issue244-agent-stores-evidence.json)。

交付：[PR #87](https://github.com/haohaomin/cursor-byok/pull/87)（合并提交 `f5718e5`）；[v1.2.33 发布记录](../releases.md#v1233)。

2026-12-11 续修：客户端 `inherited_from_path` 字段 5 丢失已复现并本地补齐，详见[继承信息修复](2026-12-11-issue244-inherited-store.md)。这只收尾继承元数据保留，不扩大上述实际挂载、访问、冲突或云端通信的验收结论；尚未推送/发布。

2026-12-11 后续：动态挂载能力字段 28 的丢失也已复现并本地补齐，见[按需挂载提示修复](2026-12-11-issue244-dynamic-store.md)。这是能力投影修复；真实按需挂载、授权拒绝和权限传播仍待验收。
