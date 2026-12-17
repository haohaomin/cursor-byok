# #296 / #464：补齐 Review 文件状态

2026-12-11；基线 `92786cb3`，分支 `codex/issue318-status`。本轮独立复现并修复成功编辑没有生成 Review 文件状态的缺口。#296、#464 从未完成改为部分完成；#464 已有具体排查路径，优先级由 D 改为 B。原报告环境、原生 UI 和回滚仍未验收。仅本地提交，未推送、触发 Actions 或发布，未操作安装版 BYOK 及用户数据。

## 证据与修复前失败

原报告、评论和版本信息见[上一轮记录](2026-12-11-issue296-edit-history.md)。旧 Go 压缩函数丢弃 diff 的评论不能直接解释当前 Rust 行为；当前卡片字段已经保留，本轮检查另一条路径。

只读提取已安装 Cursor 3.33.38 的 `getResources_AllAgentChangesFromConversationState`，保持方法正文不变，在 Node VM 中模拟依赖服务。五个对照确认：空 `fileStatesV2` 即使磁盘文件已变化也返回 0 项；登记后分别返回修改、新建、删除各 1 项；实际文件恢复原文后返回 0 项。方法读取完整原始/当前内容 blob，优先比较磁盘实际内容。

- workbench SHA-256：`a19a1f5bec005619293fd0d5eccc3539fb7e8dd0a0532b0dc24ff59cab85c962`。
- 原方法 SHA-256：`0d84723576d8f6635ee03d74419093bf26cdc51a718e0a583626cbc83e3c9aae`。
- [可重跑探针](reproductions/issue296_review.mjs)固定 bundle 哈希，版本变化时会停止，不静默套用旧契约。
- REA MCP 未提供；此前整份 bundle 的 REA CLI 分析达到堆限制。本轮采用窄范围静态定位与原方法 VM 执行，不能称为完整应用逆向或实机 UI 验收。

服务端 Write、StrReplace 的既有传输测试增加文件状态断言后，两项均失败：完成工具卡片存在，但 `file_states_v2` 没有路径。补充生命周期测试又发现：客户端省略检查点时，旧恢复逻辑只恢复 Todo 和项目会话 turns，普通会话的新建基线丢失。另一个失败回归确认，Delete 的空 `prev_content` 加非零 `file_size` 不能解释为原文件为空。

## 当前实现

```text
server/                                  服务端协议、状态与回归测试
├── src/cursor/tools/                    编辑执行与结果转换
│   ├── codec/request.rs               请求客户端写后内容，以包含格式化/编辑 Hook 的结果
│   ├── edit.rs                        保留原始换行及“文件不存在”和“空文件”的区别
│   └── tool_call_result/                完成结果的不同消费形式
│       ├── mod.rs                     将完整文件快照与限长工具结果分开保存
│       └── exec/mod.rs                仅成功写入/删除生成文件变更；优先采用客户端实际写后内容
├── src/cursor/checkpoint/               检查点生成和持久化恢复
│   ├── steps.rs                       文件变更随对应工具步骤缓冲；丢弃模型正文时维持对应关系
│   ├── files.rs                       写入内容 blob，保留首次基线并更新当前内容
│   ├── turns.rs                       步骤持有快照 blob 引用，随后发布检查点
│   └── derived.rs                     客户端省略检查点时恢复持久化的文件状态和展示 turns
└── tests/tool_presentation/             工具展示的传输集成测试
    ├── edits.rs                       验证编辑卡片、文件生命周期、恢复、摘要和清理
    └── edits/client.rs                用真实传输模拟客户端文件结果与 KV 确认
```

```text
客户端成功 Read / Write / Delete
  → 完整文件变更 + 限长展示卡片（各自保存）
  → 待持久化工具步骤
  → SQLite 内容 blob → 客户端 KV 确认
  → 步骤引用 blob → turn 引用步骤 → 发布 fileStatesV2 检查点
  → 新连接/SQLite 重开/摘要后仍使用首次基线和最近内容
```

同一文件持续编辑时，首次基线不变，只替换当前内容；新建文件的基线为不存在，区别于已有空文件。删除后当前内容不存在；后续重建保留同一会话最初基线。失败的 Write/Delete 不生成或更新文件条目，旧检查点不被后续修改覆盖。

原始 CRLF 文本完整持久化；StrReplace/Notebook 原有匹配与生成仍按规范化文本进行。快照不通过模型输出和卡片的限长字段保存，避免大文件被截断后成为 Review 基线。Delete 没有返回原文且大小非零时：若已有基线则保留并记录删除；若从未登记该文件，则不编造空文件基线。

## 验证

- 工作区库测试及七个相关集成套件共 **693 通过、0 失败、51 忽略**；这是定向范围，不是全部工作区测试。
- 分项：桌面库 3、服务端库 519（51 忽略）、semble 库 42；`tool_presentation` 40、`checkpoint_recovery` 4、`prefix_stability` 13、`compaction` 51、`write_guard` 5、`plan_editing` 11、`cursor_prompt_overrides` 5。
- 七项编辑专项均包含在上述 40 项中，不能重复计数；本轮净新增五项集成测试和一项缓冲单元测试。
- 同范围 Clippy `-D warnings`、`cargo fmt --all -- --check`、`git diff --check` 通过。
- 原生方法 VM 五项对照通过；机器可读证据（原始材料仅本地保留）包含失败基线、结果与本地日志哈希。

```sh
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --lib --test tool_presentation --test checkpoint_recovery --test prefix_stability --test compaction --test write_guard --test plan_editing --test cursor_prompt_overrides
cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' --lib --test tool_presentation --test checkpoint_recovery --test prefix_stability --test compaction --test write_guard --test plan_editing --test cursor_prompt_overrides -- -D warnings
node docs/history/issues/reproductions/issue296_review.mjs
```

新增/扩展的七项传输测试覆盖：Write 与 StrReplace 的实时卡片、SQLite 重开和新连接；省略客户端检查点的无编辑续轮及新建文件继续编辑；新建/修改/删除/重建；80 KB 原文、CRLF 和客户端写后内容不同于请求内容；失败操作；摘要与统计清理后 blob 可达；Delete 无原文时保留已知基线、不编造未知基线。另有一项步骤缓冲单元测试覆盖丢弃模型正文后的快照对应关系。

## 保留边界

- 真实服务端传输、Protobuf、SQLite、检查点和摘要流程参与测试；Provider、文件执行器和 KV 确认由测试模拟。没有真实 Cursor Review 点击、跨进程 UI 恢复或实际 Undo/Restore Checkpoint。
- 原方法 VM 的服务/磁盘值是模拟输入，未把它描述为完整客户端运行；#464 的 BYOK 1.0.0 / Cursor 3.21.9 / 官方 Pro + DeepSeek 原环境未重测，两个原报告不一定同根因。
- 当前原生 Write 支持写后文本返回，但读取失败/超时时该字段可以缺省；此时只能保存已成功提交的文本，无法证明后续外部编辑或异步 Hook 的最终内容。Review 自身会优先读取磁盘内容。
- 此实现覆盖受控编辑工具与 Delete；Shell/MCP 等任意外部文件变更、没有完整原文的首次删除、路径别名/并发写入及二进制文件不在本轮验收范围。
- #341 保持部分完成；文件列表状态不等于原生回滚回调、工具关联或回滚动作已经修复。
