# PR #496：模型分组审查与当前架构实现进度

日期：2026-12-03。来源：sunrisegm 的 [上游 PR #496](https://github.com/leookun/cursor-byok/pull/496)，固定 head `fda59c5157a057b9f7b603cfafb88d93faba8d1e`，base `9a8fde279c701b47dae97b7a18ebe92fa0119013`。读取时 OPEN、非草稿、100 个文件，无检查结果、review 或行内评论；作者正文测试计划未勾选。当前 fork 对照为 `a2048f85ea385719185ff93f5f6ccbe4468f2b6c`。

**不原样采用；独立实现已由 fork PR #106 合入，并随 v1.2.45 发布核验。** 原补丁的跨连接旧 Run 覆盖新 Run 绑定，已通过真实服务端生命周期和本地 HTTP 模型在受控调度下复现。原有 11 项测试仍通过，无法覆盖该竞态。当前从 `5d69a46a7aff0ead5fd9eafafd99332878478cec` 建立 `codex/model-alias-groups` 分支，按当前架构实现；v1.2.45 起包含此功能。

## 产品目标与当前差异

原 PR 希望一个模型名称对应按优先级排列的 API/插件目标；在输出前遇到 429、鉴权错误、上游错误或超时时尝试备用目标，并在会话中保留成功目标。范围还包括模型目录、设置页、指标和三个数据库迁移。

```text
原 PR（尚未采用）
server/src/
├── alias/resolver.rs       # 155 行；候选顺序、单次尝试与输出前切换
├── alias/state.rs          # 247 行；进程内健康状态、会话偏好和当前 Run 输出绑定
├── alias/catalog.rs        # 322 行；API/插件目录与能力交集
├── provider/router.rs     # 488 行；别名入口与单目标供应商调用
└── run/model_cycle.rs      # 559 行；消费模型事件并处理取消

初审时的 fork 基线（a2048f85）
server/src/model/
└── call_state.rs           # 17 行；同一次逻辑模型调用及外层重试共享插件账号绑定
```

以上为实际文件总行数，包含测试、注释和空行，不包含生成代码。原 PR 使用进程内状态；当前 fork 已增加账号选择、输出边界和重试共享状态，不能把别名候选切换直接拼接到旧版路由。当前 `plugin/registry/selection.rs` 还会拒绝同一逻辑调用切换插件账号所属范围，因此跨候选复用旧绑定不是可直接采用的接法。数据库与前端也已变化，后续实现应按当前模块拆分评估。

## 已执行的隔离复现

从固定 head 原样提取 `alias/resolver.rs` 和 `alias/state.rs`，并与 GitHub Contents 返回内容逐字节核对。使用单独临时 Rust crate 编译，替代外围 Store、目录和 Provider，精确控制目录读取完成时机；没有真实数据库、HTTP 模型、账号或 Cursor。测试代码及依赖锁保存在本任务的 `.task/pr496-alias-audit/resolver-repro/`，结果摘要与源文件哈希见 [结构化证据](2026-12-03-pr496-alias-evidence.json)。

```text
旧 Run：检查 active_run → 通过 → 等待目录读取
新 Run：成为当前 Run → begin → 主模型输出 → commit(主模型)
旧 Run：目录读取恢复 → begin(旧 Run) 清除新 Run 的输出绑定
                      → 发现取消或不是当前 Run → 返回 Cancelled
新 Run：下一轮工具结果调用 → 误以为尚未输出
                         → 主模型返回模拟 503 → 请求备用模型
```

原实现 `begin` 只比较 Run ID 是否相同，不判断调用者是否过期；在异步读取目录和设置之后，缺少能与状态更新形成一致边界的所有权验证。旧请求最后返回取消，并不能恢复已覆盖的状态。

| 用例 | 结果 |
| --- | --- |
| 原 `state.rs` 的两项健康状态/顺序切换测试 | 2 通过 |
| 无旧请求时，当前 Run 已输出后下一轮主模型失败 | 通过：返回错误，不请求备用模型 |
| 已取消旧请求的目录读取迟到 | 失败：新 Run 下一轮请求备用模型 |
| 仅已过期的旧请求目录读取迟到 | 失败：同样丢失新 Run 的输出绑定 |

合计 **3 passed / 2 failed**。追加与原 `model_cycle.rs` 相同的 `biased select` 顺序（先轮询模型流，再处理取消）后，结果相同。该顺序可让已就绪的旧请求继续执行到状态更新；测试只模拟这一轮询边界，不是完整 `consume_model_cycle` 或 RunEngine 集成验收。

## 原补丁集成检查与上层边界

从 GitHub 下载固定 head 的完整源码到独立临时目录，仅把 `config::managed_data_dir` 固定到该副本的测试路径；模型、路由和 11 项 `aliases.rs` 测试保持原样。修正本机 `sqlx_macros` 的 `LINKEDIT` 动态库构建问题后，使用 `profile.dev.package.sqlx-macros.strip="none"` 运行，**11 passed / 0 failed / 0 ignored**。测试使用临时 SQLite 和本地 HTTP provider，未初始化真实插件运行时、登录账号或调用收费模型。隔离路径替换产生一个未使用常量警告，不是 Clippy 验证。

上层同一连接替换 generation 时等待 `previous_finished`，避免旧/新 Run 重叠。跨连接的 `ConversationRegistry::activate` 替换 handle 并取消旧 Run，不等待其结束。随后增加的完整服务端测试证实了跨连接路径可达，详见下节；仍不能据此声称已在原生 Cursor UI 复现或测得发生频率。

## 完整服务端生命周期复现

在固定 head 的隔离源码副本中，增加 `aliases_lifecycle.rs`。使用真实 SQLite、两个 Cursor Transport、ConversationRuntime、ConversationRegistry、RunEngine、protobuf 输出、checkpoint 确认与 localhost HTTP OpenAI Chat 端点。

唯一调度插桩位于真实 `alias_settings().await` 之后、`state.begin` 之前，暂停旧 Run 的工作线程，模拟该边界的抢占；未替换 Store、路由决策或模型循环。测试返回合成 Read 结果与 ExecClientStreamClose，不执行真实文件工具。

| 测试 | 结果 |
| --- | --- |
| 普通工具往返 | 通过：调用 `primary → primary`，第二次 503 后终止 |
| 同连接替换 | 通过：新 Run 等旧 Run 结束，已输出后不切换 |
| 跨连接旧 Run 迟到 | **失败**：调用 `primary → primary → backup`，主模型已输出仍切换备用 |

合计 **2 passed / 1 failed / 0 ignored**。失败用例输出 `PRIMARY_STARTEDBACKUP_AFTER_OUTPUT`，一次 Read，最终成功结束；旧 Run 的数据库状态和协议输出均确认已取消。说明取消本身未防止旧 `begin` 清除新绑定。测试、调度插桩、日志保留于 `.task/pr496-alias-audit/lifecycle-repro/`，哈希见结构化证据。

## 当前分支实现与行为

当前分支已接通配置、路由、记录和管理界面，未合入或发布。原补丁不直接采用；[使用说明](../../model-groups.md)描述配置和统计口径。

```text
server/
├── migrations/0015_add_model_aliases.sql  # 51 行；组、成员、偏好和调用关联的约束
├── src/alias/                            # 配置、目录能力与来源冷却
├── src/store/aliases.rs                  # 250 行；分组与成员的原子 CRUD/排序
├── src/store/aliases/
│   ├── preferences.rs                   # 42 行；仅当前 Run 可写入会话偏好
│   ├── calls.rs                         # 55 行；读取候选关联与汇总调用/切换
│   └── settings.rs                      # 28 行；持久化超时与冷却
├── src/model/
│   ├── run_state.rs                     # 119 行；Run 独占模型绑定与已解析选项
│   └── call_state.rs                    # 70 行；每次调用的独立候选账号状态
├── src/provider/router/
│   ├── aliases.rs                       # 182 行；有界候选切换与输出绑定
│   └── aliases/resolution.rs            # 95 行；预算前固定选项/能力
├── src/run/engine.rs                    # 分配 Run 状态；工具轮次与用量锚点消费它
└── src/control/aliases.rs               # 管理 HTTP 路由
apps/desktop/src/features/aliases/        # 创建/编辑/排序、设置、连接测试和统计
```

行数为文件实际总行数，包含注释、空行及文件内测试，不包含生成代码；测试目录另有完整生命周期、HTTP 路由和持久化回归。

```text
Cursor/管理请求 → 解析组的有效模型与预算 → 本次 Run 持有固定计划
  → 跳过缺失、禁用或冷却来源 → 为候选建立独立账号状态
  → 原有 API/插件适配器 → 调用记录与分组信息同时写入 SQLite
  ├─ 输出前 429/鉴权/临时 HTTP/网络故障：冷却后尝试下一个候选
  ├─ 请求或配置错误：返回错误
  └─ 首次文字/思考/工具事件：绑定实际目标 → 条件保存会话偏好
       → 工具往返/同一次调用重试：保持该模型与原有历史
       → 新 Run：创建新计划和绑定；迟到的旧 Run 只能操作旧对象
```

API 来源外键更新级联，密钥变化保留成员 ID；删除来源保留明确的缺失成员。插件使用当前稳定 ID。改名不改变 `alias:<UUID>`，不保存旧名称兼容表。同一个成员 ID 不能换成另一来源。

会话偏好由一条 SQL 同时检查 active Run、运行状态和启用成员。推理选项在预算前固定；显式摘要/审批参数仍服从候选容量。组内任一可用目标关闭图片时，两条适配器路径都过滤图片；未知插件上下文容量仍无法由服务端推断。实际来源参与用量锚点摘要，新来源不复用旧来源的测量；辅助摘要使用独立状态，不抢占前台绑定或偏好。

插件保留账号恢复/切换；候选之间不共享账号范围。HTTP 状态、Retry-After 和宿主网络错误通过结构化字段传递，错误文本出现“503/timeout”不会让 400 自动切换。自动审批的严格完成证明要求继续拒绝插件模型，不能通过分组绕过。

调用记录保留实际供应模型；分组关联在同一事务内写入，插件账号重试同样关联。指标区分逻辑调用、上游尝试和模型切换；概览按组筛选不会混入直接调用相同模型的记录。删除组保留历史，清除全部统计通过外键清理关联。

## 当前实现验证

- 当前完整服务端生命周期 **3 通过**：普通工具往返、同连接替换、跨连接旧请求迟到。使用真实 Transport/ConversationRuntime/RunEngine/SQLite/HTTP，测试包装器只在已解析模型后延迟旧请求派发，不修改生产调度。新版本允许同一模型的瞬时故障重试，因此 HTTP 序列为 `primary → primary(503) → primary(成功)`；无备用模型调用，一次 Read。用量锚点绑定实际来源，会话偏好正确，重试请求完全一致，历史保持结构前缀。
- 关键路由/生命周期/混合组定向命令 **24 通过**（过滤器也匹配少量既有 alias 命名测试）；覆盖实际 HTTP、Deno 进程、取消、首响应超时、来源删除、全组耗尽、预算、参数冻结、图片交集、严格审批边界、统计和管理连接测试。
- 新增失败基线：插件账号重试统计漏记（1 失败）；显式摘要容量未读取（1 失败）；插件图片交集未执行（1 失败）。修复后都包含在上述通过结果中。参数冻结较早基线也已复现并修复。
- 浏览器 **15 组通过**：创建/改名、嵌套菜单 Tab/Escape、单选 Tab/Shift+Tab 离开菜单、820×558 最小尺寸、设置、测试中禁用仍可取消、统计、保存失败草稿、成员/组拖动、启停删除、概览筛选、Commit 保存稳定组 ID、缓存页面返回。界面是真实 React，管理响应通过合成 fetch 返回；已目视检查最小窗口编辑器与组列表截图。
- 入口协议 **2 项通过**：启用真实 NativeForwarder 的对外 API 仍通过组路由；Chat/Responses/Messages 三种入口各覆盖流式和普通响应，503 后切换且目录改名保留 ID。Cursor Commit protobuf 入口同样使用真实 ProviderRouter/HTTP，禁用组后拒绝生成。
- 连接池 **4 项通过**：普通调用与分组调用各保留独立且有界的池；切回单槽缓存时本地 TCP 连接复用测试失败。测试显式绕过本机代理；早期未隔离代理的 peer-port 失败不能单独证明缓存故障。
- 完整 Deno 宿主/插件生命周期 **104 通过**。初测两项既有账号断言失败，进一步用真实插件流进入 `consume_model_cycle` 复现额度耗尽被错误标记为可外层重试；修复后保留账号错误的终止语义，同时携带结构化限流/冷却信息供模型组选择备用。
- 四个内置插件的 Deno 测试通过：Grok 23、Codex 47、Antigravity 53、Copilot 24。仅隔离请求/账号夹具；没有真实登录或付费模型。
- 前端 `npm run check` 已通过（24 项 store 测试、类型检查、生产构建）。Clippy `--workspace --all-targets -- -D warnings`、格式检查通过。首次实现提交 `a2759a4` 的全工作区 55 个结果组：**893 passed / 0 failed / 43 ignored**；被跳过的 Deno 生命周期用上述专门命令另行执行。桌面 debug/no-bundle 构建通过。Rust 宿主统计互有重叠，不与工作区通过数相加；命令、结果和日志哈希见结构化证据。

## PR 审查后的补充修正

已推送 [fork PR #106](https://github.com/haohaomin/cursor-byok/pull/106)。首次提交 `a2759a4` 的 PR CI 四项全部通过；同提交的 push CI 中 macOS 等待 15 分钟后取消，未获得 runner、未执行步骤，其余三项通过。

自动审查的两项 P2 均先复现再修复：

- 并发新尝试开始后，旧尝试返回 429；若新尝试取消，旧实现丢弃旧 429，下一轮错误请求主模型。真实 HTTP 回归从 `primary → primary → backup → primary` 修正为 `primary → primary → backup → backup`。健康状态现在只让较新的已完成结果覆盖旧结果；既有“较旧错误不得覆盖较新成功”测试仍通过。
- 单选模型菜单的 Tab 曾循环停在同一选项。现在关闭菜单并按正常顺序移到相邻控件；浏览器分别验证 Tab/Shift+Tab，原有多选菜单和父对话框的焦点约束仍通过。

补充修正的本地定向测试 24 通过、浏览器 15 组通过，前端、Clippy 和桌面 debug/no-bundle 构建通过。最终提交 `b7f60c13` 的分支和 PR 跨平台 CI 均已通过，两项审查线程已解决。

## 合入与发布

- [PR #106](https://github.com/haohaomin/cursor-byok/pull/106) 已合入，merge `203aba45d1e7c62203e4c2849137be8fc3be272f`；临时分支已清理。
- 最终 [PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47101115778)、[分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47101108633) 和 [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47103420405) 全部通过。最终 PR Linux 工作区 52 个结果组：892 passed / 0 failed / 43 ignored；插件专项 Linux/macOS 各 104、Windows 103 通过。计数有重叠，不相加为独立用例总数。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47105532961) 成功；[v1.2.45](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.45) 为正常 Latest，20 项资产、7 份签名、三个更新清单和五个版本文件已核验，中文发布说明已回读。[发布证据](../releases/2026-12-03-v1.2.45-evidence.json)。

## 交付边界

已完成代码、自动化验证、合并和发布。原生 Cursor、真实供应商/账号以及原生桌面交互均未验收；没有修改正式 Cursor，不运行 #155 的 20 分钟任务。完整产品目标保持不变，不把合成客户端或浏览器管理夹具当作原生验收。
