# #155：摘要结束后的后台完成通知未重试

日期：2026-12-11；服务端基线 `c5bc62d5`，客户端制品 Cursor 3.33.38。本轮在当前原生方法的隔离夹具中复现 **1 项通知滞留，3 项释放对照通过**；服务端摘要专项通过。未修改生产代码或安装版，#155 保持部分完成。

## 原问题与当前证据

本轮重新读取上游 [#155](https://github.com/leookun/cursor-byok/issues/155)：仍 OPEN。原文是未批准 Shell 被当作超时恢复；评论中普通 echo/sleep/循环输出通过，维护者另提约 20 分钟任务。本轮继续处理此前调查扩展出的“任务在手动摘要期间结束”问题，不把它当作原审批问题的同一根因，也不执行用户排除的 20 分钟任务。

[12-05 实机记录](2026-12-05-issue155-real-approval.md)已观察到 Cursor 3.33.23 将通知以 `live_turn` 暂存，摘要成功后超过 132 秒没有发新 Run。本轮不是新版实机重测，而是使用已安装 3.33.38 的原方法，对该时序进行可重复的隔离验证。

## 复现方法

[脚本](reproductions/issue155_summary_completion.mjs)校验制品 SHA-256，然后从 workbench 中提取以下四个方法到 VM：

- `_dispatchPendingCompletionsOnStatusChange`：只订阅 composer.status。
- `_hasLiveTurn`：除 generating 状态，还检查 conversationActionManager 和仍活动的 generation controller。
- `_maybeDispatchBackgroundCompletions`：有活动轮次时暂存；空闲时读取队列并执行完成通知。
- `summarize`：设置 manager/generation，等待执行；finally 清除所属 manager/generation 并注销检查点处理器。

前两个方法的原文 SHA-256 与 3.33.23 已归档摘录完全相同。当前 summarize 清理处也没有显式重试调用。制品哈希、方法范围、对照结果和上游快照见结构化证据（原始材料仅本地保留）。

夹具替换 composer 存储、响应式观察器、后台队列、执行策略和服务依赖。观察器仅在原生声明的依赖值变化时调用回调；状态结束时间由夹具指定。没有执行包入口、真实 UI、Shell、网络或外部模型，也没有改变安装应用或用户数据。

## 状态顺序与对照

```text
摘要开始：status=generating，manager 已设置
  → Shell 完成通知入队
  → 派发检查：live_turn，保留队列
  → status 变为 completed，触发唯一订阅
  → manager 仍存在：再次 live_turn，保留队列
  → 原生 summarize finally：清除 manager 和 generation
  → status 没再变化：该订阅不触发；通知仍在队列
```

以上为同一次摘要生命周期，没有创建新的 Run，也没有重跑 Shell。

| 场景 | 结果 |
| --- | --- |
| 通知在摘要期间到达；status 先结束，再执行原生 finally | **滞留复现**：manager/generation 已清，仍有通知，派发 0 次 |
| 上述滞留后显式调用派发方法 | 通过：通知派发 1 次并确认出队 |
| 先完成原生 finally，再结束 status | 通过：状态变化触发，派发 1 次 |
| 摘要完全收尾后才入队 | 通过：入队触发，派发 1 次 |

脚本以断言确认“失败仍能复现”，因此退出码为 0 不等于四个产品场景全部通过。显式重试仅是隔离对照，未验证任何用户可操作的规避入口。

## 服务端边界

```text
server/src/cursor/conversation/output.rs  # 手动摘要完成信号与检查点发布
  → SummaryCompleted → TurnEnded → 三次检查点发布 → Run 完成
server/tests/compaction.rs                # 摘要替换、原历史保留及完成事件回归
```

当前 `summarize_replaces_model_history_and_preserves_cursor_history` **1 项通过**（其余 50 项未运行），检查一次 SummaryStarted、SummaryCompleted、TurnEnded 和三个一致检查点，以及摘要恢复后的模型历史。它使用合成客户端与 FakeProvider，不证明客户端清理后释放队列。

```sh
node docs/history/issues/reproductions/issue155_summary_completion.mjs
cargo test --locked -p cursor-server --test compaction summarize_replaces_model_history_and_preserves_cursor_history --config 'profile.dev.package.sqlx-macros.strip="none"'
git diff --check
```

本轮没有服务端失败基线，不能通过重复 TurnEnded、延迟猜测、轮询或伪造完成通知来掩盖客户端尚未提交的消息。未修改 Rust 代码，不重复无关全量测试或构建。

## 结论与待验

当前原生方法仍包含与旧版实机现象一致的滞留条件；已把静态推测推进为受控时序复现，但尚未覆盖真正的响应式调度、其他重试入口、整套服务依赖及新版 UI。不能据此宣称 3.33.38 在所有摘要场景必然失败，也不能宣称只修改单一订阅就完成了客户端修复。

下一步应在可用的隔离原生 Agent 环境复测同一时序，并核对 status、manager 清理和队列重试；如仍复现，修复位置是客户端摘要收尾/通知调度，而当前仓库没有该客户端源码。已有服务端与客户端责任边界保持明确。真实供应商、自动压缩和取消/失败交叉仍待验收。

写作时的计数已过时；当前主表逐行复核为 100 个唯一 Issue：13 已完成、49 部分完成、38 未完成，另有 6 项补充。未推送、触发 Actions 或发布，未向上游发送评论。
