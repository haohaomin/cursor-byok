# Issue #251：Cursor 模式提示词编辑

日期：2026-12-04。来源：[上游 Issue #251](https://github.com/leookun/cursor-byok/issues/251)，读取时 OPEN。基线 `e1aa19875a5e5a132208896c7d285deeeb8aefc2`；实现分支 `codex/cursor-prompt-editor`。

当前状态：[PR #113](https://github.com/haohaomin/cursor-byok/pull/113) 已合入并随 [v1.2.50](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.50) 发布；最终分支/PR/主线 CI 与四平台发布通过，20 项资产、7 份签名、三个更新清单实际下载核验通过。真实 Cursor、供应商与原生 Tauri 未验收。

## 范围与基线

角色正文漏传此前由 PR #64 修复；逐模型附加指令由 PR #110 提供。本轮处理剩余的模式系统提示词编辑与完整覆盖。当前资产中没有旧版 `common_prefix.md`，不恢复过时文件布局；提供可选公共前缀及现有七种模式 `prompt.md` 的编辑器。

隔离 SQLite 中写入关闭/开启的模板设置，再经真实 Transport、检查点 KV 确认及 FakeProvider 检查：关闭对照通过，开启覆盖失败，系统根仍为内置文本。基线 1 passed / 1 failed，失败来自内容断言；测试代码与日志保存在 `.task/issue251-prompt-editor/`。这是当前缺失能力的接线基线，不是已经存在的编辑 API 保存故障，也不代表真实模型或 Cursor UI 复现。

## 实现

```text
apps/desktop/src/features/settings/
├── CursorPromptsCard.tsx         # 模式文档、开关、恢复及字节提示
└── useCursorPrompts.ts           # 管理快照、草稿、保存与失败重试
  → shared/api.ts                # 同源 HTTP 请求与类型
  → server/src/control/prompts.rs # 返回内置默认值，接受完整配置
  → store/settings/cursor_prompts.rs # 单行 JSON 原子持久化

新 Cursor Run
  → cursor/compile/run.rs         # 读取一次已保存设置
  → cursor/prompting/overrides.rs  # 开关、文档选择、公共前缀及模型名称
  → cursor/prompting/compiler.rs   # 编译系统指令，保留工具和 runtime 模板
  → PreparedRun / CursorRunContext # 本次普通指令及压缩覆盖快照
  → run/engine.rs                 # 模型 → 工具 → 重试循环保持快照
     └── engine/compaction.rs      # 自动摘要使用同一份压缩覆盖
  → cursor/checkpoint/            # 保存正常模式系统根与已有历史
  → KV 确认 → 继续或结束
```

新增配置与模块，不移动既有模块；不添加数据库迁移、旧字段别名或外部路径编辑。管理设置使用既有 `service_settings` 表，错误写入不替换旧值。

- 默认关闭；关闭保留所有内容。缺失的模式键使用默认来源；显式空字符串表示空覆盖，恢复默认删除该键。每份文档最多 65536 UTF-8 字节，保留原始空白与换行。
- 公共前缀作用于 Agent、Ask、Plan、Debug、Multitask、Subagent；Compaction 有独立完整覆盖，自动审批、标题和 Commit 不接入本面板。
- 启用的压缩覆盖优先于既有压缩提示词文件，未覆盖时仍走原文件来源和错误处理。自动压缩保留原有摘要输入保护说明；普通系统根不会被摘要指令替换。
- 同一 Run 的工具往返及自动压缩保持设置快照；后续新 Run 读取新设置。明确配置变更可能使系统前缀缓存失效，但不改写已有消息历史。
- 当前工具定义、权限、每轮运行模板、项目规则、自定义角色及逐模型附加指令组合路径不变。API 不接收任意文件路径。

## 验证

- 初始基线：1 通过、1 内容断言失败；接通后 2 项通过。
- 67 项定向回归通过：5 项模板/运行快照、45 项压缩（含新增手动摘要）、13 项前缀稳定性、4 项检查点恢复。
- 新增编译器测试覆盖七种模式、默认/空/停用/恢复、工具与 runtime 不变、模型占位符不递归展开，以及压缩文件的优先级和读取错误。
- 管理路由与真实 SQLite 测试覆盖默认值、精确空白、关闭保留、未知模式/字段、UTF-8 超限、重开及保存失败保留原配置。
- 浏览器 11 组流程通过，使用真实 React 页面与合成管理响应；中英文 820×558 截图已检查。修正开关缺少可见文字，并防止初次加载与打开编辑器的请求竞态。
- 自动压缩测试按现有 Read 输出上限设置容量，确实进入摘要路径后断言旧快照；未把最初未触发压缩或容量仍不足的测试夹具当成产品故障。

- 最终工作区：57 套件、936 passed、0 failed、50 ignored；Clippy `--workspace --all-targets -- -D warnings`、格式与 diff 检查通过。
- 前端 25 项状态测试、两组 TypeScript 检查及生产构建通过；macOS Tauri `--debug --no-bundle` 构建成功，未执行产物。
- 首次桌面构建的环境变量未传入包级 strip 设置，触发本机已知 SQLx 宏 LINKEDIT 加载错误；改为显式 `-- --locked --config 'profile.dev.package.sqlx-macros.strip="none"'` 后通过，未为此修改产品代码。

尚未完成真实 Cursor/Tauri、真实供应商、安装包交互验收。未修改正式 Cursor 安装；不测试 #155 的 20 分钟任务。

## 交付

- 提交 `f8f4a5c03c0caa3b5800a8d26e762448d8abc64f`，合并 `69aa9082068e57f2cc0585b9a888149d3e0f8793`，文件树与测试和审查的提交一致。
- [分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47232393159)、[PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47232491792) 和 [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47234688930) 全部通过。
- Codex 自动审查完成且无发现；Sourcery 因每周额度用完跳过，不计为通过。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47236569918) 成功；发布提交 `be2cbb8679d34a3052f3e978f31904c55b2bafee` 相较已测试主线只更新五个版本文件，均为 `1.2.50`。
- 20 项资产哈希、7 份签名和三个更新清单核验通过，中文发布说明已回读；未安装或运行发布包。

[使用说明](../../cursor-prompts.md) · [结构化证据](2026-12-04-issue251-prompt-editor-evidence.json)。
