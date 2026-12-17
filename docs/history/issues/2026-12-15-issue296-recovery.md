# #296、#464 重连后的 Review 文件内容

2026-12-15 在 `codex/issue318-status` 的 `111231ca` 工作树中复现。客户端省略检查点且没有旧文件缓存时，服务端恢复了文件引用，却没有把引用的原文和现文交给当前连接。首次检查点发出时，Chat 实测缺少两份内容。此处使用空缓存模拟重连，未证明原报告中的客户端也丢失了缓存。

## 触发和修复

```text
客户端连续编辑 → 服务端保存首次原文、最近现文和工具卡片 → 连接结束
重启后选择会话分支
├── 显式回到早期检查点 → 使用该检查点，不从放弃的分支补回编辑
└── 从本地恢复 → 对比客户端传入的文件引用和本地选定检查点
    ├── 已有引用或同一内容 → 不重复发送
    ├── 仅客户端持有 → 保留原引用，服务端无法重建
    └── 新增且本地可读 → KV SET → 等待确认 → 发布含文件引用的检查点
                          └── 取消 → 结束本次恢复，重试仍用原记录
```

```text
server/
├── src/cursor/
│   ├── checkpoint/derived.rs     # 从选定检查点恢复展示信息
│   ├── checkpoint/files.rs       # 对比原文和现文引用，逐个确认新增内容
│   └── services/blob_sync.rs     # 读取已有内容并等待当前连接确认
└── tests/tool_presentation/
    ├── edits.rs                  # 等待确认时取消、重试与编辑历史
    └── edits/client.rs           # 对每个检查点验证客户端已持有文件内容
```

[上游 #296](https://github.com/leookun/cursor-byok/issues/296) 的评论指向旧 Go 编辑卡片。[其他 fork 的 PR #21](https://github.com/hainuoli/cursor-byok/pull/21) 已合并，head `ce803c83b2de`，7 个文件，5 个检查通过，无审查意见。其改动从成功编辑卡片提取文件内容并写入普通和摘要检查点。本地已独立保存[不限长的完整快照](2026-12-11-issue296-review-file-states.md)，不重复引入该实现。大文件的卡片可能没有原文。关联 PR 未处理本次重连交付问题。

## 实测

- 编辑传输测试对每次 KV SET 验证 SHA-256，再逐个检查文件引用。改动前 14 项中 6 项失败，改动后 14 项通过。另增一项已保存编辑的恢复取消测试，等待原文确认时取消不会发布检查点或调用模型，重试不重复写入。
- [隔离回环脚本](reproductions/issue296_recovery.py)使用临时文件、数据库和模拟模型。Chat 和 Responses 各 5 次运行、7 次模型请求。两次连续编辑后重启，首个检查点前各收到 2 份内容。显式退回首次编辑时各重发 0 份。再次重启后各收到原文和首次编辑结果，没有第二次编辑内容。
- 4 组新连接内容输入 [Cursor 3.34.8 Review 方法](reproductions/issue296_endings.mjs)，每组显示 1 个修改，模拟磁盘恢复原文后显示 0 个。脚本通过写入临时文件模拟客户端回退。未操作用户的 Cursor、真实账号、原生 Undo 或 Restore Checkpoint 按钮。

```sh
cargo test --offline --locked -p cursor-server --test tool_presentation edits::
python3 -B docs/history/issues/reproductions/issue296_recovery.py
```

在可用的 protoc、Node 和本机 Cursor 3.34.8 下运行，脚本读取当前工作树构建的 debug 服务。仅修复新增文件快照的交付，未补传完整历史的所有依赖。仅客户端保存的原文如已丢失仍无法恢复。[#464](https://github.com/leookun/cursor-byok/issues/464) 的原 Pro 与 DeepSeek 组合及 [#341](https://github.com/leookun/cursor-byok/issues/341) 的真实按钮行为均待验，三项仍为部分完成。

本阶段 Rust 工作区 64 个目标共 1,442 项通过，0 失败、0 忽略，保留上一轮 1,441 项。严格 Clippy 通过。
