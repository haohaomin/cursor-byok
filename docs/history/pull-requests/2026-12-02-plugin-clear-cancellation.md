# 插件清理取消后的删除锁

日期：2026-12-02。基线为 v1.2.36（`5c546f3`）。这是 [PR #90](https://github.com/haohaomin/cursor-byok/pull/90) 写盘取消修复的同类边界续查；关联上游 [PR #497](https://github.com/leookun/cursor-byok/pull/497) 固定 head `a4199525ab82802d4ed2ac47c2e655bfed04b765` 的存储审查，不声称直接采用其删除实现。

## 已复现与修复

`PluginDataStore::clear` 在异步调用栈持锁，实际目录删除由 Tokio 的阻塞任务执行。取消调用 future 会释放锁，但已经排队的删除仍会继续，允许后续同插件写入与旧删除交叠。

确定性回归在单线程阻塞池排队真实 `clear`，取消调用后检查排他锁。基线 **0 passed / 1 failed**，失败为 `cancelled clear released the lock before directory removal`；没有用定时碰撞假装复现用户真实数据丢失。

```text
server/src/plugin/data.rs  # 插件文件读写及目录删除的排他锁

修复前：异步调用持锁 → 排队删除 → 取消调用 / 放锁 → 删除和新写入可能交叠
修复后：移交 owned guard 给删除任务 → 取消调用
          → 删除完成或失败 / 放锁 → 后续读取、重建和清理
```

阻塞删除任务持有锁直到结束。目录不存在仍为幂等成功；错误继续返回原路径信息；没有更改私有凭据格式、读写接口或重置产品流程。

## 验证边界

新增取消清理、之后重建配置保留、删除失败释放锁、缺失目录重复清理测试；补齐下述 ID 和整体重置边界后，宿主插件全组（真实 Deno Worker、临时文件和临时库）为 **81 passed / 0 failed / 0 ignored**。工作区 Clippy 与格式检查结果见结构化证据。未修改正式插件数据或 Cursor 安装；不扩大真实 OAuth 账号验收结论。

[验证证据](2026-12-02-plugin-clear-cancellation-evidence.json)。

## 路径校验与整体重置复核

同轮路径检查发现，存储组件原先接受 `.`、`..`、`...`、尾随点及大写插件 ID，而安装清单早已禁止这些名称。路径回归在修复前列出五个错误接受值（0 passed / 1 failed），没有对正式目录执行删除。读、写和删除现在复用清单的 `validate_id`，同时保留原长度限制；拒绝测试覆盖三种操作及临时数据根目录保留。

PR 审查指出整体重置只等待 registry operation guard，不能等待取消调用后仍在运行的阻塞 IO。独立回归持有真实数据锁，轮询一次 `reset_inner`：修复前运行时已经进入 Uninitialized，证实卸载越过未完成数据 IO；没有声称此用例已重现操作系统删除错误。修复后，reset 先持有独占操作门闩以禁止新操作，停掉 Worker，再取得所有既存插件数据锁并持有到父目录清理完成。测试释放数据锁后，重置完成且可进入下一生命周期。该顺序同时覆盖脱离调用的写盘与清理。

```text
server/src/plugin/
├── data.rs             # 合法插件 ID、单插件 IO 锁及收集所有既存数据锁
├── state.rs            # 为独占生命周期提供数据锁
└── registry/reset.rs   # 禁止新操作 → 停止 Worker → 等待数据 IO → 卸载/删除根目录
```

已补充“取消后旧键确实消失”的断言，防止只持锁但没有实际删除的实现误通过。两条审查意见分别由顺序回归和数据删除断言处理；最终结果以更新提交的 CI 为准。

## 合并与发布进度

[PR #92](https://github.com/haohaomin/cursor-byok/pull/92) 已合入 main，最终 head `16e6ada5d773237c04fa8730d2a6312b19f21074`，合并提交 `2bb2aedb82fb001c3f12645074b44981ff74a528`。最终分支 CI `46842050933` 与 PR CI `46842058902` 均通过。早期主线 `46849978437` 两次未获得 macOS 运行器，后被新主线取代。最终主线 `0cf2c392` 的 CI `46891858523` 跨平台全部通过，v1.2.37 已发布，20 项资产、7 份签名和 3 个更新清单核验通过。

PR CI 首次 macOS 因 hosted runner 容量不足未获得执行机会，重跑已通过；合并时同一 head 的分支 macOS 已通过。旧 main CI `46845073021` 被后续合并取代，不作为当前主线的成功证据。

合并后统一主线 Linux 日志：49 个工作区 suite，812 passed / 0 failed / 33 ignored；随后启用 Deno 的插件组为 82 passed / 0 failed / 0 ignored，属于重复覆盖，不与工作区计数相加。

最终统一主线 CI 为 815 passed / 0 failed / 33 ignored，另启用 Deno 的插件组 85 passed / 0 failed / 0 ignored；两组有重叠，不相加。
