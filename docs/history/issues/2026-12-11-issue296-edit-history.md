# #296 / #464：编辑历史与 Review 的验证边界

2026-12-11；基线 `41891c52`，工作分支 `codex/issue318-status`。本轮只新增回归及调查记录，未修改生产逻辑，未推送、触发 Actions 或发布；未操作安装版应用及真实数据。

后续进展：同日已核对当前原生 Review 契约并独立补修文件状态生成，两项现改为部分完成，见[续修报告](2026-12-11-issue296-review-file-states.md)。以下保留本次调查时的结论。

## 原报告与当前结论

- [#296](https://github.com/leookun/cursor-byok/issues/296) 仍 OPEN。正文说实际发生编辑但历史不可见；[8 月 12 日评论](https://github.com/leookun/cursor-byok/issues/296#issuecomment-5264706711) 指出旧 `compactPatchEditHistoryEditResult` / `compactWriteHistoryEditResult` 丢弃 diff、增删行数及 Message，并报告在自己的 fork 补回后未再出现。清单此前“仅截图，待补信息”遗漏了这条具体线索。
- 当前 Rust 实现不含上述函数。成功的 Write / StrReplace 从隐藏 Read 的 before 和待写 after 生成 diff 与行数；结果限长后，实时卡片和检查点步骤共用同一个 `ToolCompletion`。本轮两项真实服务端传输回归均未复现字段丢失。
- [#464](https://github.com/leookun/cursor-byok/issues/464) 仍 OPEN、无评论，原环境为 BYOK 1.0.0、Cursor 3.21.9、官方 Pro 账号及 DeepSeek。尚不能确认它与 #296 是同一根因。
- 两项仍标 `☐`；#296 已有具体排查线索，优先级由 D 调整为 B。未把服务端卡片验证标成原生 Review/回滚验收。

## 当前路径

```text
server/
├── src/cursor/tools/edit.rs                  根据 before/after 生成编辑摘要
├── src/cursor/tools/tool_call_result/gate.rs  限制结果大小；保留 diff 和行数，移除完整快照
├── src/cursor/checkpoint/steps.rs             保存完成工具的展示步骤
├── src/cursor/checkpoint/turns.rs             将步骤写入内容寻址 blob
└── tests/tool_presentation/edits.rs           验证实时卡片与重开后的检查点一致
```

脚本 Provider 发出 Write / StrReplace → 服务端发出隐藏 Read / Write → 合成客户端返回执行成功 → 实时 EditToolCall → SQLite 检查点 blob → 序列化/解码检查点 → 重开 SQLite、创建新 TransportRegistry → 下一用户轮 → 再读取历史编辑步骤。

两种工具使用 `keep\nold\n` → `keep\nnew\nadded\n`：断言实时卡片的路径正确、增加 2 行、删除 1 行，diff 含删除 old 和新增 new/added；首次检查点、重开后的检查点、下一轮的旧编辑卡片均与实时卡片完整相等，并确认下一轮没有重新执行编辑。当前生成的 Message 为 None，不宣称覆盖非空 Message 的外部输入。

## 验证结果

- 新增两项 Write / StrReplace 专项通过。
- 相关四套件共 103 项通过：`tool_presentation` 35、`checkpoint_recovery` 4、`prefix_stability` 13、`compaction` 51。
- 命令：`cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --test tool_presentation --test checkpoint_recovery --test prefix_stability --test compaction`。
- `cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' --test tool_presentation -- -D warnings`、`cargo fmt --all -- --check`、`git diff --check` 均通过。原报告及机器可读结果见 证据（原始材料仅本地保留）。

这是服务端真实传输、检查点和 SQLite 的受控集成测试；模型和客户端文件执行器均为合成输入，没有实际编辑用户文件，没有启动 Cursor UI，也不是整个进程退出后的实机恢复。

## 剩余边界

历史卡片的 diff 与 Review 文件列表是不同数据路径。当前 `CheckpointBuilder` 保留已有 `file_states_v2`，未从成功编辑步骤派生新条目；已有 [#341 调查](2026-10-11-issue341-check.md) 记录过旧客户端隔离条件下空文件状态导致文件列表为空，而实际 Undo / Restore Checkpoint 又分别验收通过。因此不能由本轮卡片测试推断文件列表、回调关联、Undo 或 Restore Checkpoint 正常，也不能仅凭旧客户端探针为当前客户端补造状态。

下一步应确认 Cursor 3.33.38 的 Review 读取契约，并在隔离文件上比较实时编辑、检查点覆盖、重开会话三个阶段的文件列表；如仍依赖 `file_states_v2`，先建立当前契约的失败回归，再独立补修状态生成。#464 的官方账号/DeepSeek 原环境仍未复测。
