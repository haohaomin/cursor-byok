# 压缩后迟到的后台通知

2026-12-17，隔离开发树基线 `111231ca`。关联 [#244](https://github.com/leookun/cursor-byok/issues/244)、[#504](https://github.com/leookun/cursor-byok/issues/504)、[#373](https://github.com/leookun/cursor-byok/issues/373) 及 [#444](https://github.com/leookun/cursor-byok/issues/444)。在服务端复现了两种历史回退。保留上游 [#245](https://github.com/leookun/cursor-byok/pull/245)、[#378](https://github.com/leookun/cursor-byok/pull/378) 与 [#424](https://github.com/leookun/cursor-byok/pull/424) 的原采用范围。

## 两种回退

同一对话先有两个回合，完成一次压缩，再追加一个问题和回答。服务重启后，后台结果携带压缩前的历史。原实现会让模型重新看到两轮旧对话，丢失摘要和最新问答。

- 未随压缩请求上传检查点时，之前有五条非系统消息引用，存档中却有零条。手动摘要和新回合首次模型请求超出上下文后触发的自动压缩都能复现。携带完整检查点时能保留五条。
- 即使存档完整，只把同一批 JSON 消息缩进改掉，引用的内容哈希就会改变。仅比较哈希时，已压缩的同一条历史被当作另一分支。

```text
server/src/cursor/
├── checkpoint/
│   ├── builder.rs              # 单独保存可用于存档的本地消息引用
│   ├── presentation.rs         # 读取选定分支的历史，保留正常请求自身的提示词前缀
│   └── summary.rs              # 优先采用本轮已生成的引用，向新连接补发存档依赖
└── conversation/background.rs  # 认领待投递消息时，比较当前历史和各次压缩存档
```

当前历史已包含输入时直接延续。压缩切断前缀时，按顺序比较存档引用。只有引用不同才读消息对象，完整比较角色、ID、正文和元数据。不同分支仍使用客户端选择的版本。未放宽目标自动续跑的授权或状态条件。历史版本已经写出的空存档没有补填。

## 验证

两项新测试都先失败再通过，原来的有快照、重启前和重启后对照保持通过。[本地 Connect 回放](reproductions/issue244_archive.py)运行 Chat 与 Responses、手动与自动压缩、六种输入，共 24 组，48 次重启。每次检查模型请求、存档消息引用、传输内容的 SHA-256 及重复通知是否产生新调用。

| 回调携带的状态 | 实际结果 |
| --- | --- |
| 压缩未带快照，回调带完整旧历史或较短前缀 | 保留摘要和最新问答，通知出现一次 |
| 压缩和回调均带旧历史 | 同一分支继续，客户端已有的消息可以复用 |
| 所有旧消息重新格式化 | 同一分支继续，原哈希对应内容仍可用 |
| 不同消息 ID，正文相同或不同 | 仅保留输入分支，无其他分支的摘要和问答 |

[压缩后写入重传](reproductions/issue504_compaction.py)、[父任务重传](reproductions/issue244_fork_compaction.py)及[同文分支](reproductions/issue244_branch.py)另外复跑 24 组通过。64 个 Rust 目标共 1,591 项通过，严格 Clippy、格式和文档目标通过。未使用用户历史、真实供应商或真实客户端界面。未测试 [#155](https://github.com/leookun/cursor-byok/issues/155) 的长命令，也未处理客户端尚未向服务端投递的通知。
