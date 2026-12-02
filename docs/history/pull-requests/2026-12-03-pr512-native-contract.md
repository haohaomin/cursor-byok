# Issue #389 / PR #512：Cursor 3.31.15 自动审批契约

日期：2026-12-03。本次只读检查已安装的 Cursor 3.31.15，补充 [原候选审查](2026-12-03-pr512-auto-review-audit.md)；没有修改安装、启动工具动作或调用真实模型。

## 结论

**上游 #512 不能直接作为当前客户端的自动审批实现。** 除候选补丁已经复现的三类缺口，当前客户端还有模式、实际沙箱策略、人工审批重试和 Hook 的约束。下面是已发布 JavaScript 的静态观察，不代表这些分支已在用户的 BYOK 会话中运行，也不是原生 UI 验收。

| 条件 | 当前客户端源码行为 | 本 fork 实现需要保留的边界 |
| --- | --- | --- |
| 启用 Auto-review | 同时要求配置的 classifier mode 和本次 RequestContext 的 auto-mode 标志；排除后台 Agent 类型 | 读取当前 Run 的客户端配置，不能仅根据模型名或历史开关放行 |
| Shell 沙箱内自动运行 | 开启沙箱、实际请求策略存在且不是 `INSECURE_NONE`、没有额外 `required_permissions` | 单独的 `sandbox_enabled=true` 不构成免审批依据 |
| Allowlist | Shell 在分类前可请求原生 allowlist precheck | 不在服务器用工作目录或 HOME 猜测客户端的权限规则 |
| 分类器结果 | 只有明确 success/ALLOW 才自动放行；BLOCK 进入阻止路径；错误、未知结果拒绝 | 完整动作接受完整有效裁决；EOF、输出截断、超时和无效结果不得自动放行 |
| Shell 被阻止 | 无独立 approval provider 时先返回阻止结果；提示 Agent 立即携原命令和原始理由重试以显示人工审批卡片 | 保留“阻止”和“用户人工批准”的独立阶段，不把 block 解释为执行授权 |
| Ask 只读模式 | 被检查的本地循环使用包装器，复制参数后清除 `skipApproval` | 模型判定不能突破只读权限；不能据此推断所有远程调用都会清除该字段 |
| 强制提示 Hook | 指定 FORCE_PROMPT 的 Hook 可以覆盖 classifier 的自动放行 | 工具自身的审批条件仍有最终约束力 |
| 分类调用失败 | 默认每次 10 秒，最多两次；取消不按普通失败重试 | 超时、取消、迟到结果必须和所属工具生命周期绑定；具体重试策略应明确而非沿用候选常数 |

## 分类器与执行的边界

```text
Cursor 本地循环（静态观察）
当前配置 + 本轮 RequestContext + 工具动作参数
  → 规则 / 沙箱检查
  → 分类器资源
      ├── 托管路径：ClassifyAgentAutoReview RPC
      └── private-inference 路径：catalog.autoReviewModels 的独立模型会话
  → ALLOW：仍受只读与强制提示 Hook 约束 → 执行
  → BLOCK：阻止当前动作 → 明确人工审批重试 → 用户批准/拒绝
  → 错误或未知结果：拒绝自主执行
```

Exec 协议中存在 `SmartModeClassifierArgs/Result` 的资源桥接，字段号为 38。但消息定义和桥接代码只能证明协议形状，**不能证明当前 BYOK 路由有可用的分类器接收方**。因此不能仅发送该消息并假设客户端会替服务端完成审查，也不能假设会免费调用官方分类器。当前 fork 尚无该分类功能的生产接入。

本次还看到客户端分类成功结果增加了规则和风险元数据；仓库协议目前只定义 decision 和 block reason。需要按照实际消费的字段补齐契约，不能为暂未使用的全部元数据批量扩展服务。

## 当前代码与后续实现位置

```text
server/src/cursor/
├── compile/run.rs                         # 构造本次 Run 配置与工具上下文
├── tools/runtime.rs                       # 持有工具、取消状态与待发消息队列
├── tools/tool_call_dispatch/              # 选择执行、交互或服务端工具路径
├── tools/tool_call_dispatch/interaction.rs # WebFetch 先完成审批再读缓存/联网
├── tools/codec/                           # 编码原生工具卡片、审批与执行字段
└── conversation/output.rs                 # 单一输出循环按序发布消息
```

后续独立实现应在上述生命周期内增加审查，保证工具卡片先发布、完整动作与裁决绑定、中断废弃待发执行、恢复不复用过期配置；不能再次从独立任务直接向 Transport 发执行消息。模型审查使用独立输入，不修改主会话的 provider 历史或缓存前缀。先以合成 Provider 和协议事件验证这些边界，再单独完成 Cursor Auto-review、阻止与人工批准的真实验收。

## 来源与限制

[结构化证据](2026-12-03-pr512-native-contract-evidence.json)记录六个已安装文件的 SHA-256、12 处有界源码观察的 UTF-8 字节偏移与片段哈希。未把整段客户端源码提交到仓库。

REA 6.9.0 使用已有 Node 24.22.3，只解析选定的三个 JavaScript 文件；三个均无语法解析失败。父 Evidence 为 `ev_3e1901912beadddef5055e368e763a68571ae528be1a2797e9a8ce4b22bdaada`，原始产物保留于 `/private/tmp/pr512-current-native-20261203.evidence.json`。其余 12,155 个文件未进入语义分析，图的别名、节点和 unknown 保留预算达到上限；图覆盖是 partial，不能把未收录事实当作不存在。本文行为结论来自精确文件的直接静态读取，REA 用于固定产物身份与解析范围。

Issue #389 保持待独立实现及原生验收；本记录没有让当前版本获得 Auto-review 支持。
