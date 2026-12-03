# PR #353：可配置自动压缩预留空间

日期：2026-12-03。来源：[上游 PR #353](https://github.com/leookun/cursor-byok/pull/353)，固定 head `1583059aa177dcf1ce15e674c0b8791bb288afd3`，base `df053c372079ef251c2668864c4d8c8836844fec`。读取时 OPEN、非草稿、11 个文件，无评论、review 或检查结果。当前 fork 基线为 `bdfed57ab3cce831060e465a430d44253b459dd5`，实现分支 `codex/compaction-reserve`。

**不原样采用；按当前架构独立实现配置目标。** 已由 [fork PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 合入，已随 [v1.2.46](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.46) 发布并完成资产核验。原 PR 默认 100k 固定预留，在窗口不大于预留值时会直接跳过预检；还使用 Start-only、单轮单次压缩路径。此前 [静态边界复核](2026-11-29-pr353-current-review.md) 仍是源码算术分析，不是执行原补丁的 Rust 集成验收。

## 实现与生效边界

默认保持按窗口 10% 自动预留；新增可选的精确固定值 1–1000000 token。固定值过大时明确报错，不截小配置，也不绕过自动压缩。现有有效模型输出预算另外扣除。

```text
apps/desktop/src/features/settings/        # 编辑、校验、保存、取消和错误草稿
  → shared/api.ts                         # number | null 的管理请求
  → server/src/control/settings.rs        # 现有 GET / PATCH 路由
  → server/src/store/settings/compaction.rs # 写协调器 + SQLite 原子更新
     └─ service_settings                 # 独立 reserve key；无结构迁移

Cursor Start / Resume → RunEngine 获取并固定 reserve
  → 解析实际模型输出预算 → 校验已知窗口容量
  → 每个模型调用边界估算输入
     ├─ 未超限：原有调用 / 工具往返 / 重试
     └─ 超限：分批摘要 → 按同一固定预算验证结果
          ├─ 失败：保留原有历史并结束
          └─ 成功：替换检查点 → 等待发布确认 → 继续模型
新 Run → 重新读取设置；当前 Run 不重新读取 reserve
```

`auto_compaction_reserve_tokens` 缺省 PATCH 表示保留，`null` 恢复自动，整数为固定值。复用现有表和写入事务；恢复自动仅删除 reserve key，不改超时和摘要输出的行。三字段联合更新全部成功后才提交。

固定预留影响普通输入触发阈值及压缩后的目标预算。摘要批次继续使用现有比例余量、模型输出上限和可配置摘要额度；摘要超时/输出仍在开始自动压缩时读取。未知窗口保持未知，不猜测供应商容量。手动 Compact 不受自动 reserve 的窗口校验阻挡，可用于恢复。

UI 留空即自动；下一轮任务生效，保存失败保留草稿。中文、英文、俄文、葡萄牙文翻译齐全。最小窗口下输入框不再被长说明挤窄。

## 失败基线与验证

在 fork 基线加入两项回归后，**2 failed**：管理 API 拒绝未知字段（422 而非 200）；直接写入隔离测试库的固定 reserve 被真实 Run 预检忽略（没有开始压缩）。生产实现后两项通过；最终 Run 测试改用正式 Store setter。日志和基线测试源文件保留在 `.task/pr353-compaction-reserve/`，哈希见 [结构化证据](2026-12-03-pr353-compaction-reserve-evidence.json)。

- 定向压缩/API/Store 命令：**22 passed / 0 failed**，包含既有回归。新覆盖固定值触发、32k 小窗口、输出预算等于/超过剩余窗口、未知窗口、当前 Run 重试冻结与下一次 Resume 生效、超限摘要不替换历史、手动 Compact、重开数据库、独立更新/清空和事务回滚。
- 新重试测试初次使用通用 5 秒帧超时，恰好等于生产重试延迟而失败；调整该测试等待上限为 15 秒后通过，未修改生产重试策略。
- 浏览器 **10 组通过**：默认/固定值、独立 PATCH、非法输入、保存失败草稿及重试、清空自动、取消、820×558 布局、中英文和页面返回。真实 React 页面配合合成 fetch，不访问管理服务或模型；截图已目视检查，无横向溢出，文档本身不滚动。
- 前端 `npm run check` 通过（24 项 store 测试、类型检查和生产构建）。全工作区 55 个结果组 **904 passed / 0 failed / 43 ignored**；Clippy workspace/all-targets `-D warnings` 和格式检查通过。macOS 桌面 debug/no-bundle 构建通过，未启动或安装产物。各统计有重叠，不累加为独立用例总数。

## 验收范围

服务端集成使用真实 Transport、Run、checkpoint 和临时 SQLite，模型由 FakeProvider 返回受控响应；没有真实供应商或原生 Cursor/Tauri 交互验收。没有登录真实账号、收费调用、修改正式 Cursor 或运行 #155 的 20 分钟任务。

## CI、合入与发布

实现提交 `f86320b9ea9eee619deedf70291adc69ce3502fd`；[PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 合并提交 `ae3ac60ada138e4b794b33c335f1a33be097003d`。

- 最终 [PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47118927476) 四项通过，Linux 工作区 52 组、902 passed / 0 failed / 43 ignored；插件专项 Linux/macOS 各 104、Windows 103 通过，计数与工作区重叠。Codex 同提交审查完成，无发现；Sourcery 配额跳过。
- [分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47118824862) Linux、Windows、前端通过，重复 macOS 作业未取得运行器、无执行步骤，15 分钟后取消；同提交 PR macOS 检查完整通过。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47129071257) 四项全部通过。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47131722422) 已生成 v1.2.46，提交 `74f684d165da04fef20097e4607db1dd45fe6241`；五个版本文件一致，发布提交只比已测试合并提交更新这五个文件。四平台与最终发布均成功；20 项资产哈希、7 份 Minisign 签名和三个更新清单已实际下载核验。v1.2.46 为正常 Latest，非草稿、非预发布，中文说明已回读；没有安装或启动发布包。[发布证据](../releases/2026-12-03-v1.2.46-evidence.json)。
