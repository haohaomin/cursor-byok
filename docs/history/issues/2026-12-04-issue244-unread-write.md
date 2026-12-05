# 核对 Issue #244 时发现的独立缺口：覆盖模型尚未读到的外部修改

后续验收：2026-12-05，真实 Cursor 3.33.23 + 本地脚本 Provider 的正常写入、外部修改后拒绝覆盖、重读恢复三项通过。真实 LLM、文件权限审批、Agent Store 和多代理并发仍待验。[最新实机报告](2026-12-05-issue244-real-write-guard.md)。以下保留修复时记录。

2026-12-04。关联 [Issue #244](https://github.com/leookun/cursor-byok/issues/244) 的并发代理/共享文件调查；不是对旧 #245 补丁的直接采用，也不代表完整 Projects 或 Agent Store 已完成。

当前状态：两项失败基线已复现，协议修复后五项专项通过；Cursor 3.31.15 原生代码的十二项隔离文件实验通过。完整工作区 61 个 suite / 1002 passed / 0 failed / 50 ignored、workspace/all-targets Clippy `-D warnings` 与格式检查通过；最终分支/PR/主线 CI 全部通过，[PR #121](https://github.com/haohaomin/cursor-byok/pull/121) 已合入，v1.2.58 已发布并完成全部资产、签名与更新清单核验；真实 Cursor 和 Agent Store 同步待验收。

## 合入与交付

- 最终测试提交：`2837cf50b8c735079678680905377d6646feb642`；Codex 审查无发现，Sourcery 完成且无行内发现，审查线程为空。
- [分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47325625701)、[PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47325672639) 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47327949333) 全部通过。
- 合并提交 `2a709006547a48c3783f8919022c957a8fc7b0d3` 与最终测试提交文件树相同。v1.2.58 版本提交 `1680a1355945c72f7e244e732b0afcfe8214d69a` 仅更新五个版本文件，标签包含于 main。
- [四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47329944821)全部成功；[v1.2.58](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.58) 为正常发布，核验时为 Latest。20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单全部实际下载核验通过。中文发布说明已同步；未安装或运行发布包。
- [发布证据](../releases/2026-12-04-v1.2.58-evidence.json)。

## 触发与原因

模型读取文件 A，随后用户或其他代理将文件改为 B；模型仍按 A 生成整份 `Write`。BYOK 在写入前会内部读取 B 生成差异，但这不代表模型看过 B。

当前 Cursor 原生实现默认让模型 `Read` 请求记录文件版本，让整份 `Write` 请求拒绝覆盖未读到的变化。基线 `fb8bcea2` 的 Exec protobuf 和请求编码缺少 `record_agent_view = 58` 与 `refuse_unread_changes = 59`，客户端因而收到缺省值。原生隔离实验确认，缺少任意一个标志均可在上述场景覆盖 B；同时传递两者会返回错误并保留 B。

## 当前实现与状态归属

```text
protocols/cursor/agent_v1.proto         # 声明原生 Exec 字段 58 / 59
server/src/cursor/tools/codec/request.rs # 区分模型 Read、内部读取和整份 Write
server/tests/write_guard.rs             # 独立线协议、执行衔接、错误卡片回归

模型 Read → Exec(record_agent_view=true) → 客户端记录该文件版本
    ↓ 用户或其他代理修改文件
模型 Write → 内部 Read（保持原模型已读记录）→ 生成差异
    → Exec(refuse_unread_changes=true) → 客户端比较文件版本
    → 发现变化：保留外部内容，返回原生编辑错误及模型工具结果
    → 模型重新 Read 后，可按最新内容再次提交 Write
```

文件指纹、记录期限和实际磁盘写入由客户端管理。模型读取时传递记录标志；部分读取由原生客户端决定如何清理旧记录。隐藏的编辑读取不更新模型已读记录，否则会错误承认模型已经看过外部变化。

`StrReplace` 和 `EditNotebook` 保留当前局部编辑行为；内部 Read 与随后 Write 使用同一工具调用 ID，使原生客户端已有的单次编辑竞态保护继续生效。此次整份覆盖检查只用于 `Write`。没有之前的模型已读记录时，行为由客户端原有规则决定，并不强制所有文件必须先读，也不宣称提供通用原子比较写入。

## 证据与验证

- 基线：五项专项中三项通过、两项失败，独立 protobuf 合约直接检查网络字段，失败分别为缺失 58 和 59。
- 补修后五项通过：模型全量/部分读取委托、隐藏读取不更新模型记录、整份写入保护、局部替换/Notebook 的原有竞态关联、拒绝理由进入模型结果与原生错误卡片、重复终态不会再执行；其他工具不设置这两个标志。
- 十二项原生隔离实验使用真实临时 UTF-8 文件和已安装 bundle 中的原始读写执行器/指纹比较代码：缺标志的三种覆盖、双标志拒绝、模型重读后成功、内部读取误记录的反例、相同内容、文件新建/删除、无已读记录、部分读取和编辑期间的新竞态。
- 权限服务、编码服务、缓存、操作记录和遥测使用测试替身；未启动完整 Cursor、未连接真实供应商、未执行真实文件审批或 Agent Store 云同步。原生代码实验不能替代实际 UI 验收。

REA 对 local-agent-runtime 与 Agent Host 的定向静态分析分别为 `ev_b0c77e22fc6fbad7b0e56f76893b6211c63b5d62464e9ec890f25fd619e7a692`、`ev_02ad74bdce75ab739cfb0b967c277c9a5a97b895994ad2f941dfe2528feba7ce`。只分析指定清单与 bundle；存在图、别名和语义保留上限。原始代码片段的哈希/偏移、固定文件实验和协议测试共同限定结论，静态关系本身不证明客户端运行。

[结构化证据](2026-12-04-issue244-unread-write-evidence.json)。#244 的云端跨代理通信、实际挂载和冲突通知仍需继续完成；#155 不执行二十分钟测试。
