# 编辑 Cursor 模式提示词

从 v1.2.50 起提供，已合入并发布；验证进度见 [Issue #251 记录](history/issues/2026-12-04-issue251-prompt-editor.md)。

打开 **系统设置 → Cursor 模式提示词 → 编辑提示词**。选择公共前缀或模式文档，编辑内容并按需开启“启用提示词自定义注入”，然后保存。开关和文档会一起保存；默认关闭，关闭后保留已保存的内容。

- **公共前缀**：添加在 Agent、Ask、Plan、Debug、Multitask、Subagent 的模式指令之前。不会加入压缩、自动审批、标题或 Commit 指令。
- **模式文档**：可以完整替换七种模式的 `prompt.md` 内容，包含 Compaction。清空并保存意味着使用空文档；点击“恢复当前文档默认值”才会删除该覆盖并恢复默认来源。
- **模型名称**：`{{FAKE_MODEL_NAME}}` 在编译时替换为模型显示名称；未设置显示名称时使用模型 ID。
- **字节限制**：每份文档最多 65536 个 UTF-8 字节，包括公共前缀。保留原始空白和换行，中文和表情通常占多个字节。
- **压缩来源**：显式启用的 Compaction 覆盖优先级最高；未覆盖或关闭自定义注入时，按[压缩提示词文件设置](compaction-prompts.md)读取统一提示词文件夹中选中的文件或内置默认（默认 Cursor 原版）。编辑器展示的是 Cursor 模式资产的内置模板，恢复默认不会删除提示词文件夹中的文件。

设置保存在 BYOK 自己的数据库中，不修改仓库资产或 Cursor 安装目录。当前版本已没有旧架构的 `common_prefix.md` 内置文件；公共前缀是独立的可选配置。此面板编辑系统指令，不编辑 `runtime.md`、工具定义或审批权限；用户上下文、项目规则和自定义子代理角色仍按现有流程投影。

每次新建 Run 时读取一份配置。运行中的工具往返、重试和自动压缩保持这份配置；新建的继续请求会读取新配置。主动修改设置可能使下一 Run 的系统前缀缓存失效，但不会重写已有历史消息。逐模型[附加系统提示词](model-system-prompts.md)继续在模式指令之前或之后组合。

管理 API：`GET/PUT /__byok-api__/api/settings/cursor-prompts`。GET 返回 `settings`、七种模式的 `defaults` 和 `max_document_bytes`；PUT 接收完整的 `enabled`、`common_prefix` 与 `modes` 配置。模式键只允许 `agent`、`ask`、`plan`、`debug`、`multitask`、`subagent`、`compaction`；缺失的键使用默认来源，空字符串表示显式空覆盖。存储失败不会替换原配置。

自动化验证使用隔离数据库、Cursor 协议夹具、FakeProvider 和真实 React 页面配合合成管理响应，不代表真实模型、原生 Cursor/Tauri 或安装包验收。
