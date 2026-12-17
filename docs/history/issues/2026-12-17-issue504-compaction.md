# 压缩后重传工具检查点与手动摘要重试

2026-12-17，隔离工作树 `codex/issue318-status`，基线 `111231ca`。关联 [#172](https://github.com/leookun/cursor-byok/issues/172)、[#504](https://github.com/leookun/cursor-byok/issues/504)、[#373](https://github.com/leookun/cursor-byok/issues/373)、[#444](https://github.com/leookun/cursor-byok/issues/444) 和 [#296](https://github.com/leookun/cursor-byok/issues/296)。下述机制已在本地独立复现，无法从上游报告确认实际触发帧。

## 重传会再次派发早先的写入

第一次 Write 成功后，自动压缩把模型历史替换为摘要和保留的用户输入。第二次 Write 已经完成。重启服务后客户端携带第一次写入尚在等待的检查点续跑。原实现只沿模型历史查找已完成工具，压缩切断了这条链。两种协议都再次派发第一次编辑的预读和写入，测试客户端拦截了重复写入。即使回执返回磁盘最新内容，界面也丢了摘要，原文变成第二次编辑后的版本。

```text
server/
├── migrations/0026_record_compaction_source.sql    # 在检查点记录压缩前版本，已有记录保留未知值
└── src/
    ├── store/
    │   ├── checkpoints.rs                        # 同一事务写入新历史、来源和当前版本
    │   ├── tool_rounds.rs                        # 沿当前分支跨过压缩查找已提交的调用
    │   └── cursor_checkpoints.rs                 # 沿本分支筛选已发布的等长界面状态
    └── cursor/
        ├── compile/run.rs                        # 选择普通回传历史的起点
        └── checkpoint/
            ├── recovery.rs                       # 比较完整界面状态，核对批次和用户回合
            └── presentation.rs                   # 补发文件、原文、摘要和存档引用的内容

第一次 Write 已提交 → 自动压缩 → 第二次 Write 已提交 → 重启 → 重传第一次待执行检查点
  ├── 同一用户回合 → 保留当前摘要和第二次编辑，模型不再收到第一次写入原文
  └── 已有新用户回合 → 恢复旧批次的已提交版本，排除后来的问题和回复
```

模型仍从摘要读取历史。工具去重单独沿压缩来源追溯，且必须匹配原批次、调用和输入。涉及不同用户回合时，旧版 Review 代表所选分支，磁盘保持最后一次实际写入的内容。这里没有执行文件回滚。

## 手动压缩失败后重试

早期修改只识别本地最新状态。如果手动压缩在提交用户 Hook 或会话 Hook 后失败，重试传回的仍是压缩前的状态。重新解码会改变之前的助手消息 ID，并改变 Hook 身份。上次全量回归两项失败，本次修改前重新运行两项均失败。

现在从当前分支查找客户端交回的完整状态，长度仅供初筛，最终比较解码后的结构，允许 protobuf 映射顺序不同。不能把继承同一界面的后续检查点当作原检查点。两项原始断言保持不变，重试请求完全相等。

## 验证

- [回环脚本](reproductions/issue504_compaction.py)覆盖 Chat 和 Responses 各五组，每组重启两次。直接重传、先回传完整状态再重传、跨两次运行压缩两次、新回合带或不带状态均通过。核对原文、现文、界面引用、存档子项、模型输入和 SQLite 结果，每组只执行两次预期写入。
- 两项工具恢复和两项手动压缩重试均通过。存储验证覆盖版本 25 升级、两次压缩、同长度兄弟分支、继承状态、外键和事务失败回滚。
- Rust 全工作区 64 个目标共 1,584 项通过，逐名保留上次完整通过的 1,579 项，新增五项。严格 Clippy、格式和三个无用例文档目标通过。

相关 PR 仍保留现有采用范围。[#375](https://github.com/leookun/cursor-byok/pull/375) 的 `50620d9a` 处理续跑上下文，[#378](https://github.com/leookun/cursor-byok/pull/378) 的 `1b29c79f` 涉及压缩持久化，[#424](https://github.com/leookun/cursor-byok/pull/424) 的 `9def2906` 处理被打断的 Task。原 PR 没有提供这里的跨压缩提交来源。

只在临时 HOME、SQLite、文件和模拟客户端上验证。版本 26 之前已经压缩的旧记录没有可靠来源，未推测或回填。真实供应商和原生客户端未验，未提交、推送或发布。
