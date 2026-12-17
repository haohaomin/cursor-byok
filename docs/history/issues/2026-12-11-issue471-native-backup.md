# Issue #471：macOS 原生配置备份验收

2026-12-11，代码基线 `9d487796`。独立打包的 macOS 应用完成原生菜单导出、另一个空数据目录中的文件选择器导入及重复导入。未发现需修正的生产代码；#471 保持部分完成，剩余边界缩小为另一台机器及 Windows/Linux 原生文件选择器。

## 原始需求与当前契约

本轮只读核对 [上游 #471](https://github.com/leookun/cursor-byok/issues/471)：OPEN、0 条评论，需求是把添加的模型信息备份为 JSON 或 YAML，方便其他电脑导入。JSON 满足格式要求。

[2026-11-13 记录](2026-11-13-issue471-model-backup.md) 描述最初的 v1 模型备份。当前代码导出 `cursor-byok-models` v2，包含模型、渠道（含空渠道）、渠道成员和发布范围；旧记录的 v1 契约及“原生 UI 尚未验收”不代表此次构建的状态。

## 隔离与构建

- 独立 worktree：`$HOME/.codex/worktrees/issue318-status/cursor-byok`。
- 本机 macOS 27.0.1（26A434），Apple Silicon；测试应用 `Cursor BYOK Backup Test.app`，标识 `dev.cursorbyok.issue471test`。
- 使用当前源码构建无签名 `.app`；SQLx 宏采用本项目既有关闭 strip 的构建参数。前端编译及 Rust release 构建成功，仅有已有的大 chunk/动态导入警告。
- 二进制 SHA-256：`dc5e75c130fdf671c7c88b38598e603ebde54408add09dc7d0bbd5035aed3702`。
- 两次启动均由子进程显式传入不同的临时 `HOME`、`TMPDIR`；核对进程环境及实际打开的 SQLite/日志文件都在对应临时目录。`/var` 与 `/private/var` 经路径规范化后核对。
- 源实例 PID 7624、端口 59764；目标实例 PID 8470、端口 63083。两者结束时均返回 0。
- 正式安装版 PID 97577 保持运行；未操作安装版及其数据库，未初始化 CA、接管 Cursor 或请求外部模型。测试凭据仅为 `synthetic-issue471-key`，地址使用 `.invalid`。

构建命令（在 `apps/desktop`）：

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk npm run tauri -- build --ci --bundles app --no-sign --config '{"identifier":"dev.cursorbyok.issue471test","productName":"Cursor BYOK Backup Test"}' -- --config 'profile.release.package.sqlx-macros.strip="none"'
```

## 实际执行与结果

源数据通过隔离端口 HTTP API 准备：一个含模型的渠道、一个空渠道和一个独立模型；含中文/Ω 名称、中文系统提示词、`before` 位置、`strip_images`、不同 OpenAI endpoint 和 `reasoning_effort=none`；渠道顺序为空渠道在前，发布范围选中有成员的渠道。

导出与两次导入均由原生应用 UI 操作，没有用 API 代替文件选择器提交；API 只用于准备源数据、确认目标初始为空及读取结果对照。

| 检查 | 实际结果 |
| --- | --- |
| 源实例“更多 → 导出配置” | 显示“渠道与模型配置已导出”；临时 HOME 的 Downloads 实际产生 2975 字节 JSON |
| 导出文件内容 | 与源实例 `GET /models/backup` 的 JSON 结构完全相同，版本 2、2 个模型、2 个渠道 |
| 新 HOME 初始状态 | 0 个模型、0 个渠道，发布范围 `all` |
| 原生 Open 文件选择器选中导出文件 | 显示“新增 2 个模型，保留 0 个已有模型，并恢复渠道与发布范围” |
| 导入后内容 | 除模型排序数值外，全部字段与导出内容相同；空渠道、成员、渠道顺序、发布范围和模型相对顺序均保留 |
| 模型排序数值 | 从 `[0, 1]` 分配为 `[1, 2]`，符合 `store/channels/backup.rs` 按目标最大排序值追加的现有规则，不是内容丢失 |
| 再次从原生选择器选择同一文件 | 显示“新增 0 个模型，保留 2 个已有模型”；第二次导入后的整个备份结构与第一次导入后完全相同 |
| 结束测试 | 两实例各自通过 Cmd+Q 退出，进程退出码 0；正式安装版进程仍在 |

导出文件 SHA-256：`d0668e5749f86e8274515008f0dd5a33a66c41e189bd6d1cb2efb419939db7f8`。进程、临时路径、原始合成数据和导入后数据保存在 结构化证据（原始材料仅本地保留）。

## 状态与边界

这次补齐 macOS 当前源码包的真实文件导出/选择器导入证据，证明两个独立数据库间可恢复上述配置。它不是另一台物理电脑或跨操作系统验收，也不是签名发布包验收；Windows/Linux 的文件选择器仍待验证。插件配置不属于本备份。

本轮仅补证据与清单，没有生产代码或测试代码改动，不重复执行前轮已通过的服务端全量测试。文档差异和结构化证据校验通过；未推送、触发 GitHub Actions 或发布。
