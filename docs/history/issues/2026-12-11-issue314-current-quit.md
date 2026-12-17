# Issue #314 最新构建原生退出复测（2026-12-11）

当前源码构建的四项有效测试均正常结束，未复现原报告的退出卡死。未收完 HTTP 请求时实际触发服务端 10 秒关闭超时，约 10.02 秒后进程以退出码 0 结束。仍标为 `☐（当前构建未复现）`，没有修改退出实现，也没有关闭上游 Issue。

## 基线与隔离

- checkout：`codex/issue318-status`，源码提交 `af6a3390d9ed5bb8ff2ad4d01d50436334e94774`，构建前工作区干净。
- 系统：macOS 27.0.1（26A434），Apple Silicon。包版本字段仍为 1.2.65，不表示内容等同已发布包。
- 本轮读取上游 #314：仍 OPEN、无评论，最后更新于 2026-08-20。原报告为 macOS 15.7.3 / v0.0.49 首次启动后菜单退出卡死。
- 临时构建标识 `dev.cursorbyok.issue314current`，名称 `Cursor BYOK Quit Test`；未修改仓库 Tauri 配置。二进制 SHA-256：`f65a94c33f43d7d8939d80347b218400223a16e7371a4298459b00fb77d0ee6e`。
- 每次由 Python 直接启动 `.app/Contents/MacOS/cursor-byok-desktop`，对子进程显式传入全新临时 `HOME` 和 `TMPDIR`。点击前从 `ps` 核对 HOME，并从 `lsof` 核对打开的 `.cursor-byok-v3` 数据库、WAL/SHM 和日志均在该次临时目录；监听端口按测试 PID 获取。
- WebKit 存储使用独立测试应用标识，并非全部存于临时 HOME；四项测试复用该标识，所以这里只声称后端数据目录全新，不声称每次都是全新 WebKit 用户配置。
- 使用 macOS Accessibility API 绑定测试 PID，在其控件子树查找已观察到的菜单项并执行 AXPress；不通过应用启动接口重新打开应用。未点击安装版菜单，未启动真实 Cursor、接管、导入配置或安装 CA。

## 构建

在 `apps/desktop` 执行：

```sh
npm run tauri -- build --ci --bundles app --no-sign --config '{"identifier":"dev.cursorbyok.issue314current","productName":"Cursor BYOK Quit Test"}' -- --config 'profile.release.package.sqlx-macros.strip="none"'
```

构建成功；前端存在 chunk 大小和动态导入警告，无编译失败。SQLx 宏关闭 strip 是本机动态库加载需要的构建覆盖。生成的未签名应用仅本地测试，未安装或分发；本地 Tauri `--ci` 参数不触发 GitHub Actions。日志留在 `/tmp/issue314-current-build.log`。

## 有效测试

| 场景 | PID | 启动至点击 | 点击至观察退出 | 退出码 |
| --- | ---: | ---: | ---: | ---: |
| 空闲 → 托盘“退出” | 61362 | 48.394 秒 | 34.60 毫秒 | 0 |
| 菜单首次可访问后 → 托盘“退出” | 61614 | 2.733 秒 | 46.12 毫秒 | 0 |
| 未收完 HTTP 请求 → 托盘“退出” | 61982 | 1.400 秒 | 10022.57 毫秒 | 0 |
| 菜单首次可访问后 → 应用菜单 Quit | 62188 | 1.220 秒 | 28.55 毫秒 | 0 |

时间包含原生动作分发、父进程等待和调度开销，不是退出回调内部耗时。菜单出现后还需核对隔离路径与端口，因此早期测试不等于在菜单出现瞬间点击，也不能排除所有启动竞态。每项只做一次有效采样。

第三项连接测试 PID 的本地管理端口，对 `/__byok-api__/api/models` 发出 `Content-Length: 1000`、`Expect: 100-continue` 的 JSON POST。收到 `HTTP/1.1 100 Continue` 后只发送一个 `{` 字节；读取等待 150 毫秒仍无最终响应，保持连接不关闭，再触发托盘退出。正文未收完，没有创建模型，也没有调用供应商。

该项在退出约 10 秒后记录：

```text
2026-12-11T09:10:46.957618Z WARN cursor_server::app: graceful shutdown timed out; forcing server close
```

随后父进程获得退出码 0，客户端读到 EOF。没有 `desktop server shutdown timed out` 日志；这证明 `server/src/app.rs` 的 10 秒分支被触发，不证明 `apps/desktop/src-tauri/src/desktop.rs` 的 11 秒外层兜底被触发。

## 排除的尝试及收尾

首次未收完请求尝试 PID 61869 在窗口初始化期间辅助功能控件顺序变化，脚本按旧索引找到的标题不匹配，在 AXPress 前报错停止。该次没有有效退出动作、退出码或计时；之后进程消失不能当作菜单退出通过。改用指定 PID 内即时查找唯一匹配标题后，以全新 HOME 重测，得到上表 PID 61982 的有效结果。

最终确认上述五个测试 PID 均不存在，五个端口均拒绝连接；安装版原 PID 97577 仍运行。隔离依据是各次显式环境及打开文件核对，安装版 PID 存活本身不是数据隔离证明。临时证据保留，不清理正式数据或设置。

原始时间戳、退出码、环境核对标记、数据库路径、日志摘要及收尾检查已保存于结构化证据（原始材料仅本地保留）。[此前证据审计](2026-12-11-issue314-check.md)保持不变，不用新测试替代或掩盖当时无充分隔离证据的两次尝试。

## 剩余边界与清单

尚未覆盖原 macOS/旧版本、真实模型流和后台任务、接管启用时退出、所有启动时序及桌面外层 11 秒超时。没有复现可独立修复的退出缺陷，本轮仅补证据；源码基线此前的 1127 项工作区测试和 Clippy 结果见 [#283 记录](2026-12-11-issue283-owned-restore.md)，本轮不重复声称重跑全量。

逐行重新统计主表恰有 100 个唯一 Issue：13 已完成、49 部分完成、38 未完成，补充 6 项另列。`☐` 包含信息不足、未复现和暂跳过，不等于 38 个已确认缺陷。状态符号不变；本轮未推送、触发 Actions 或发布。
