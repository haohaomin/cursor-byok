# Issue #172：普通工具结果在检查点确认前断线

日期：2026-12-11，生产逻辑基线 `141cddba`。Read、Shell 两项新增回归通过，未复现新的生产缺陷；本轮只增加测试和证据，不修改生产行为。上游 #172 仍 OPEN，最后更新于 2026-07-30，原报告涉及中断后遗失已输出文字及工具结果。

## 覆盖的生命周期

```text
server/tests/issue172_repro.rs                # 既有主动取消、供应商失败和恢复场景
server/tests/issue172_repro/disconnect.rs     # 新增 Read / Shell 断线与数据库重开场景
server/tests/tool_presentation/edits.rs       # 既有编辑卡片、文件状态断线恢复
```

```text
首个连接：模型文字 + Read 或 Shell → 合成客户端返回成功
  → canonical ToolResult 提交 → ToolCallCompleted
  → 收到后续 SetBlob 请求，但不确认 → 断开连接并关闭 TransportRegistry
  → 丢弃句柄和 Store → 重新连接同一临时 SQLite
新连接：无客户端检查点的 Resume → 从服务端持久化历史继续
  → 再次 Resume → 再次核对历史和工具执行次数
```

断线依据实际协议事件触发，不用睡眠推测竞态。Shell 返回 stdout、stderr、退出事件和 StreamClose；首次夹具漏发 StreamClose 导致工具尚未完成时超时，补齐后通过，这不计为生产缺陷。

两项测试均核对：

- 断线时仅执行一次工具、仅调用一次模型，成功后的检查点尚未发布。
- 成功结果在断线前已经持久化；Read 正文完全相等，Shell 包含 stdout 和 stderr。
- 重开数据库以及两次恢复后，完整 canonical 历史仍以前述提交为前缀。
- 每次恢复仅新增一次模型调用；模型历史中的成功结果与断线前完整结果逐字段相等且仅有一条，已输出文字也仅出现一次。
- 后续模型请求保留前一次请求的完整前缀，恢复期间没有新的工具执行请求。

## 验证与边界

使用临时 SQLite、FakeProvider 和合成 protobuf 客户端。未读写安装版数据，也没有实际执行 Shell 命令或读取用户文件。

命令设置 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`，Cargo 附加 `--config 'profile.dev.package.sqlx-macros.strip="none"'`：

```sh
cargo test -p cursor-server --test issue172_repro --test tool_presentation --test checkpoint_recovery
cargo clippy --locked -p cursor-server --test issue172_repro --test tool_presentation --test checkpoint_recovery -- -D warnings
cargo fmt --all -- --check
git diff --check
```

三组共 55 项通过（检查点恢复 4、#172 6、工具展示 45），0 失败；Clippy、格式及 diff 检查通过。结果见同名 JSON 的日志摘要。这里验证的是已收到并提交的普通工具结果恢复，不验证原生卡片重放、真实 Cursor Resume 行为、供应商生成质量或强杀进程；客户端明确提交旧检查点时的分支选择也不属于本轮场景。文件编辑的卡片和 Review 状态边界仍以[既有断线修复](2026-12-11-issue172-edit-disconnect.md)为准。

#172 保持部分完成。主表重新逐行统计为 100 个唯一 Issue：13 已完成、49 部分完成、38 未完成；补充表仍另计。本轮未推送、触发 GitHub Actions 或发布。
