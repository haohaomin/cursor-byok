# PR #378 / Issue #373：普通调用输出预算修复

2026-11-29；接续检查点发布和跨 Run 用量修复。来源为上游 [PR #378](https://github.com/leookun/cursor-byok/pull/378)，评估 head `1b29c79f1baac8295141f7e96e429b803980d2a1`。旧架构补丁不直接合并，本次在当前模块中独立实现；分支 `codex/compaction-output-budget` 基于 main `7290180`。

## 已复现的问题

普通模型调用只保留上下文窗口的 10% 作为估算余量，没有扣除请求允许生成的输出。例如 100,000 窗口、60,000 输出时，旧代码仍允许约 90,000 输入。保留既有估算余量后，可用输入预算应为 30,000。

仅减去配置表字段仍不够：Anthropic 的 65,000 默认值、额外 JSON 参数和插件模型元数据原先直到 Provider 发送阶段才解析。预检与实际请求可能使用不同上限；摘要调用也可能被普通对话的额外参数覆盖。

- 单测基线实际得到 90,000，预期 30,000，失败。
- 四组 OpenAI 本地 HTTP/SSE 基线均未触发预期压缩，实际完成次数为 0、预期 1。
- 两组 Anthropic 首次基线因测试配置错误地使用 `thinking_effort=none` 提前失败，不计为问题复现。修正为 `low` 后，两组最终回归通过。

## 最终结构

```text
server/
├── src/provider/mod.rs                # 统一暴露调用前的模型选项解析
├── src/provider/router.rs             # 加载内置配置或插件元数据，冻结本轮选项
├── src/provider/output_limit.rs       # 输出字段、默认值、覆盖优先级和 HTTP 参数一致性
├── src/provider/{anthropic,openai_chat,openai_responses}.rs
│                                     # 使用同一上限生成各协议请求
├── src/provider/normalize.rs          # 转发解析及已有事件规范化
├── src/run/engine.rs                  # 保存输入、恢复工具后，解析选项再计算预算
├── src/run/compaction.rs              # 预检和压缩后校验共用输入预算
├── src/plugin/registry/output_budget_tests.rs
│                                     # 缓存插件元数据到 SDK 请求的上限回归
├── tests/compaction/output_budget.rs  # 六组隔离 HTTP/SSE 请求与压缩回归
└── tests/error_lifecycle/model_resolution.rs
                                      # 配置失败/取消时保留用户输入
```

```text
用户输入 → 持久化并发布初始检查点 → 恢复待处理工具
  → Provider 解析本轮有效选项（配置 / JSON / 默认 / 插件元数据）
  → 输入预算 = window - floor(window / 10) - output，最低为 0
  → 超预算：有界摘要 → 验证压缩结果 → 发布摘要检查点
  → 普通模型调用 → 用量连同有效请求指纹持久化 → 继续当前 Run

下一 Run → 重新读取配置；仅复用模型、提示词及历史前缀匹配的用量
```

现有 `inherit_model_options` 表达已解析/显式选项，避免另加状态或兼容层。摘要可在此基础上减小输出上限，发送时不再被普通对话的额外 JSON 参数改回。OpenAI Chat 的 `max_tokens` 与 `max_completion_tokens` 同时配置会提前报错；只配置前者时不会再补入后者。无已知上下文窗口时不推测窗口；无输出上限时不猜测供应商的隐含上限。

## 验证

- 六组本地 HTTP/SSE：OpenAI Chat typed / extra / max_tokens alias，Responses extra，Anthropic default / extra。验证普通调用上限、自动压缩、摘要独立上限和最终摘要历史。
- 解析边界：正整数约束、冲突字段、OpenAI null、Anthropic 默认值、重复解析与摘要显式上限。
- 插件：临时缓存模型元数据 → ProviderRouter 解析 → SDK wire 输出，未启动插件 Worker、未使用账号。
- 生命周期：配置解析失败及解析中取消均保留已提交的用户消息，且不调用模型。
- 定向集成：compaction 33、error_lifecycle 9、prefix_stability 13、checkpoint_recovery 4，全部通过。
- 完整工作区：50 个 suite、760 passed、0 failed、14 ignored；Clippy workspace/all-targets `-D warnings`、格式和差异检查通过。详见 [结构化证据](2026-11-29-pr378-output-budget-evidence.json)。

插件元数据只提供核心侧预算；插件仍可有独立协议约束，例如现有 codex-auth 会移除上游不接受的 `max_output_tokens`，本次没有改变该行为或声称强制限制其实际输出。

本轮未进行真实 Cursor UI、真实供应商或实际插件 Worker/账号验收，未运行 20 分钟任务。输入估算仍是近似值；这是客户端预算策略，不代表所有供应商都以相同阈值拒绝请求。OpenAI 未设置输出上限的隐含默认值不在本次保证范围内。#373/#378 仍不能标记全部完成。

参考：[OpenAI 上下文说明](https://developers.openai.com/api/docs/guides/conversation-state?api-mode=responses)、[Claude 上下文说明](https://platform.claude.com/docs/en/build-with-claude/context-windows)。后者部分型号会接受输入加 max_tokens 超窗并限制实际生成，不能一概称为 HTTP 400。

实现提交 `ed88b397391ee4ddfd0b69e7179b0c84d1c7c370`，随后只合入 v1.2.20 的五个版本文件。[本 fork PR #73](https://github.com/haohaomin/cursor-byok/pull/73) 已合入 main（`c581c5e`）。最终 head `98ef985` 的分支 CI `46263991367` 与 PR CI `46263997147` 全部通过；Codex 对 `7deb627` 审查完成且无发现，此后仅改文档、代码完全相同。Sourcery 配额跳过。主线 CI `46265005341` 已通过，[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/46265943420) 全部通过；v1.2.21 已公开发布，20 个资产、7 份签名和三个更新清单下载核验通过，五个版本文件一致、标签包含于 main。见 [发布证据](../2026-11-29-v1.2.21-release-evidence.json)。
