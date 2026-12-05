# #244 续修：真实 sessionStart Hook 上下文丢失

**已复现并修复 BYOK 漏投影会话 Hook：Cursor 实际发送的 `RequestContext.hooks_additional_context` 现在进入模型请求上下文。** 正常 Read、编辑内部 Read/Write、失败 Read 的工具 Hook 在修复前后都通过。本轮属于 #244 的上下文补全，不代表共享存储和完整项目编排完成。

## 复现与修复范围

基线为 `e03edde5b51d87140a9fc44716fa3adc50d5086a`（v1.2.63 后的文档主线）。真实客户端为 Cursor 3.33.23，bundle ID `com.todesktop.230313mzl4w4u92`，当前 UI 名称 Grok Build。独立 SQLite、临时工作区、本地确定性 Provider 使用当前生产路由、编译、工具、检查点和传输模块；模型没有访问外部 LLM。

按 [官方 Hooks 文档](https://docs.grok.com/build/agents-window/hooks) 在隔离工作区配置 `.cursor/hooks.json`，三个 Python Hook 分别返回唯一 `additional_context` 标记。脚本仅记录事件名、时间和测试会话/工具 ID，不读取凭据或环境变量。

```text
真实 Cursor sessionStart → 本地 Hook 输出 additional_context
  → AgentRunRequest / RequestContext 字段 25
  → server/src/cursor/compile/context.rs    # 编译会话上下文；本次补齐遗漏字段
  → compile/break_messages.rs             # 比较最新上下文，变化时追加消息
  → 检查点 / SQLite                       # 保存并恢复同一上下文消息
  → 模型请求 history                      # 本地脚本 Provider 检查实际输入
```

基线四条 Run 的原始 `bidi_request` 都包含 `ACCEPT244_SESSION_9b634b`，Hook 日志也确认已经执行；七次 Provider 调用却都缺少标记。最小失败回归分别覆盖首次输入、更新与回退、检查点恢复、结构标签，以及自动压缩，共五项失败。根因是 `compile_context` 没有读取已存在于协议中的字段 25。

修复将非空白内容放入 `<hooks_additional_context>`，沿用现有结构闭合标签处理和请求上下文去重；保留正文缩进及普通代码符号。没有修改系统提示词、客户端协议、工具执行或供应商适配器，也没有新增存储格式。后续审查另补齐手动摘要入口，见下文。此字段属于会话上下文，与 [PR #126 的用户消息字段 21](2026-12-05-issue244-user-hooks.md) 是不同路径。

## 真实客户端对照

基线会话 `69df6bc0-c185-4bf2-81ae-f1f2f8577707`；修复后主验收会话 `ef827cb8-7712-44d6-a40c-a78717df0fad`。表中数字是模型输入中会话、成功工具、失败工具三个唯一标记的数量，不是模型推测。

| 操作 | 基线 | 修复后 | 原始协议和界面 |
| --- | --- | --- | --- |
| sessionStart 后首次请求 | `0 / 0 / 0` | `1 / 0 / 0` | 字段 25 实际到达；修复后进入 request-context，界面返回计数 |
| Read fixture.txt | `0 / 1 / 0` | `1 / 1 / 0` | 真正执行读取，客户端 Exec 结果带成功 Hook |
| Write fixture.txt | `0 / 2 / 0` | `1 / 2 / 0` | 内部 Read 和 Write 都执行 Hook，相同附加内容去重交付；界面显示 +1，磁盘核对两行 |
| Read 不存在的 missing.txt | `0 / 2 / 1` | `1 / 2 / 1` | 真实失败结果与失败 Hook 交付，`tool_error=true`；未创建文件 |
| 重载窗口后继续原会话 | 未测 | 历史中 `1 / 2 / 1` | 旧标记保留，但客户端新快照不再携带字段 25，最新 context 不含该标记；不能据此声称 sessionStart 重执行 |

修复后主验收五条 Run 均 completed / HTTP 200，共八次本地 Provider 调用；系统提示词始终相同。前四条 Run 使用同一条含 Hook 的 request-context，没有重复追加。重载后的显式快照缺少会话 Hook，按现有上下文机制追加新快照，旧历史保持可见。

另保留一次首窗口实验：新工作区启动时自动创建的首个空会话 `9c567032-39e6-4697-bdcf-da9012ec2326` 未执行 sessionStart，原始请求也没有字段 25，返回 `session=0`。随后在同一窗口新建会话执行了 Hook 并通过上述验收。未确定客户端首会话未执行的根因，不能将其算作 BYOK 已修复或忽略这次结果。

## 自动化与已知边界

初版新增六项会话 Hook Transport/SQLite 回归和一项自动压缩回归：内联及动态上下文、A→A→B→A、检查点恢复、重试去重、空白内容、闭合标签和压缩保留。首批 10 项 Hook 及 49 项压缩测试通过；初版工作区 1061 项通过、0 失败、51 忽略（64 个 suite）。Clippy（workspace/all-targets，`-D warnings`）、格式和差异空白检查已通过。

真实客户端的工具检查点回放另暴露既有身份差异：上一 Run 的部分工具调用 assistant 消息 ID 在下一 Run 变为 `cursor-root:*`。基线和修复后均存在；内容、角色和顺序保持前缀，完整结构前缀不成立。此次没有修改该路径，另列后续调查；不能把本轮实机结果描述成完整前缀稳定性验收通过。合成回归中本次新增会话上下文的身份、内容和顺序均按完整结构断言。

真实 LLM 自主使用 Hook、Agent Store 挂载/冲突、跨代理协调、Windows/Remote SSH，以及真实自动压缩仍未验收。当前脚本测试证明实际客户端 Hook 执行及 BYOK 模型输入交付，不证明真实模型行为；不测试 #155 的 20 分钟任务。

## PR #127 审查续修

审查基于初版 `cfeaeae4`；不通过公开评论触发或回复机器人。

| 场景 | 判定与处理 |
| --- | --- |
| 手动摘要首次携带会话 Hook（评论 4811091357） | 已通过失败回归确认。`compile/run.rs` 在 `/summarize` 或带动态上下文的 `SummarizeAction` 进入模型前追加当前快照；身份由基础历史与编译内容的哈希确定，不依赖本地数据库 ID。`run/engine.rs` 成功摘要后保留最新 request-context，再追加摘要。新回归覆盖两种入口、失败保存、相同输入重试和检查点 Resume；专项通过。 |
| 新快照省略字段 25（评论 4811091351） | 保留当前“客户端快照替换最新上下文”的语义，没有把缺省字段猜成局部更新或强行继承旧 Hook。真实重载确实省略字段，原始历史尚可见；后续压缩只保留最新快照时可能丢失旧标记。其持久化需求/清除语义仍待客户端契约核实，不宣称已解决。 |
| 运行中注入嵌套 request_context（评论 4811091345） | 已在真实 Transport + 合成注入回归复现。有效入口是正在运行的 `ConversationAction`，由 `conversation/runtime.rs`、`output.rs`、`compile/break_messages.rs` 处理，不经过新 Run 的 `hydrate`；仅在 `request_context()` 增加匹配无法修好。完整运行中上下文更新需独立处理消息批次、提交时去重和静态附加上下文，列为 #244 后续项，不伪称本次已覆盖。 |

手动摘要修复增加一项包含两种入口的回归，总计新增八项；原有摘要测试更新为“最新上下文 + 摘要”的检查点契约。初次运行 49 项通过，唯一旧断言要求只保留摘要；更新该断言后该测试单独通过。补修后的本地工作区 1062 项通过、0 失败、51 忽略；最终摘要身份调整另行定向复测通过，最终代码 Clippy 和格式检查通过，完整提交已通过云端 CI。上述手动摘要新增行为尚未真实 Cursor UI 复测，前面的真实 Hook 对照针对初版会话投影修复。失败注入用例和原始日志保留在本机 `.task/issue244-hooks-live-20261205/`，不把该失败混作已通过验收。

## 证据与环境恢复

[结构化证据](2026-12-05-issue244-session-hooks-evidence.json) 包含基线/修复后的请求字段、客户端结果、Hook 时间、Provider 标记计数、历史身份差异及消息哈希，不提交完整模型输入和数据库。

两次隔离服务均使用 `127.0.0.1:63714/63715`，没有并行占用。验收窗口已关闭，runner 已退出，测试端口已关闭；整个 Cursor `settings.json` 逐字节恢复，正式 BYOK 的 49588/49642 端口仍运行。正式安装仍为 1.1.0，本轮验收当前源码，没有替换安装或改变信任/永久审批设置。

本地原始材料保留于 `/private/tmp/cursor-byok-issue244-hooks-20261205` 和 `/private/tmp/cursor-byok-issue244-hooks-fixed-20261205`；runner、解码脚本和测试日志归档在忽略目录 `.task/issue244-hooks-live-20261205/`。当前修复位于 `codex/session-hook-context`，已创建 [PR #127](https://github.com/haohaomin/cursor-byok/pull/127)，已合入并随 v1.2.64 发布，资产和签名已核验。

## 交付记录

最终代码 head `a0c3aaf09ddf752535b2b2350d51aa173bd27bea`，合并 `6083cc2031fa718f895a747fba1aefbd688f183c`；最终分支、PR、Docker 与[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47525826853) 通过。Windows PR 检查首次有三项既有插件测试加载/调用超时，同一 head 的分支 Windows 检查通过；仅重跑失败 Windows 任务后通过，没有放宽测试时限或修改插件代码。自动审查确认手动摘要项已处理，注入更新和省略字段两项边界按上表保留，不声称审查无发现。

[四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47527254185) 已完成，v1.2.64 为正常 Latest；发布提交 `adacf54e227fd316ab6aa0aed1922514c7c0a481` 仅更新五个版本文件。20 项资产、7 份签名、三个更新清单已实际下载核验，中文说明已回读；未安装或运行发布包。

[发布证据](../releases/2026-12-05-v1.2.64-evidence.json)。

发布等待期间追加三个 Transport 失败探针，分别覆盖运行中普通消息的内联/动态上下文，以及动态 InjectContextAction；三个场景的追加文字均送达，但会话上下文标记仍丢失。它们是后续修复的失败基线，临时测试入口已移除，不计入本版本通过的测试数。
