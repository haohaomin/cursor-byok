# 插件读取取消后的文件锁

日期：2026-12-02；基线 `2bb2aedb82fb001c3f12645074b44981ff74a528`。这是 PR #90/#92 存储取消修复的后续检查，关联上游 PR #497 的存储审查；独立实现，未采用其 API 1 存储补丁。

## 复现与实现

`PluginDataStore::read` 原先在异步调用栈持锁，`tokio::fs::read` 将实际读取交给阻塞任务。取消调用 future 会释放锁，实际读取仍可能尚未结束；后续清理和整体重置无法通过该锁等待它。基线的确定性回归为 **0 passed / 1 failed**，失败为 `cancelled read released the lock before disk completion`。

改为把 owned guard 移入执行 `std::fs::read` 的阻塞任务，读取、解析成功或失败后才释放。与已修复的写入、删除采用相同的锁寿命；缺失文件仍返回 null，JSON/IO 错误继续返回错误。没有更改凭据格式或引入新的存储路径。

```text
server/src/plugin/data.rs    # 读、写、删除的文件任务持有单插件锁
server/src/plugin/state.rs   # 向整体重置提供数据锁屏障（本轮未改）
server/src/plugin/registry/reset.rs
                            # 禁止新操作 → 等待既存 IO → 删除（本轮未改）

取消异步读取 → 文件任务继续并持锁 → 文件句柄关闭 / 放锁 → 后续清理或重置
```

## 验证与边界

- 使用临时目录和一个被显式屏障占用的阻塞线程，轮询真实读取一次后取消；不依赖定时碰撞。
- 修复后确认单插件锁仍占用，整体重置使用的 `lock_all` 等待读取；释放屏障后原值保留，后续清理完成。
- 缺失文件、损坏 JSON、目录代替文件的 IO 错误都覆盖；错误后可以重新写入并读取。
- 审查补充 Unix FIFO 活跃读取回归：写端握手证明真实读端已经打开，再阻塞数据/EOF、取消 async future，确认单插件锁和 `lock_all` 仍等待；放行并关闭文件后清理完成。刻意在进入 IO 时提前释放 guard 的变异版本为 **0 passed / 1 failed**，失败为 `cancelled active read released its data lock`，证明测试覆盖实际读取阶段。该 FIFO 用例在 macOS 本机通过，仅适用于 Unix；Windows 保留排队取消及错误回归。
- 最终宿主插件全组（含真实 Deno Worker）**85 passed / 0 failed / 0 ignored**。工作区 Clippy 和最终 CI 记录见 [结构化证据](2026-12-02-plugin-read-cancellation-evidence.json)。
- 基线证实的是锁提前释放，没有声称直接复现 Windows 文件删除错误、正式账号损坏或数据丢失。正式环境未修改，真实 OAuth 账号未验收。

[PR #94](https://github.com/haohaomin/cursor-byok/pull/94) 已提交推送。同步已合入 PR #93 的主线 `e65feb7` 后，前端十三项状态回归、类型检查和生产构建通过；最终合并和发布见下方。

## 合并与发布

PR #94 已合入 main，最终 head `202f9057b0ebbed76abe46ac15ade2cec3314bf2`，合并提交 `609a9070a4da6f87c73aa26d00d27d30f46de90f`。最终分支 CI `46851552380` 通过；PR CI 也全部通过。最终主线 `46891858523` 跨平台全部通过，已随 v1.2.37 发布，20 项资产、7 份签名和 3 个更新清单核验通过。
