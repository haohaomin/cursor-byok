# #244 续修：独立连接之间的消息交接

同一会话的新连接接管旧连接时，旧 Run 已接受的用户输入可能从当前历史消失。本轮按当前架构修复交接顺序，并保留未确认批次。它补充 PR #128 的跨传输验收边界，不代表完整项目编排已完成。

## 复现

基线 `08b5030cd5e06bfac0b1c625b7e714654239de48`，包含已发布的 v1.2.65。

合成两个独立 Transport，共用真实 SQLite 和 ConversationRegistry：旧连接运行模型，注入包含新上下文的用户输入；收到 Queued 后立即启动新连接，并暂缓旧连接的 KV 确认。旧版会产生一次 Delivered，但新模型请求及最终当前历史均缺少这条输入。基线固定时序探针为 `calls=2 queued=1 delivered=1 stale=0`，预期事件数为 1。

原因是新连接在取消、等待旧 Run 之前就编译请求并读取了旧检查点。旧 Run 随后提交消息，新 Run 却按早先读取的检查点认领会话，覆盖当前历史指针。旧连接还处于初始上下文准备时，也未登记为所有者：它稍后准备成功，反而取消已经开始工作的新连接。四组最终对照中，上述两个场景在基线失败，迟到上下文和准备失败对照通过。

仅等待旧 Run 结束仍不够：输出循环可能正在等待旧客户端的 KV 确认，导致接管卡住。

另一个独立回归确认：旧 Run 已返回交付失败、但调用者尚未处理回执时，新连接取不到已接受的批次。原队列仅在回执被处理后补存，晚于交接。首版待处理批次修复还暴露出成功回执尚未被调用者处理时的重复转交；新增失败回归后，改为独立处理回执，交接前等待回执任务结束，只转交未成功的批次。

最后复核还确认，准备阶段提前取出待处理批次后，若在读取检查点时失败或被取消，下一所有者会丢失这些输入。增加失败回归后，准备阶段仅检查是否存在待处理输入；所有检查通过后，才在启动核心执行前取出批次。接管链仍等待核心完成写入。

迟到的旧静态上下文对照在基线已通过，本轮保留该保护，不将其描述为新修复。及时返回所有 KV 确认的早期夹具在新旧版本均能通过，未用它证明失败。

## 当前实现

```text
server/src/cursor/
├── conversation/
│   ├── registry.rs                # 预留会话所有者；串行交接；保留各 Run 未确认批次
│   ├── pending.rs                 # 按输入事件身份去重、移除和有序转交
│   ├── runtime.rs                 # 传输消息循环及会话内 generation 调度
│   ├── runtime/generation.rs      # 单次 Run 的预留、准备、执行、等待结束和释放
│   ├── output.rs                  # 输出检查点；被接管时取消旧传输等待
│   └── output/injection.rs        # 将实时输入绑定到原目标 Run
└── checkpoint/worker.rs           # 串行生成检查点；所有者退出时终止工作任务
```

```text
旧连接 A 接受输入 → 先记录所属 Run 的未确认批次 → 旧 Run 提交 SQLite
                                     ↓
新连接 B 请求接管 → 预留 B → 取消 A 的模型与输出等待
                          → 等待 A 的服务端 Run 结束
                          → 转交 A 的未确认批次
                          → B 编译请求、读取最终历史
                          → 以现有事件身份去重并继续模型

B 准备期间又被 C 接管 → C 等待 B，B 仍等待 A → 不越过未完成的写入
```

`spawn_run_request` 从 `runtime.rs` 迁入 `runtime/generation.rs`，将单次执行与传输消息循环分开。复用现有 tokio-util 的 TaskTracker 跟踪回执，显式启用其 rt 功能；没有新增 crate，也没有变更数据库 schema 或供应商适配。保留显式客户端检查点的分支语义，没有一律用服务端最新历史替换客户端输入。

未确认批次属于其原 Run，在接管或释放所有权时转交。已送到新 Run 的消息留在新 Run 队列；晚到失败回执不重新入队。后台完成和自动目标续跑不得抢占已预留的新用户 Run。准备失败、取消时也释放预留。

Queued 仍表示内存中已接受；只有 SQLite 提交后才具备持久化保证。旧连接被取消后可能不再显示 Delivered，本轮保证接管模型和最终历史中保留输入且不重复，不宣称旧客户端卡片已实机验证。

## 验证状态

本地最终工作区 64 个 suite、1089 项通过、0 失败、51 忽略；八项新增回归覆盖初始准备、接管、迟到上下文、失败/成功回执及连续三次接管。Clippy（workspace/all-targets，`-D warnings`）、格式和差异空白检查通过。见[结构化证据](2026-12-06-issue244-transport-handoff-evidence.json)。测试使用合成协议、真实传输循环、真实 SQLite 和本地 Provider；没有调用外部模型或操作正式 Cursor。真实 Cursor UI、远程工作区、跨代理协调器及实际 Agent Store 挂载/冲突仍待验收。#155 的 20 分钟任务未测试。

2026-12-10 远端复核：PR #130 已合入 fork main，合并提交 `b13b58f0`。同一头提交 `e2da9aa6` 的 PR CI 中 Linux、macOS、Windows、Frontend 和 Docker 检查通过；push 触发的 Windows CI 有两个插件定义评估测试超时（`google_failed_empty_or_malformed_discovery_preserves_persisted_catalog`、`cancelling_one_preparation_keeps_the_other_snapshot`），因此记录为单个 CI 触发器失败、另一个完整 PR 检查通过，不能称为全绿重试。2026-12-10 GitHub Releases 列表最新仍为 v1.2.65（2026-12-05）；本修复尚未发布，按低频策略未新触发发布或 CI。此远端检查不增加真实 Cursor/模型验收证据。

## 交付状态（2026-12-10）

修复提交 `a3a229dc` 已推送并经 [PR #130](https://github.com/haohaomin/cursor-byok/pull/130) 合入 fork main，合并提交为 `b13b58f`。源码哈希与最终测试一致；PR 触发的 Linux/macOS/Windows/Frontend/Docker 检查通过，另一个同 SHA 的 push-triggered Windows job 有两项插件定义超时，详见上方 2026-12-10 复核。按低频交付策略未额外触发主线 CI 或自动发包，当前 Latest 仍为 v1.2.65；真实 Cursor 验收边界不变。

2026-12-11 续验：补齐中间接管连接准备时取消/失败、第三连接恢复的两个传输回归；50 项相关测试通过，未改生产代码，见[三连接恢复记录](2026-12-11-issue244-interrupted-handoff.md)。
