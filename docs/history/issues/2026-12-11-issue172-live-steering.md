# #172：运行中补充指令丢失已输出文字

基线：`64460c29`，隔离 worktree `codex/issue318-status`。上游 #172 仍开放；原报告包括中断后已输出随机字符串和已完成工作丢失。本次核验普通补充消息与 InjectContext 两个实时中断入口。

## 复现与原因

使用临时 SQLite、FakeProvider 和真实 Transport 协议处理器：先完成一次 Read，再输出 `VISIBLE_BEFORE_STEERING_172` 并保持流打开。测试收到客户端 TextDelta 后立即发送补充指令，随后读取下一次模型请求。

修复前，两条回归均失败：客户端已经收到的标记在下一次模型历史中出现 **0 次**，预期 **1 次**。已完成 Read 的结果与此前历史仍在，缺口定位为本轮尚未正常结束的文字。

`RunCommand::Cancel` 和供应商失败路径已有 `preserve_text`，但 `BreakMessages` 仅等待取消、累计用量，然后丢弃本次文字，直接追加新消息。

## 修复

```text
server/
├── src/run/engine.rs                    # 实时中断先保存本轮文字，再追加补充指令
├── src/run/interruption.rs              # 复用既有追加式持久化与检查点确认，不改协议
└── tests/issue172_repro/steering.rs      # 两种入口的实时中断、数据库重开和重复恢复
```

顺序为：取消当前模型流 → 收集完整/部分文字 → 持久化并等待检查点确认 → 发 CycleInterrupted → 追加排队及中断输入 → 下一次模型调用。保留同一 Run 生命周期；数据库重开后的 Resume 使用新的 Run。

不修改旧消息，不增加供应商专用分支。已有保存函数继续排除空文字和未完成的压缩摘要，沿用每次模型调用/重试的唯一标识和去重逻辑。

## 验证

- 两条回归修复前均失败，修复后均通过；客户端收到文字后才中断，没有用延时猜测时序。
- 下一次请求保留上次模型历史的精确结构前缀及相同系统指令；已完成文字、Read 结果、部分文字各出现一次，新指令位于保存文字之后。
- 重开 SQLite 后完整消息等于关闭前消息；连续两次不携带客户端检查点的 Resume 均保留历史前缀和各项内容，成功 Read 不重执行。
- 服务端 `cargo test -p cursor-server --locked --all-targets`：58 个测试目标，**1094 通过、0 失败、51 项既有忽略**（539 单元 + 555 集成）。
- 全目标 Clippy（`-- -D warnings`）、格式及 `git diff --check` 通过。

本机 Rust 命令使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk` 和 `--config 'profile.dev.package.sqlx-macros.strip="none"'`，沿用既有 SQLx 宏动态库构建配置。

本机日志：`/tmp/issue172-steering-before.log`、`/tmp/issue172-steering-after.log`、`/tmp/issue172-steering-full.log`、`/tmp/issue172-steering-clippy.log`。日志为临时文件，核心失败值和验证范围已记录于本文。

## 边界与交付

FakeProvider 和合成客户端协议输入不代表真实 Cursor UI 或外部供应商验收。本轮未验证真实模型是否会遵循新指令、原生中断按钮或显式旧检查点的分支选择；不将本修复外推为这些路径已验收。#172 保持部分完成，新增修复仅本地，未推送、触发 GitHub Actions 或发布。
