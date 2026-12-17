# #296、#464 编辑摘要中的换行差异

2026-12-14，基线 `111231ca`，分支 `codex/issue318-status`。在本地复现并修复换行转换挤掉实际编辑的问题。原作者的历史界面和 Review 仍待验。[#296](https://github.com/leookun/cursor-byok/issues/296)、[#464](https://github.com/leookun/cursor-byok/issues/464)、[#341](https://github.com/leookun/cursor-byok/issues/341) 均开放，均未关联关闭 PR，主表保留部分完成。

## 失败与修复

| 用例 | 修复前 | 修复后 |
| --- | --- | --- |
| Write 读取 CRLF，写回 LF，仅末行 old value 改为 new value | 增删各 1,601 行，32,768 字节的卡片已经截断，末行差异丢失 | 增删各 1 行，能看到末行差异 |
| Write 收到客户端格式化结果，只有 LF 转为混合 CRLF 与 CR | 增删各 3 行 | 增删均为 0，差异为空，原始快照仍有区别 |
| 只增删文件末尾的换行 | 作为对照 | 两个方向均有差异，保留无尾换行标记 |

先在修改前运行两项集成测试，确认快照及历史重放校验通过，随后两项均在卡片断言失败。原实现直接比较两份原文。当前仅对计算摘要的输入统一换行，不删除行尾空格、不修剪末尾换行。不含 CR 的输入借用原文。

```text
客户端读取原文 → 编辑请求 → 客户端确认写入，可附实际写后内容
  → server/src/cursor/tools/tool_call_result/exec/mod.rs   选择实际写后内容
     ├─ tools/edit.rs             比较换行统一后的文本，生成增删行数和差异
     │  → tool_call_result/gate.rs 限制卡片长度，Write 32 KiB、StrReplace 4 KiB
     │  → 实时卡片及历史重放
     └─ checkpoint/files.rs       独立保存原始内容及写后内容，保留首次基线
        → SQLite 和客户端 blob → file_states_v2 → Review
```

真实大范围改动仍受卡片限长约束。写入、检查点、Delete、回滚和限长逻辑本轮未变。[以前的 Review 文件状态修复](2026-12-11-issue296-review-file-states.md)和[删除基线边界](2026-12-11-issue296-unknown-baseline.md)继续适用。

## 大文件替换

首次定向测试中，已有的 8,001 行整文件替换在等待下一帧时超过 10 秒。单独复跑三次都通过，完整用例耗时 11.46–12.68 秒。没有证据把全部等待时间归因于单一环节。隔离计时确认现有 similar 2.7.0 的 Myers 搜索在没有公共行时仍会进行大量比较。

- 对所有输入统一限时 500 ms 的实验，在交错保留相同行的样本里将 8,003 个操作合并成 3 个，摘要不再一致，未采用。
- 仅排除公共首尾再跳过搜索，在重复行样本中改变了差异位置。最终只在**整个新旧文件没有任何相同行**时，使用库自身的零时限直接产生整段替换。存在任意相同行时仍按原算法搜索。首行或尾行相同则直接跳过集合检测。
- 10 种内容两两组合的 100 组对照均与原始 LF 差异逐字节一致。8,001 行整文件替换用例另验证增删各 8,001 行。对相同 LF 输入单独计时，差异计算和渲染从 4.136 秒降至三次 7.96–8.10 毫秒，截断前 152,039 字节完全一致。完整传输用例三次为 4.26–4.48 秒。这些是本机调试构建的样本，不代表界面延迟或其他文件的性能。

## 本机 HTTP 和客户端对照

[HTTP 脚本](reproductions/issue296_endings.py)通过真实本机服务、Connect 传输、临时文件和独立 SQLite，模拟 Chat 模型与文件执行器。两次请求分别核对编辑卡片、最终检查点中路径与内容 SHA-256、数据库中的原始字节和完成状态。将两份快照及临时文件内容传给 [Review 脚本](reproductions/issue296_endings.mjs)。

| 用例 | 卡片 | Review 原方法 |
| --- | --- | --- |
| StrReplace 修改最后一行，CRLF → LF | 增删各 1，122 字节，包含实际修改 | modified，模拟恢复原件后隐藏 |
| Write 只改变换行形式 | 增删均为 0，0 字节 | 隐藏 |

Cursor Desktop 3.34.8 的原方法和换行函数在 Node VM 执行，依赖由探针模拟。另 8 组独立输入验证正文变化、混合换行、尾换行增删、尾空格、空文件新建与删除、恢复原文。REA CLI 解析两段摘录，0 失败，证据 `ev_e93e9ce055d86e57c47b9727bccc061a98913ab93045ca169938b8b6f1e0ca68`。脚本校验工作台、方法和函数的 SHA-256。保留旧版 3.33.38 探针。

```sh
cargo test --locked -p cursor-server --lib cursor::tools::edit::tests::
cargo test --locked -p cursor-server --test tool_presentation --test plan_editing --test write_guard
cargo build --locked -p cursor-server --bin cursor-server
node docs/history/issues/reproductions/issue296_endings.mjs
python3 -B docs/history/issues/reproductions/issue296_endings.py
```

HTTP 脚本要求可用的 protoc 和标准 include，可通过 `PROTOC` 与 `PROTOC_INCLUDE` 指定。定向测试分别为 4、52、12、12 项，全部通过。全工作区 64 个目标通过 1,381 项，0 失败，0 忽略，包含上轮全部 1,377 项及新增 4 项。严格 Clippy 和格式检查通过。未启动安装版应用，也没有点击 Undo 或 Restore Checkpoint。#341 仍按[既有实机记录](2026-12-11-issue341-recheck.md)保留，#464 原 BYOK 1.0.0、Cursor 3.21.9、DeepSeek 环境未复测。没有证据显示这些原帖均由换行导致。
