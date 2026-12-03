# PR #208：按模型配置自定义系统提示词

日期：2026-12-04。来源：[上游 PR #208](https://github.com/leookun/cursor-byok/pull/208)，head `0a3c5ffd21c9a3ff12bfeb334f6e576773ccaaa4`，base `799dbda7e0ca30ab5d0bfe965fd1ab3c5da5c588`。读取时 OPEN、非草稿、15 个旧 Go/Vue 文件，无评论、review 或检查结果。fork 基线 `e392896894b1253ef8d675e10bea058360c2dedd`，实现分支 `codex/model-system-prompts`。

**不原样合并，按当前 Rust/React 架构独立实现。本地验证、最终分支/PR CI 与自动审查已通过，[本 fork PR #110](https://github.com/haohaomin/cursor-byok/pull/110) 已合入，最终主线 CI 与四平台发布通过，已随 v1.2.48 发布并完成资产核验。** 不引入旧 Go 的注入标记或字段别名。原 PR 的公开状态与本 fork 的实现状态分别维护。

## 实际基线

配置 JSON → 隔离 SQLite → 真实 Transport/Run/KV 确认 → FakeProvider 请求，关闭对照通过，前置和后置两项失败，标记出现次数为 0，保存后也没有 `system_prompt` 字段。失败是行为断言，不是编译、超时或协议错误。没有执行原 Go 补丁。

原始基线测试、补丁、日志与摘要保留于工作树 `.task/pr208-current-audit/`。实现使用“原始 PromptSpec + 已解析模型配置”表达请求，所以回归读取公共的最终投影函数；另以三种真实 HTTP 序列化及检查点内容断言验证最终结果，不把 FakeProvider 当作真实模型验收。

## 实现结构与生命周期

```text
apps/desktop/src/features/models/        # 模型编辑、保存及 UTF-8 字节提示
  └─ SystemPromptField.tsx               # 开关、内容和前后位置控件
apps/desktop/src/shared/api.ts           # 管理请求和响应字段
  → server/src/control/models.rs        # 现有模型 CRUD 与备份入口
  → server/src/store/models.rs          # 规范化后事务写入、完整读回
server/migrations/0016_*                 # 三个字段及 SQLite 约束

Agent 请求 → cursor/compile/run.rs       # 读取当前模型配置，编译原始规则
  → model/configuration.rs              # ModelSpec 保存本次配置快照
  → provider/router/aliases/resolution.rs # 模型组快照所有候选来源
  → run/engine.rs                       # 同一 Run 的调用、工具、重试循环
     ├─ model/system_prompt.rs          # 唯一前置/后置合并规则
     │   → provider/{openai_chat,openai_responses,anthropic}.rs # 各协议序列化
     ├─ run/compaction.rs               # 当前来源或最大候选提示词的预算
     └─ run/engine/compaction.rs         # 摘要输入与压缩后结果的同一预算
  → run/model_cycle.rs                  # 来源选定后、输出前通知投影层
  → cursor/conversation/output.rs       # 按事件顺序转发到检查点工作队列
  → cursor/checkpoint/                  # 正常系统根、摘要与用量使用生效指令
  → KV 发布确认 → 继续模型或结束

下一 Run 读取新配置；同一 Run 不重读提示词，不改写已有历史消息。
```

默认关闭、空字符串、后置；上限为去除首尾 Unicode 空白后的 32 KiB。SQLite 增量迁移保留现有模型、身份、时间戳与迁移校验和。禁用不清空内容，模型备份往返保留字段。

模型组在输出前可尝试不同来源，每个请求只带该来源配置。输出后固定来源；未选择来源时按候选最大值预算，摘要预算使用现有非 ASCII 保守估计。历史用量摘要包括模型配置，显式修改配置不能重用旧用量基准。

手动摘要检查点使用正常 Agent 指令，不把摘要专用指令写成系统根。自动审批和标题生成使用专用指令；普通推理及 Commit 保留配置行为。

## 验证与边界

- 基线：1 通过、2 预期失败；仅当前 fork 行为，不代表原 Go 实现执行。
- 10 项新集成回归通过（包含关闭配置的 Run 快照）：开关/前后位置、检查点内容、升级/约束/保存/备份/重开、3 种实际 HTTP/SSE 格式、工具续答快照、新 Run 读取、模型组故障切换。
- 首轮相关回归：543 通过、43 忽略、0 失败；另增强手动/自动压缩回归通过。
- React 合成浏览器：11 组流程通过，包括中文/英文、UTF-8、保存/重开、禁用保留、超限、空值、失败重试、取消、Esc 和 820×558 布局。发现并修复 Select 的 Esc 冒泡关闭编辑弹窗。
- 自动审批隔离：新增两项测试先复现自定义内容泄入直接模型与模型组审查请求，补修后均通过。
- 最终全工作区 56 个 suite，924 通过、43 忽略、0 失败；Clippy 全工作区/全目标、格式检查及桌面 debug no-bundle 构建通过。最终分支/PR CI 均成功，Codex 在最终 head 上未报告问题；Sourcery 因额度跳过，不记为审查通过。主线 CI 最终第 2 次通过，四平台发布成功。首次主线因依赖下载缓慢而人工取消，随后仅重跑 Linux 作业；没有记录为代码测试失败。
- 未使用真实供应商或账号；未完成原生 Cursor/Tauri、安装包交互；不测试 #155 的 20 分钟命令。

[使用说明](../../model-system-prompts.md) · [结构化证据](2026-12-04-pr208-model-system-prompts-evidence.json)。

## 交付

最终 head `e6e6be8a05a97d679798ff30da849fe8adadd9f6`，合并 `b81b778eda646dac5161f2edf8ed2fd4b26dcf41`，文件树一致。本次临时分支已清理。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47184258075) 和 [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47191928697) 成功；发布提交 `b3a772cdf5ea311008679aeb983bd381c23ca3bc` 仅更新五个版本文件。20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单实际下载核验通过，原 updater 公钥不变；中文发布说明已回读。

[发布记录](../releases.md#v1248) · [发布证据](../releases/2026-12-04-v1.2.48-evidence.json)。真实 Cursor/供应商及原生桌面验收仍待完成。
