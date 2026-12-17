# #244：当前跨代理通信契约

2026-12-11，代码基线 `109d154c`。上游 #244 仍 OPEN、无评论，最后更新为 2026-08-01；原提案针对 Cursor 3.14.7。当前安装版为 3.34.8。本轮确认现代 `SendToAgent` 的原生卡片、角色及展示分支，**没有完成消息投递实现**，#244 保持部分完成。

## 当前证据

```text
Cursor.app/Contents/Resources/app/                 # 已安装客户端，只读检查
├── out/vs/workbench/workbench.desktop.main.js      # 协议描述与原生卡片投影
└── extensions/cursor-agent-host/dist/9972.js       # 代理角色、工具元数据与提示词
仓库/
├── protocols/cursor/agent_v1.proto                # 当前本地协议；尚无 SendToAgent 消息族
├── server/src/cursor/tools/send_message/           # 根项目向用户输出；没有跨代理投递
└── docs/history/issues/                           # 本次探针、机器证据和验收边界
```

Workbench SHA-256：`73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9`。
Agent Host 模块 SHA-256：`5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c`。

从 Workbench 原文件提取并调用七个协议描述工厂，确认：

- `ToolCall.send_to_agent_tool_call` 是字段 **74**，不是 `task_tool_call` 的协议别名。
- 参数字段 1–7 分别为工具调用 ID、代理 ID、消息、投递方式、标题、可选模型、关联任务键。
- 成功结果包含 worker ID、实际投递方式、消息、可选收件人及可选 action-required；收件人类型区分主代理与项目会话。错误结果是独立分支。
- 当前 `ExecServerMessage` / `ExecClientMessage` 描述保留 Subagent 执行字段，但没有 `send_to_agent` 字段。这只排除了该版本这两个消息中的直接同名执行入口，不能推断所有 RPC 或动态注册入口均不存在。

Agent Host 静态工具元数据将 `SendToAgent` 归于 `agents` 能力，允许 coordinator/worker 两种角色。该模块的 worker 提示词要求通过 `parent` 汇报，说明成功结束没有自动完成通知；这属于原生提示契约，**不是已验证的服务端授权检查**。模块还通过 `cloudCoordinatorToolsEnabled` 等配置生成协调器提示，不能仅开启旧版 Statsig 门就视为完整实现。

## 隔离行为验证

直接调用从安装包提取的六个展示函数，消息构造器用无副作用的替身；没有启动 bundle、操作 Cursor UI、调用云端或发送真实消息。九项场景全部通过，且断言输入卡片未被修改：

| 场景 | 当前原生函数结果 |
| --- | --- |
| 已知子代理的成功后续消息 | 展示为 Cloud Task，后台原因是 queued follow-up |
| 明确不属于已创建子代理的收件人 | 保持 SendToAgent 卡片 |
| `parent` 别名 | 标记父代理，不填子 Task 的 agent ID |
| 明确的父代理 ID | 同样标记父代理 |
| 参数 ID 为空、结果提供 worker ID | 用结果 ID 展示后续任务 |
| 向主代理投递普通消息 | 保持消息卡片，标记主代理回复 |
| 向主代理投递 progress | 保持消息卡片，不标记为主代理回复 |
| 项目会话收件人 | 保持消息卡片，提取消息内容，不变成子任务 |
| 投递失败 | 保留原错误文本，不产生成功结果 |

```text
模型工具调用
  → 角色/收件人授权与实际投递      [尚未定位并验证执行处理器]
  → SendToAgent 成功或错误卡片     [当前协议已提取]
  → 原生展示函数                  [九项隔离验证通过]
      ├─ 子代理后续任务
      ├─ 父代理消息
      ├─ 主代理消息/进度
      └─ 项目会话消息
```

展示投影不证明代理确实收到消息，也不证明新的 Run 已开始。将所有分支映射为 `SubagentArgs{resume_agent_id}` 会遗漏父代理、主代理和项目会话的身份及消息语义，因此不直接移植旧 PR #245 的映射。

## Task 门控与工具注入续查

随后在同一版本 Agent Host 中追踪到：`PZ` 调用配置注入的 `toolsGenerator`；默认配置由 `ige` 选择 `age` 工厂，通用执行层再调用工具对象的 `execute`。默认工厂范围为 UTF-16 偏移 2696994–2723427；此范围没有直接出现 `SendToAgent` 名称，但仍有依赖函数与动态工具入口，因此不能据此断言本地或云端没有执行器。

