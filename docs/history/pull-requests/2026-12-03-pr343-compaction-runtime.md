# PR #343：运行时压缩提示词来源与模型名续修

## 范围与当前状态

来源为 [leookun/cursor-byok#343](https://github.com/leookun/cursor-byok/pull/343)，固定 head `cfc333dde4643d1285a402dfbc42cb6e9ddcd13c`、base `995a12df446d7b581a2c40ddc4af6b042c7a1ed7`。2026-12-03 复核时仍 OPEN、非草稿，无 CI/review 结果。

维护者在[第一条说明](https://github.com/leookun/cursor-byok/pull/343#issuecomment-5412223796)和[最终范围说明](https://github.com/leookun/cursor-byok/pull/343#issuecomment-5428693686)中明确收窄为：只读取 `~/.cursor-byok-v3/prompts/compaction.md`，存在且非空则覆盖提示词，缺失/空白则使用默认；不创建文件、不增加配置 UI、不混入全局规则。当前 head 的四文件补丁与此一致。旧正文仍保留更宽范围，不据此追加需求。

基础功能已由本 fork PR #17 合入并从 v1.2.1 发布。本次以 `d7243c93f00d159583cafc6daa444da6e4f699a4` 为基线补修两条链路的不一致，不重复移植旧补丁。本 fork [PR #108](https://github.com/haohaomin/cursor-byok/pull/108) 已合入，合并提交 `5a5fa27f9f13221104b848fe82c783153f59c550`；审查补修已通过 908 项完整回归、Clippy 和最终分支/PR 跨平台 CI。主线 macOS-latest 连续三次未分配到运行器，另由 [PR #109](https://github.com/haohaomin/cursor-byok/pull/109) 对齐发布使用的 macOS 15 镜像；该 PR 的两组跨平台 CI 通过并已合入。新主线 CI 和四平台自动发布全部通过，已随 [v1.2.47](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.47) 发布并完成资产、签名与清单核验。

## 失败基线与影响

1. 原基线集成测试：手动压缩读取显式配置的临时文件，自动压缩却重新计算全局 HOME 路径，发出内置提示词。断言失败。正式应用组装恰好给编译器使用同一受管默认路径，因此这不等同于所有正式用户的覆盖文件都被忽略。
2. 只统一路径的中间候选：自动请求读到 `EDITED {{FAKE_MODEL_NAME}} summary`，但占位符仍未替换；同一集成测试继续失败。手动压缩原本已有替换。这项行为差异也存在于原自动实现。

两个失败日志分别为 `.task/pr343-compaction-runtime/baseline.log` 和 `path-only-baseline.log`；它们来自不同代码阶段，不表述为两个原基线集成失败。证据摘要见[结构化记录](2026-12-03-pr343-compaction-runtime-evidence.json)。

## 2026-12-04 审查补修：读取失败时保存已接收消息

[审查发现](https://github.com/haohaomin/cursor-byok/pull/108#discussion_r4787311868)指出，提示词渲染的提前返回绕过了压缩失败收尾。基于首版 `65258e1613552c2b74b7d7e0116702ac4e850da8` 新增确定性 Run 回归：先把消息提交到命令队列，再触发读取错误。基线返回 `RunEnded` 而不是 `Applied`，与该消息未经过检查点提交路径一致；这是服务端边界，不声称已经复现真实 Cursor 界面丢消息。

候选将提示词错误交给既有摘要失败处理：Run 先进入 Finalizing，再取出已接收的消息并等待检查点发布；之后到达的消息返回 `RunClosing`，交由原有调用方安排后续 Run。回归验证队列消息恰好存储一次、原历史保留、不调用摘要模型，以及收尾期间不再接收消息。三个提示词集成回归均通过；补修后全工作区 908 passed、0 failed、43 ignored，Clippy workspace/all-targets 与格式检查通过。

## 实现

```text
server/src/                           # 服务端执行与配置
├── config.rs                         # 可选文件读取、错误路径和模型名替换
├── cursor/                           # Cursor 请求到运行依赖的转换
│   ├── prompting/compiler.rs         # 手动压缩编译，持有可选文件来源
│   └── conversation/runtime.rs       # 为每个 Run 传递同一文件来源
└── run/                              # 模型循环与自动压缩
    ├── engine.rs                     # 持有本 Run 的文件来源
    ├── compaction.rs                 # 自动提示词与模型显示名选择
    └── engine/compaction.rs          # 一次压缩读取一次，供各批摘要请求使用
server/tests/compaction/              # 真实 Transport/Run、临时 SQLite、合成供应商
└── runtime_prompt.rs                 # 重载/替换与配置错误后的恢复
```

```text
启动：受管文件路径 → PromptCompiler → Conversation 依赖
手动请求 → 编译器按当前文件生成 PromptSpec → 摘要模型 → 原有检查点提交/回传
自动请求 → RunEngine 接收同一路径 → 达到压缩条件时读取文件
         → 替换模型显示名（无显示名时为 model_id）
         → 原有分批摘要循环 → 完整摘要持久化/发布检查点 → 模型继续
读取失败 → 进入 Finalizing → 保存已排队消息并发布检查点
         → 返回含路径的错误，不发摘要请求、不替换原历史
修正文件 → 新 Resume Run 从本地会话恢复 → 重新读取 → 压缩并继续
```

各路径保留自己的既有内置默认。普通 Agent 等模式不读覆盖文件。自动路径保留无工具摘要和既有历史数据信任边界说明；同一次压缩的各批次使用同一份提示词，下一次压缩重新读取文件。路径只传递一次，不重算全局 HOME；删除旧全局读取入口，不增加兼容分支、数据库迁移、UI 或依赖。

## 验证

- 首版两项新增集成回归已通过：同一注册器手动/自动请求使用当前文件、显示名替换、文件不被改写；非法 UTF-8 时两条路径报错且不新增模型调用，历史保留，修正后无客户端检查点 Resume 可恢复。
- 单元回归覆盖缺失、空白、删除、目录代替文件、非法 UTF-8、保留原文空白、重复占位符、无显示名时使用模型 ID，以及未配置路径时不读取用户文件。
- 首版 541 项定向回归通过；全工作区 55 个 suite 共 907 passed、0 failed、43 ignored（与定向结果重叠）。审查补修后全工作区为 908 passed、0 failed、43 ignored。
- `cargo clippy --workspace --all-targets -- -D warnings`、格式与 diff 检查通过，文档本地链接检查通过。旧 `runtime_modes` 独立目标已不存在，其模式模板检查在 `prefix_stability` 和编译器单元测试中执行。[最终分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47146519310) 和 [最终 PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47146531591) 四项全部成功；Sourcery 最终 head 复审通过，原发现已修复并解决。

`FakeProvider` 仅用于检查实际发出的模型请求及恢复顺序，不代表真实供应商响应质量。未使用真实 Cursor UI、付费模型或账号，也未验收安装包交互；不扩大 #155 或其他 Issue 的验收结论。

## 使用

见[自定义压缩提示词](../../compaction-prompts.md)。保存后下一次手动或自动压缩读取；删除或清空文件恢复各路径既有默认。

## 2026-12-04 交付

- 最终修复源码 `a1847be4eb82b294f4083e6fab00a3a46e60c318`；PR #108 合并 `5a5fa27f9f13221104b848fe82c783153f59c550`。随后 PR #109 仅对齐 CI 镜像，合并 `71fb1a36d4b64296bd112c1e2b7b2dc27ecc07b4`；[新主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47159566255) 全部通过。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47162222581) 全部成功，发布提交 `f487be477a1911cef8619ecc92fac83a95d79fac` 只比已测试主线更新五个版本文件，包含两项合并并位于 main。
- [v1.2.47](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.47) 为正常 Latest，非草稿、非预发布；20 项资产 SHA-256、7 份原公钥 Minisign 签名和三个更新清单实际下载核验通过，中文说明已回读。
- [结构化发布证据](../releases/2026-12-04-v1.2.47-evidence.json)；没有安装发布包，不扩大真实 Cursor/供应商验收范围。
