# #436 / #256：桌面平台故障边界核查

基线 `31644221`；2026-12-11 只读查询上游并核对锁文件/本地源码。本轮没有生产代码改动，没有在 Fedora 或 Windows 上运行应用。

## #436 Fedora 托盘右键无菜单

上游 [#436](https://github.com/leookun/cursor-byok/issues/436) 仍 OPEN，正文只有图片，无评论，未提供 Fedora 版本、桌面环境、Wayland/X11、应用版本和安装包格式。本轮未重新检查图片，不据截图推断具体根因。

当前可核实路径：

```text
apps/desktop/src-tauri/src/
├── desktop.rs           # setup 阶段调用 tray::create
└── tray.rs              # 创建打开/退出菜单，并交给 TrayIconBuilder
Cargo.lock               # 锁定 tauri 2.11.5、tray-icon 0.24.2、muda 0.19.3
```

锁定版本的 Linux 后端 `tray-icon/src/platform_impl/gtk/mod.rs` 创建 AppIndicator，并在 `attrs.menu` 存在时调用 `indicator.set_menu`。应用已提供该菜单。该版本 Linux 不支持 `with_menu_on_left_click`；不能把本项目仅在 macOS 开启左键菜单的设置视为 Fedora 右键无菜单的已确认根因。[版本化接口](https://docs.rs/tray-icon/0.24.2/tray_icon/struct.TrayIconBuilder.html)。

依赖说明要求 GTK 与 AppIndicator/Ayatana AppIndicator；发布构建只证明构建机依赖齐全，不证明用户桌面会话有可用托盘宿主。补充 [Linux 安装指南](../../linux.md) 中的只读诊断步骤，分别检查桌面/会话、库和 StatusNotifierWatcher。没有未经复现就修改菜单开关、安装扩展或调整全局环境。

状态保持未完成。下一步需要同一 Fedora 图形会话的实际点击与上述诊断；`NameHasOwner=true` 不能代替菜单显示测试。

## #256 Windows 偶发闪退

上游 [#256](https://github.com/leookun/cursor-byok/issues/256) 仍 OPEN。正文堆栈来自 `go-webview2 v1.0.23` 与 `wails/v3 v3.0.0-alpha.74`，包括 Chromium Eval、execJS、窗口消息循环；没有给出当前 Tauri 版本的崩溃转储、退出码或 Windows 事件记录。

维护者唯一评论链接 [Wails #5544](https://github.com/wailsapp/wails/issues/5544)。该 Issue 当前 CLOSED（2026-07-05），主体是无边框窗口最小化/恢复后的高 DPI 视口异常；讨论包含 Eval failed 与恢复/缩放问题，不能仅以关联 Issue 关闭推定 Cursor BYOK 的偶发退出已解决，也不能从日志最后的 provider 调用反推供应商导致崩溃。

当前桌面依赖为 Tauri 2.11.5 / wry 0.55.1 / webview2-com 0.38.2。旧 Go/Wails 调用路径不在当前实现中；Windows 仍使用 WebView2，框架更换不证明当前不会闪退。无需把旧 Wails 补丁移植进当前仓库。

状态保持未完成。现版复测应记录应用版本、Windows/WebView2 版本、触发动作（尤其最小化/恢复、DPI/多屏）、应用与 WebView2 子进程退出情况、事件查看器故障模块/异常码或同次崩溃转储，再决定当前修复点。

## 其他证据与验证

同时复查 #192 / #102：两项仍 OPEN，评论未补充新的原始模型轨迹或失败请求；沿用既有记录，不重复把受控测试当原环境验收。

本轮仅文档修改，未新增或重跑代码测试。检查本地链接、Markdown 差异和主表状态；主表 100 个唯一 Issue，13 已完成 / 49 部分完成 / 38 未完成不变。未推送、触发 GitHub Actions 或发布，未操作安装版应用及其数据。
