# 2026-12-16 个人仓库 #131 压缩提示词

[原投稿](https://github.com/haohaomin/cursor-byok/pull/131)核对至 `ae01a2db85d88ee9204a12265f9a237ae1e7b049`。当前工作树基于 `111231ca0bd284098127282edf4bf1a0a1091555`，本地独立实现，未提交、合入或发布。见[使用说明](../../compaction-prompts.md)、[早期 #343](2026-12-03-pr343-compaction-runtime.md)、[#373 / #444 的累计重试](../issues/2026-12-16-issue444-retry-budget.md)。

## 选择和作用范围

```text
server/
├── prompt/compaction/                  # 11 份按工作用途撰写的模板
├── src/config/compaction.rs            # 无覆盖补齐、文件列表、受限读取
├── src/store/settings/compaction.rs    # 单独保存选定文件名
├── src/control/settings.rs             # 列出目录及最多 256 个普通文件名
├── src/cursor/compile/run.rs           # 手动摘要编译
└── src/run/engine/compaction.rs        # 自动摘要读取一次后分批复用
apps/desktop/
├── src/features/settings/              # 编辑草稿、目录刷新、仅保存变化字段
└── src-tauri/src/desktop.rs            # 仅打开受管目录，不接收路径
```

- 共享服务启动时把缺失的模板原子写入 `~/.cursor-byok-v3/prompts`。不覆盖已编辑文件。扫描在阻塞线程进行，遍历成本与目录大小有关。
- 保存 `auto_compaction_prompt_file` 到独立的 `run_compaction_prompt_file` 设置。未选择时使用内置内容，原来的 `compaction.md` 可显式选择。未移植旧设置迁移、投稿的品牌提示文本或额外的动态摘要长度文案。
- 模式编辑器覆盖优先。已有运行继续使用本轮文件名，后续运行采用新选择。文件缺失或空白时使用内置，读取失败则保留历史并报错。保留原有的实际模型上限、预留、超时与历史数据说明。

## 验证

1. 初始管理接口返回 422，无法识别选择字段。新增设置后又复现了保存 `NuL.md` 成功。校验复用了图片输出目录已有的跨平台组件规则。无效选择不会连带改写超时。符号链接文件和目录、非普通文件、大小边界及目录排序独立覆盖。
2. [独立服务回放](../issues/reproductions/pr131_prompt_files.py)使用临时 HOME、SQLite 和回环供应商。Chat 与 Responses 各 10 次请求。逐项核对未选择旧文件、中文文件名、重启、手动摘要、编辑后自动压缩、无效 UTF-8 不发模型请求、编辑器覆盖、移走、预设和清空。
3. 桌面 `npm run check` 含 33 项测试、类型检查与生产构建。[浏览器夹具](../../../apps/desktop/tests/browser/README.md#自动压缩设置)的 17 组操作包含模拟桌面无路径 POST，失败后可重试。
4. 在生产页面接入独立 Rust 服务，中文、英语、巴西葡萄牙语、俄语均能保存、刷新保留、清空选择。820×558 页面无横向溢出，未记录页面异常。

全工作区 64 个 Rust 测试目标 1,523 项通过，保留上一阶段 1,517 项，新增 6 项。严格 Clippy、格式及三个空文档目标均通过。

验证平台为 macOS。Windows 重解析点、真实 Tauri 文件管理器、原生 Cursor 和实际供应商的摘要质量仍待验收。独立测试不改变上游 Issue 状态。
