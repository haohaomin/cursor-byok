# #244：交接输入在 Run 启动写入失败后丢失

2026-12-11；失败基线 `672531a6`。本轮通过 GitHub API 读取上游 #244：仍 OPEN、无评论，仍是 Cursor 3.14.7 的完整编排功能请求。以下是跨连接交接路径的独立缺口，不宣称复现原作者环境或完成整个 Issue。

## 失败证据

原实现完成请求准备后，从 Registry 取走继承输入并启动 Run；但 `claim_run` 和首次 `append_checkpoint` 仍可能失败。此时这批输入既未持久化，也不再位于任何待交付队列，下一连接无法恢复。

新增两个测试先在原代码失败：

- 临时 SQLite 的 `runs` 插入触发器仅拒绝 `failed-start` 请求，模拟 Run 认领写入失败。
- 临时 SQLite 的 `messages` 插入触发器仅拒绝继承输入事件，模拟首次输入事务提交失败。

测试先由真实 Transport 完成一个基线回合，再通过 Registry 的既有投递接口放入继承输入，建立一个启动失败的连接；删除故障触发器后创建下一连接。两条失败终帧都包含 `fixture startup failure`，失败连接没有调用模型；但下一连接历史中的 `ACCEPTED_BEFORE_REPLACEMENT` 数量为 0，预期为 1。

失败日志 `/tmp/issue244-startup-before.log`：2 失败、37 过滤。它使用临时数据库、合成客户端和 FakeProvider，不是运行中的真实 Cursor 输入，也不证明磁盘满或断电恢复。旧连接实时 Queued、三连接准备取消/失败的路径继续由[既有交接回归](2026-12-11-issue244-interrupted-handoff.md)覆盖。

## 修复

```text
server/src/cursor/conversation/
├── registry.rs             # 将继承批次转入当前 Run 保管；提交确认后移除
├── runtime/generation.rs   # 将继承消息置于本轮新消息之前，启动 Run
└── output.rs               # 收到 InitialMessages 提交事件后确认事件 ID
server/tests/user_hook_context/live/
└── startup_failure.rs      # 两类启动写入失败及下一连接恢复回归
```

```text
待交付队列 → 当前 Run 保管副本 + initial_messages → Run 认领 / 首次提交
    提交成功 → InitialMessages 事件 → 移除保管副本
    启动失败 → Run 结束 → 原有 retain_pending → 下一连接继承
```

Registry 按 Run ID 校验所有权；迟到的旧 Run 确认不能清除新所有者的输入。继承批次排在准备期间接受的新批次之前。已经持久化但尚未收到输出侧确认的输入仍可能进入下一轮，继续由已有事件身份去重，保留完整历史前缀。没有修改数据库结构、供应商协议或事件身份，也没有把“Queued”提升为进程崩溃前的持久化保证。

## 验证与边界

修复后两条失败回归通过（`/tmp/issue244-startup-after.log`），均断言恢复模型恰好收到一次继承输入、SQLite 恰好保留一次事件、之前的模型历史为后续完整前缀、稳定 prompt 不变。

Registry 专项 9 项通过，包含新增的保管/确认控制：失败时按旧输入、新输入顺序转交；提交成功后只转交新输入；非所有者确认不生效。该定向命令的三个集成测试目标因同一筛选字符串全部被过滤，不把它们计为通过；完整套件结果另列。

最终 `cursor-server --all-targets` 的 58 个结果摘要汇总为 **1092 通过（539 单元 + 553 集成）、0 失败、51 既有忽略**。其中 `user_hook_context` 39、`prefix_stability` 13、`checkpoint_recovery` 4、`compaction` 56 项均通过；它们包含于全量，不重复相加。全目标 Clippy（`-D warnings`）、格式与差异空白检查通过。

使用本机 SDK `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk` 及既有 SQLx 宏 strip 配置：

```sh
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --all-targets
cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --all-targets -- -D warnings
cargo fmt --all -- --check
git diff --check
```

完整输出为 `/tmp/issue244-startup-full.log` 和 `/tmp/issue244-startup-clippy.log`；两个命令均退出 0。

真实 Cursor UI、真实供应商、进程崩溃恢复与完整编排仍未验收，#244 保持部分完成。未操作安装版及其数据；本轮修改仅本地，未推送、触发 GitHub Actions 或发布。
