# Issue #389：工具执行前的独立自动审批

日期：2026-12-03；基线 `3433a60714476f81f614a16c72a1084878b58230`。关联上游 [Issue #389](https://github.com/leookun/cursor-byok/issues/389) 与 [PR #512](https://github.com/leookun/cursor-byok/pull/512)。原补丁不采用，原因见[候选审查](../pull-requests/2026-12-03-pr512-auto-review-audit.md)。本分支按当前工具生命周期独立实现。

## 当前结果

当前客户端请求明确启用 Auto-review，且处于 Agent 模式时，Shell、WebFetch、CallMcpTool、直接 MCP 工具及 FetchMcpResource 先经过独立模型审查。当前实现支持配置的 OpenAI Chat、OpenAI Responses 和 Anthropic 模型，审查使用本轮选择的模型，会增加模型请求和相应费用；不会调用 Cursor 官方分类服务。插件模型暂不启用自动审批，因为插件事件接口尚不能保证原始响应明确结束。

只有完整正常结束的明确 `allow` 才能放行原动作。`block`、缺少明确结束标志的 EOF、截断、供应商错误、无效 JSON、未知字段、工具调用、超长响应或 30 秒超时均不自动执行。完整动作、目标和上下文超出 256 KiB 或所选模型上下文预算时直接阻止，不先截短再批准。审查输出最多 1024 token，并遵守已配置的更小输出限制。

目前通过的是合成 Provider、真实服务端 Transport、生命周期回归与三种本地 HTTP/SSE 适配器对照；**真实 Cursor 的 Auto-review 开关、Hook、人工审批卡片及真实模型判断质量仍未验收。已通过 [PR #103](https://github.com/haohaomin/cursor-byok/pull/103) 合入主线（`b4076482`），最终分支、PR 和主线 CI 均通过；v1.2.42 已公开发布并完成资产、签名与更新清单核验。v1.2.41 不包含该功能。**

## 执行路径

```text
server/
├── prompt/cursor/auto_review.md                  # 独立分类策略，不进入主会话前缀
├── src/cursor/compile/run.rs                     # 读取本次客户端模式及审批配置
├── src/cursor/tools/auto_review/
│   ├── mod.rs                                   # 保存完整输入，绑定异步工具生命周期
│   ├── decision.rs                              # 调用所选模型，检查预算与完整裁决
│   ├── message.rs                               # 将裁决应用于原生请求或拒绝结果
│   ├── tests.rs                                 # 队列取消、调用所有权和模型预算回归
│   └── provider_tests.rs                        # 原始 HTTP/SSE 完成标志及正常响应对照
├── src/cursor/tools/runtime.rs                  # 持有执行/交互请求和可取消工作
├── src/cursor/conversation/output.rs            # 单一输出循环，卡片先于执行请求
├── src/cursor/services/model_catalog.rs         # 仅向支持严格结束校验的模型声明字段 45
├── src/model/inference.rs                       # 传递本次调用的严格完成要求
├── src/provider/{openai_chat,openai_responses,anthropic}.rs # 检查原始协议的完成标志
└── tests/auto_review.rs                         # 经真实 Transport 验证跨模块行为

客户端当前配置 + 规范化动作 + 完整会话证据
  → 生成工具卡片，保留待执行请求
  → 独立审查调用（独立状态，关闭提示缓存，不改主会话历史）
      ├── allow → 现有待发队列 → 输出循环 → 客户端执行/审批
      ├── block/失败 → 原生拒绝结果 → 模型决定安全替代或人工审批重试
      └── 中断/换 Run → 取消分类调用，废弃迟到裁决与排队请求
  → 原有工具结果回传、持久化和模型继续路径
```

未移动、合并或删除既有模块；新增的审查目录只负责执行前判断。Worker 不直接向 Transport 发送执行请求，输出循环继续拥有顺序和中断优先级。Exec 和 Interaction 的队列项目都在发送前检查对应请求是否仍存在；同一调用 ID 的新 Worker 使用独立身份，旧 Worker 不能替换它的结果。

## 审批与状态边界

- Shell 的明确允许同时设置 `skip_approval` 和当前 Cursor 3.31.15 的 `smart_mode_classifier_allowed`（字段 25），使 FORCE_PROMPT Hook 仍能覆盖自动放行。字段依据和源文件哈希见[结构化证据](2026-12-03-issue389-auto-review-evidence.json)。静态核对不等于真实 Hook 验收。
- 用户、项目和管理员审批规则、管理员命令禁用列表、完整命令/URL/MCP 参数与实际路由目标进入审查输入。工具描述及结果按不可信数据处理。实际沙箱策略进入输入，`sandbox_enabled=true` 本身不构成跳过审查的理由。
- Shell、WebFetch、CallMcpTool、FetchMcpResource 被阻止后可携原始理由明确重试，继续使用已有原生人工审批字段，不把拒绝解释为执行授权。
- 直接 MCP 工具的参数由外部工具 schema 定义，没有本仓库的人工审批重试字段。被阻止时提示用户切换原生人工审批再重试，不向 MCP 参数偷偷加入审批字段。FetchMcpResource 原生请求没有 `skip_approval`，允许时保持它的原生执行格式。
- 新用户消息和 UserContext 注入更新本轮审批配置；缺失或关闭的开关停止自动审批，Ask 模式在后续省略 mode 时也不会重新开启。显式 Resume 读取自己的当前上下文；没有新客户端模式/权限快照的内部续跑保留原生审批，不复用旧开关。Ask、Plan 和未知模式保留原生审批。
- 审查保留可见文本、工具调用与结果，不传递私有思考或图像字节；图像缺失被明确标记。判断不能依赖未提供的图像授权。

## 验证

先建立失败回归：基线在完整允许裁决后仍未自动放行（0 passed / 1 failed），见 `/private/tmp/pr389-auto-review-baseline.log`。

- Transport：15 项通过，覆盖大于 8000 字符的完整命令/URL/MCP 参数、异常流的九种情况、主动拒绝后的人工重试、输入超预算、实际 MCP 路由、资源 URI、审批设置改变、Ask 模式保持、显式 Resume、断开后迟到允许和真实 30 秒超时。
- Worker/预算：3 项通过，覆盖已经允许但尚未发送的 Exec/Interaction 被取消、同调用 ID 新旧工作隔离，以及完整输入不适合已解析模型预算时不发模型请求。
- 模型目录：配置模型声明分类能力，插件模型明确不声明；插件调用保持原生审批。
- 复核发现规范化 Provider 事件会掩盖原始响应缺少终止标志。新增本地 HTTP/SSE 回归为 0 passed / 3 failed；修复后 Responses、Chat、Anthropic 三项均通过，包含正常响应对照。审批调用显式要求原始结束标志及正常终止原因，普通会话保持既有完成策略。
- [PR #103 自动审阅](https://github.com/haohaomin/cursor-byok/pull/103#discussion_r4776053998) 发现 Chat 在 `finish_reason` 后仍能追加文字补全允许 JSON。本地回归复现为 2 passed / 1 failed；严格审批现在拒绝结束后的任何 choice，包括文本、思考、工具和替换终止原因，继续接受没有 choice 的用量尾包。修复后生命周期/预算/原始 HTTP 流合计 8 项通过。
- 旧 head `359f4a4` 的分支 Linux CI 在既有后台完成用例出现两次 Run；同 head 的 PR CI 全部通过。原因是用例仅等待 50 毫秒，无法保证第二条通知已经入队。测试现复用既有 `run.messages.queued` 信号，在入队后释放模型响应，保留同一 Run、两次模型调用及历史内容断言；完整通知测试组 34 项通过。没有调整生产通知逻辑或放宽等待时限。
- 补充校验前的工作区回归为 843 passed / 0 failed / 40 ignored；补齐严格结束与审阅边界后的最终工作区回归为 849 passed / 0 failed / 40 ignored，共 53 组（含文档测试）。最终 Clippy workspace/all-targets `-D warnings` 已通过。

插件模型保留原生审批的 Transport 用例已通过。

这些测试没有执行客户端命令、联网抓取测试 URL、访问真实 MCP 服务或使用任何账号。测试不证明模型的真实分类效果、原生 UI、端到端人工审批或应用内升级已经完成；Issue #389 保持待验收。

## 合入与发布跟踪

- 修复提交 `8a31ee7bb1529c71e1f7da8a65bf9681b14f5e0a` 的[分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46973755035)及 [PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/46973765150) 全部成功。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46976059229) 首次运行全部成功；Linux `--all-targets` 为 847 passed / 0 failed / 40 ignored，本地含文档测试的 849 项为另一统计范围，不累加。
- 自动审阅针对 `359f4a4`；该意见已复现、修复并通过回归，线程已标记解决。最终 head 没有新增自动复审结论。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/46979129204) 已准备 v1.2.42，版本提交为 `d960ed7ff03d9c10960a2f1461fa5c764806d239`，首次运行六项作业全部成功，20 项资产大小/SHA-256、7 份 Minisign 签名和三个更新清单已实际下载核验，中文发布说明已回读。未安装下载包。

[发布记录](../releases.md#v1242) · [发布证据](../releases/2026-12-03-v1.2.42-evidence.json)
