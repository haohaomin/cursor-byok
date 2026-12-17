# Issue #122 生图保存目录与客户端路径

[#122](https://github.com/leookun/cursor-byok/issues/122) 的正文要求同时生成多张图片，[评论](https://github.com/leookun/cursor-byok/issues/122#issuecomment-4618453988)补充了批量下载、指定文件夹和同一对话左右滑动。并发执行器已随 [#480](2026-12-04-issue480-official-images.md) 在 v1.2.54 发布。指定工作区相对目录仅在本地实现，未发布。见[使用说明](../../official-images.md)。

## 目录和请求生命周期

```text
apps/desktop/src/features/settings/
├── ImageGenerationSettingsCard.tsx   # 开关、相对目录输入和错误提示
└── useImageGenerationSettings.ts      # 加载、校验、保存设置
server/src/
├── store/settings/image_generation.rs # service_settings 中的原子设置
├── api/cursor/handlers.rs             # Agent 请求开始时读取设置
└── cursor/
    ├── services/image_generation.rs   # 官方请求身份和生图配置快照
    └── tools/image_generation/
        ├── mod.rs                     # 选择工作区和执行获批的调用
        └── files.rs                   # 文件路径、图片格式校验和预览
protocols/cursor/agent_v1.proto         # WriteArgs 的工作区范围选项
```

```text
设置页面 → PUT /settings/image-generation → service_settings
  → 新 Agent 请求创建 OfficialImages 快照
  → 每张图独立审批 → 校验目标路径 → 客户端 Read 参考图
  → Cursor 官方生图 RPC → 客户端 WriteArgs.file_bytes
       ├── 保存失败 → 本次调用返回工具错误
       └── WriteSuccess → 路径与单张预览 → 检查点和模型续答
```

保存设置时会将反斜杠转换成正斜杠。无效目录使整个请求失败，开关与目录均保持原值。审批期间修改设置只影响新请求。模型只能提供文件名，不能指定输出目录。文件名保留独立 UUID，避免并发写入同名文件。

## 复现与修复

1. 新的保存设置在旧实现中被拒绝。增加 `output_directory` 和存储校验，默认 `assets`。没有新增数据库表或迁移。
2. 同时传入工作区、会话项目目录和产物目录时，旧逻辑优先使用会话目录，路径断言失败。Cursor 3.34.8 的 `buildEnv` 分别从已固定的工作区路径和存放会话记录的项目目录取值。现在先选第一个非空工作区，其次是项目和产物目录。仅图片写入请求启用 `WriteArgs.confine_to_workspace`，字段号 8。支持该字段的客户端校验解析后的实际路径。普通文本编辑的行为不变。
3. 安装版的本地执行器可以解析 `file://`，但会把 `vscode-remote://` 当相对路径拼接。修复前的测试复现了直接发送远端 URI。现在发送解码后的远端绝对路径，保留盘符和客户端分隔符。含编码的斜杠、反斜杠、控制字符和无效 UTF-8 的远端路径会被拒绝。

[路径复现脚本](reproductions/issue122_client_paths.mjs)校验 Cursor 3.34.8 安装包的 SHA-256，隔离执行路径模块，分别使用 Node.js 的 POSIX 和 Windows 路径实现。两种环境都复现了旧路径多出 `vscode-remote:` 目录的问题。修复后绝对路径和本地文件 URI 解析到预期文件，工作区边界断言通过。脚本不启动 Cursor，未连接真实远端或写入图片。

```sh
node docs/history/issues/reproductions/issue122_client_paths.mjs
```

## 验证与边界

- 目录和远端路径修复后，完整工作区 64 个目标共 1283 项通过，0 失败、0 忽略。工作区 Clippy、格式检查及 Tauri debug 构建通过。后续 #203 提示词调整的验证单独记录。
- 生图专项 17 项通过，覆盖目录持久化、无效输入、POSIX、Windows、文件 URI、远端路径、并发、取消、审批快照和检查点。
- 前端检查 33 项通过，类型检查与 Vite 构建通过。隔离的服务及浏览器在 820×558 窗口验证输入、保存、刷新回显、内部滚动和错误状态。提交 `../outside` 返回 HTTP 400，原开关和目录不变。
- `GenerateImageSuccess` 只携带一个文件路径和一份图片数据。安装版 `workbench.anysphere-ui.js` 的 `GenerateImageToolCallView` 逐项显示预览，`workbench.glass.main.js` 的 `MultiImageViewer` 接收附件或产物列表。已查路径中没有从生图卡片聚合到该查看器的入口。
- 原图通过客户端写入，模型历史和检查点保留的是最多 1024 像素的预览。后续在 BYOK 调用详情补充了[批量下载和同一对话内左右切换](2026-12-14-issue122-gallery.md)。真实官方账号、实际文件审批和多图客户端交互未验收。