从原文件提取 Task 准入谓词，增加四项隔离调用，全部通过：

| cloudCoordinatorToolsEnabled | cloudCoordinatorTaskEnabled | 该谓词允许 Task |
| --- | --- | --- |
| false | false | 是 |
| false | true | 是 |
| true | false | 否 |
| true | true | 是 |

这仅覆盖两个布尔开关组合，不覆盖嵌套深度限制或工厂的其他条件。结果说明：单独开启协调器工具可能排除已有 Task，不能把开门控当作跨代理投递修复。当前探针合计九项卡片行为、四项 Task 门控及七个协议描述；仍未操作真实代理或验证消息送达。

## 2026-12-12 当前安装包的静态分析复核

当前 `/Applications/Cursor.app` 清单版本仍为 3.34.8。Workbench 哈希仍为 `73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9`，Agent Host `9972.js` 哈希仍为 `5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c`；前述逐函数/描述符探针因此仍适用于当前这两个文件。

另使用 REA 6.9.0 与本机现有 Node 24.22.3，只读分析当前安装目录。选择 Workbench 单文件后，1 GiB 堆在 parse 阶段耗尽；提高到 2 GiB 后在 static 阶段耗尽。后一份部分 Evidence 记载 4261 个未选文件、图覆盖不完整、动态关系未知，故不将分析器未产出的 SendToAgent 调用图当作“没有处理器”的证据。Agent Host 文件条目的局部解析只得到低置信度 unresolved `require`，没有形成工具执行调用链。完整部分 Evidence 与命令输出保存在当前 worktree 忽略目录 `.task/issue244-send-to-agent/`（`cursor-3348-evidence.json`、`workbench-evidence.json`、`analyze.log`、`workbench.log`）。不再提高堆或重复相同分析。

当前仓库 `server/src/cursor/tools/tool_call_dispatch/mod.rs` 仍只分发本地 Task 等已知工具，未注册 SendToAgent；这与前述已哈希锁定的本地协议/原生展示探针相符，但仍无法回答 Cursor 云端是否有动态执行入口。未启动/操作 Cursor、未发网络消息，未改生产代码。

## 复跑和覆盖边界

运行 `node docs/history/issues/2026-12-11-issue244-send-to-agent-probe.cjs`，默认写入 `/tmp/issue244-send-to-agent-evidence.json`。探针校验两个安装包文件的完整 SHA-256，版本变化后会拒绝继续。仓库保存了本轮机器证据（原始材料仅本地保留）与[探针源码](2026-12-11-issue244-send-to-agent-probe.cjs)。探针开发时修正过跨 VM 数组比较和枚举名称，属于夹具错误，不计为生产故障复现。

REA 沿用相同 Workbench 的前轮分析（父 Evidence `ev_3453382abf3355cad838a5b339839be159b00efa7ac9e29eed69af865c23f446`，此前受内存限制），并对新定位的 Agent Host 模块执行单文件静态分析：父 Evidence `ev_18927dd4ed889fce3b679a2980edcbfaae2e8b77181d48ed3f11341c9302e411`，摘要 `ev_96ab3ccc20c71423cb3677f3e5f122d029a57fec0ccf4ec88a877da504bafa20`。后者正常退出，但语义节点/未知项各达到 20000 上限，别名选择达到 512 上限，4261 个其他文件不在分析范围；不能将摘要分页完整等同于完整调用图。完整临时结果位于 `/tmp/issue244-send-agent-rea-evidence.json`，摘要位于 `/tmp/issue244-send-agent-rea-summary.json`。精确字段和行为结论来自上述原文件工厂及函数探针，不来自不完整图中的“无匹配”。

下一步需要定位实际工具注册、投递服务及授权边界，再验证 worker/parent/project session 的接收、运行中排队和结束后唤醒。当前证据不足以证明本地服务可完成这条链路，也不足以断言它一定只能由云端提供。本轮没有加空壳工具、没有伪造成功结果、没有修改生产协议或恢复旧模式；未重跑 Rust 历史测试、未推送、触发 Actions 或发布。
