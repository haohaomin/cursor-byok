# PR #496：模型分组与输出前故障切换初审

日期：2026-12-03。来源：sunrisegm 的 [上游 PR #496](https://github.com/leookun/cursor-byok/pull/496)，固定 head `fda59c5157a057b9f7b603cfafb88d93faba8d1e`，base `9a8fde279c701b47dae97b7a18ebe92fa0119013`。读取时 OPEN、非草稿、100 个文件，无检查结果、review 或行内评论；作者正文测试计划未勾选。当前 fork 对照为 `a2048f85ea385719185ff93f5f6ccbe4468f2b6c`。

**暂不原样采用。** 原始路由模块在受控调度下复现了迟到请求清除新请求输出绑定的问题；`git apply --check` 同时报告 42 个文件无法直接应用。本轮完成局部并发审查和原 11 项别名集成测试，未移植补丁、未实现产品功能，也未把这项功能加入 v1.2.43。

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

当前 fork（已存在）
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

上层 `cursor/conversation/runtime.rs:617` 在同一连接替换 generation 时等待 `previous_finished`，因此这种顺序本身避免旧/新 Run 重叠。跨连接的 `ConversationRegistry::activate` 会替换当前 handle 并取消旧 handle；是否能形成模块测试中的时序仍须完整链路复现。**模块缺少过期状态保护已被隔离测试证实，但不能据此认定普通 Cursor 会话必然触发此问题。**

## 尚未完成

- 原 PR 的 11 项别名集成测试和两项状态测试已通过；前端、全工作区和完整客户端生命周期检查尚未执行，不视为整个补丁通过。
- 需要用真实临时 SQLite、完整 Run 生命周期和替换请求证明生产路径的可达性，并覆盖迟到错误、取消和工具轮次。
- 需要明确别名绑定与插件账号绑定各自的生命周期，避免跨候选复用旧账号状态；同时核对重启恢复、上下文上限、历史前缀、实际模型用量与指标。
- 未设计或提交当前 fork 的实现；没有改动正式 Cursor、使用真实账号或调用收费模型。

下一步应先补齐完整生命周期失败回归，再按当前模型路由和持久化边界实现。不能把本轮模块复现描述成真实 Cursor 已复现或功能已修复。
