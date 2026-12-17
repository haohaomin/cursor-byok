# #371 macOS 原生主题与跨端口持久化

日期：2026-12-11。修复起点：`14b44c05`，独立 worktree `codex/issue318-status`。

## 复现与边界

上游 #371 为 OPEN，正文和评论为空，不能从标题推定原作者全部触发条件。本轮补验此前浏览器验证未覆盖的 macOS WebView 重启与端口变化。

修复前应用来自 `9d487796` 的本地 release 构建；该基线到 `14b44c05` 的 `apps/desktop` 无差异。独立应用标识为 `dev.cursorbyok.issue471test`，名称为 Cursor BYOK Backup Test。显式传入临时 HOME 和 TMPDIR；数据库与日志位于临时 HOME。WebKit 缓存仍由 macOS 放在用户 Library 下的独立 bundle identifier 目录，不宣称全部 WebKit 数据位于临时 HOME。没有操作安装版应用或修改系统外观。

系统当前为 Dark，仅只读查询。复现顺序：

| 步骤 | PID / 管理端口 | 结果 |
| --- | --- | --- |
| 临时 HOME 首次启动 | 22718 / 54984 | 默认“跟随系统”，显示深色 |
| 点击浅色后退出 | 22718 / 54984 | 浅色选中，显示浅色，退出码 0 |
| 相同 HOME 重启 | 22877 / 54984 | 浅色选择仍保留，退出码 0 |
| 测试 socket 占用原端口后重启 | 22966 / 55284 | 退回“跟随系统”并显示深色，退出码 0 |

最后一步日志明确记录 54984 被占用后改选端口。原因是主题偏好保存在按 HTTP origin 隔离的 localStorage 中，应用换端口后无法读到它。

原端口手动浅色（原始材料仅本地保留）

换端口后退回系统深色（原始材料仅本地保留）

## 实现

```text
server/src/store/settings/theme.rs   # 主题枚举与已有 service_settings 表的读写
server/src/control/settings.rs       # GET/PUT 主题、无缓存首屏脚本
apps/desktop/index.html              # React 前读取服务器主题并铺首屏背景
apps/desktop/src/shared/store/       # 保存成功后应用选择；失败保留旧值并报告
apps/desktop/src/features/settings/  # 保存期间禁用主题按钮，避免并发写入
```

管理 HTTP → `service_settings.desktop_theme` → 页面 head 同步脚本 → 首屏与 React 使用相同偏好。设置没有绑定管理端口，没有新增表、迁移或 IPC 业务接口。脚本只序列化有限主题枚举，返回 JavaScript Content-Type 与 `Cache-Control: no-store`。

删除旧 localStorage 主题路径，演示页和浏览器夹具改用同一启动偏好字段。按项目不保留兼容路径的约定，不迁移旧 origin 的选择：首次使用修复版本默认跟随系统，重新选择一次后保存在数据库中。

## 验证

回归先在未修复代码上得到 `GET theme: 404 != 200`。修复后服务端 HTTP 与设置定向测试 36 项通过，涵盖跨 Host/Origin 读取、首屏脚本不缓存、非法枚举拒绝、数据库重开和其他设置不变。

新增前端五项测试涵盖启动偏好、六种首屏组合、等待保存再切换、并发写入防护、保存失败及系统监听解除。完整前端检查通过 33 项测试、TypeScript 与 Vite 构建。构建保留既有大 chunk / 动态导入警告，测试进程存在 Vite HMR 端口占用警告但不影响测试通过。

全工作区 / all-targets Clippy（`-D warnings`）、格式及差异检查通过。macOS release `.app` 构建成功，使用本机 SQLx strip 工具链参数，`--no-sign` 的独立测试包不用于发布。

修复后原生复测：

| 步骤 | PID / 管理端口 | 结果 |
| --- | --- | --- |
| 同一临时 HOME 启动修复构建 | 26306 / 55284 | 无数据库偏好时跟随系统；点击浅色后写入 `desktop_theme = "default-light"`；退出码 0 |
| 占用 55284 后重启同一数据目录 | 26453 / 57367 | 日志确认自动换端口；概览直接显示浅色，设置页在点击任何主题按钮前即“浅色 on / 系统 off”；退出码 0 |

第二次重启核对 `lsof`，SQLite/WAL/日志仍位于本轮临时 HOME；结束后测试监听 socket 也已关闭。安装版 PID 97577 保持运行。最初尝试占用刚退出的端口因 TIME_WAIT 失败，确认没有 listener 后对测试 socket 设置 SO_REUSEADDR，再完成实际占用与复现；没有操作其他进程。原生滚轮调用返回 `noWindowsAvailable`，通过重新定位窗口和点击“主题”静态标签定位截图；未把该工具失败当成应用故障或滚动验收。

换到新端口仍显示浅色（原始材料仅本地保留）

重启后浅色选择保留（原始材料仅本地保留）

完整工作区 `cargo test --workspace` 退出码 0：**1151 项通过、0 失败、51 项既有忽略**。日志摘要、哈希、原生进程与二进制哈希见同名 JSON。

## 状态

#371 保持部分完成。历史默认系统主题修复已随 v1.2.1 发布；本轮跨端口修复仅本地，未推送、触发 GitHub Actions 或发布。macOS 系统外观实时变化、Windows/Linux 原生 WebView 和原作者环境未验收；单元测试中的媒体查询变化不等同于操作系统实测。
