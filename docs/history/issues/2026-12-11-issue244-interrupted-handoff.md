# #244：接管连接准备失败或取消后的三连接恢复

日期：2026-12-11；生产代码基线：`b5e35526`。本轮两个新增传输回归通过，没有复现输入丢失，不修改生产逻辑。#244 保持部分完成。

上游 #244 本轮读取仍 OPEN、无评论，内容是旧 Cursor 3.14.7 的完整编排能力请求。这里仅补[跨连接交接修复](2026-12-06-issue244-transport-handoff.md)的验证，不代表 Projects、跨代理协调器及 Agent Store 全部完成。

## 验证路径

```text
server/tests/user_hook_context/             # 用户输入及上下文传输回归
└── live/handoff.rs                         # 独立连接接管、准备失败及恢复
server/src/cursor/conversation/             # 生产会话生命周期，本轮未改
├── registry.rs                            # 保留所有者、等待前序写入和转交输入
└── runtime/generation.rs                   # 准备上下文、启动 Run、释放所有权
```

```text
连接 A：模型运行 → 接受新输入并返回 Queued → 客户端 KV 确认暂缓
连接 B：接管 A → 请求缺失的静态上下文
    ├─ 客户端 CancelAction → canceled 终帧
    └─ 客户端 RequestContextError → 错误终帧
连接 C：收到 B 终帧后创建 → 加载现有会话 → 模型继续 → 持久化最终历史
```

两个场景都经过真实 Transport、会话运行循环、上下文 RPC 和临时 SQLite。仅模型为本地确定性 Provider，客户端消息为合成夹具，没有运行真实 Cursor 或外部模型。

断言包括：

- 每个传输都在 10 秒上限内结束；B 明确返回错误，取消场景必须为 `canceled`。
- 只有 A、C 两次模型调用；B 的准备失败或取消不会调用模型。
- C 的 provider-visible 历史完整保留 A 的初始历史前缀，稳定 prompt 不变。
- A 已接受的用户输入在 C 模型历史中恰好出现一次，最终 SQLite 中对应注入事件也恰好一次。
- C 获得自己的最新上下文，同时保留 A 已接受输入的上下文；B 的未完成上下文和用户正文不进入 C 请求。
- 未交付的迟到旧输入、原有初次准备失败等四项对照继续通过。

此测试不保证 A 的旧界面显示 Delivered：接管会终止其输出等待。也不单独证明此输入究竟由 A 在结束前持久化，还是由未确认队列转交；断言是对外可见的最终历史和模型请求正确。未确认回执/队列自身的转交边界继续由已有 Registry 回归覆盖。

## 远端交付状态复核（2026-12-11）

只读核对 [PR #130](https://github.com/haohaomin/cursor-byok/pull/130)：已于 2026-12-10 合入 `main`，合并提交为 `b13b58f0`。该 PR 的 Linux、macOS、Windows、前端和 Docker 检查中有一组 Windows 重复运行曾失败，但同一 PR 的另一组 Windows 检查已成功，PR 最终状态为已合入；不能把这次重复失败写成当前代码失败。当前 origin 最新发布仍为 `v1.2.65`（2026-12-05），未包含 `b13b58f0`，本轮不触发新的 Actions 或发布。

## 检查与边界

`cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test user_hook_context --test prefix_stability --test checkpoint_recovery`：共 50 项通过（33 + 13 + 4），0 失败。新增两项首次运行即通过；不存在本轮生产失败基线，不能称为新修复。

在 `56576915` 之后重跑同一命令的日志 `/tmp/issue244-handoff-head.log` 中，`user_hook_context`、`prefix_stability`、`checkpoint_recovery` 分别为 37、13、4 项通过，合计 **54 项通过、0 失败、0 忽略**。2026-12-11 在基线 `42163226` 复核全部三个结果摘要后更正：此前误把单个套件的 37 项写成总数；旧轮次的 50 项记录仍保留。本次仅重新汇总既有日志，没有重跑测试。

`cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test user_hook_context -- -D warnings`、格式和差异空白检查通过。仅测试及文档变更，未重复桌面构建或整套工作区测试；前轮全量 1095 项结果只属于前轮基线，不计为新增测试已做全量验收。

真实 Cursor UI、真实供应商、客户端崩溃/重启和进程级断电恢复仍未覆盖；Queued 仍只是内存接受，不承诺崩溃前未提交数据的持久性。没有操作安装版及其数据，没有推送、触发 Actions 或发布。
