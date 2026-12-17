# #123：Debug 配置清空、运行中注入及切换模式续验

2026-12-11；基线 `f2959c70`，worktree `codex/issue318-status`。

本轮新增两个协议回归，当前版本均通过，未发现需要修改生产代码的缺口。#123 仍为部分完成；不把协议验证视作原 Windows 日志服务故障已修复。

## 原始证据与范围

通过 GitHub API 重新读取 [上游 #123](https://github.com/leookun/cursor-byok/issues/123)：仍 OPEN、无评论，更新时间为 2026-06-04；正文仍只有原截图。原生日志服务和既有恢复/压缩修复的证据见 [12-04 记录](2026-12-04-issue123-debug.md)，本轮没有重跑 Windows Extension Test Host，也没有启动安装版应用或访问其数据。

```text
server/
├── src/cursor/compile/                    # 编译模式、日志配置与上下文快照，本轮未修改
├── src/cursor/conversation/output/        # 接收运行中输入并排队投递，本轮未修改
└── tests/
    ├── debug_context.rs                  # SQLite 重开后显式切换模式的回归
    └── user_hook_context/live/debug.rs    # 两种运行中入口的省略、清空、恢复回归
```

## 新增验证

| 路径 | 输入与预期 | 实际结果 |
| --- | --- | --- |
| 数据库恢复与模式切换 | 初始 Debug 配置 A；每步重新打开临时 SQLite、完全省略客户端检查点；依次 Agent 空配置 → Debug 空配置 → Debug 配置 B | 历史完整结构前缀不变，检查点模式与本次输入一致；Agent 的新上下文不带 Debug 配置，返回 Debug 时明确清除旧坐标，B 的地址/路径/会话 ID 到达模型；新追加内容不含 A |
| 运行中快照 | Debug 配置 A → 省略整个快照 → 显式空快照 → 恢复 A | 上下文数量依次 1/1/2/3，省略保留 A，空快照明确清除，恢复 A 追加新上下文；上下文在对应用户消息之前，历史和模式提示不被改写 |
| 入口与传输重试 | 上述运行中场景覆盖 UserMessageAction / InjectContextAction，以及 inline / dynamic context 四种组合；每条输入以新传输序号重发 | 每种组合只有四次模型调用；没有重复上下文或重复执行 |

模式切换发生在新的 Run；运行中测试始终保持 Debug 模式。未验证同一 Run 内切换模式。模式变化可以改变系统提示词与工具集合，因此跨模式只要求历史结构保持前缀；同一模式额外检查整个 PromptSpec 相等。

## 验证结果

- `cargo test --locked -p cursor-server --test debug_context --test user_hook_context`：41 通过、0 失败、0 忽略。
- `cargo test --locked -p cursor-server --lib --test prefix_stability --test checkpoint_recovery --test compaction`：库 538 通过 / 51 忽略，检查点恢复 4、压缩 51、前缀稳定性 13 项通过；与上述专项合计 **647 通过、0 失败、51 项既有忽略**。
- `cargo clippy --locked -p cursor-server --test debug_context --test user_hook_context -- -D warnings`、`cargo fmt --all -- --check` 和 `git diff --check` 通过。本轮未改生产代码，未重复完整工作区测试。
- 本机编译显式使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`。
- 本轮日志：`/tmp/issue123-live-check.log`、`/tmp/issue123-related-check.log`、`/tmp/issue123-clippy.log`；关键输入、断言及结果已记入本记录和测试，不依赖临时日志长期保留。

这些测试通过真实 Transport、临时 SQLite 和 canonical → ModelRequest 投影，使用 FakeProvider。未让真实模型生成插桩、未执行日志 POST，也未验证真实 Cursor Debug 对话、远程工作区或原 Windows 环境。

## 清单与交付

逐行复核主表恰有 100 行、100 个唯一 Issue：13 已完成、49 部分完成、38 未完成；另有 6 项补充。#123 的状态保持 `◐`。本轮只增加测试与证据，不推送、不触发 GitHub Actions、不发布。
