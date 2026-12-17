# Linux 安装与依赖

Cursor BYOK 的 Linux 桌面版使用 Tauri 和 WebKitGTK。Linux 安装包会使用宿主机的图形运行库；安装成功不代表发行版已经提供全部运行时依赖。

## 选择安装包

- **Debian / Ubuntu**：优先使用 `.deb`，由包管理器处理已声明的运行时依赖。
- **Fedora / Rocky / RHEL**：使用 `.rpm` 前，先确认启用的软件源能提供 `libwebkit2gtk-4.1.so.0`。不同发行版的 RPM 包名可能不同，不要只按包名猜测。
- **AppImage**：适合无法使用 RPM/DEB 包管理器的场景，但它也使用宿主机的 WebKitGTK，不能绕过 Rocky/RHEL 9 缺少 WebKitGTK 4.1 的问题。它还依赖兼容的桌面、GTK、显示服务器和系统权限。

当前发布工作流在 Ubuntu 22.04 上构建 Linux 产物；Rocky Linux、RHEL 和 Fedora 不在发布矩阵中。Tauri 2 使用 WebKitGTK 4.1，Rocky Linux 9 的原始报告无法从其已启用的软件源满足该依赖。此构建暂不能用于没有 4.1 运行库来源的 Rocky/RHEL 9 主机。其它 Fedora/RHEL 版本的兼容性也需要在目标版本上单独验证。

## 安装前检查

在 RPM 系统上，先查询哪个启用的软件源提供 WebKitGTK 运行库：

```bash
dnf provides '*/libwebkit2gtk-4.1.so.0'
```

如果查询没有结果，当前启用的软件源不能满足 RPM 的运行时依赖。此时应改用 AppImage，或先配置发行版提供的兼容仓库；不要用无关的旧版 WebKitGTK 库强行替代。

下载 RPM 后，也可以查看它声明的依赖：

```bash
rpm -qpR Cursor.BYOK-<version>-1.x86_64.rpm \
  | grep -E 'webkit|gtk|appindicator|rsvg'
```

安装后可确认动态链接器是否能找到 WebKitGTK：

```bash
ldconfig -p | grep 'libwebkit2gtk-4.1.so.0'
```

Debian / Ubuntu 上可按发行版文档安装对应的 WebKitGTK 4.1、Ayatana AppIndicator 和 librsvg 运行库；具体包名随发行版版本变化，应以 `apt` 的候选版本为准。

## Fedora 托盘图标与菜单

托盘依赖 AppIndicator 运行库和桌面会话提供的托盘宿主。窗口能打开，不代表桌面环境已经能显示托盘菜单；仅安装图形运行库也不足以证明托盘宿主可用。

当前锁定的 `tray-icon 0.24.2` 在 Linux 使用 GTK/AppIndicator，应用已经为托盘设置“打开 Cursor BYOK”和“退出”菜单。Linux 不支持该库的左键菜单开关和托盘鼠标事件，不能通过修改 Windows 左键事件处理来修复 Fedora 右键菜单。依据见[锁定版本接口说明](https://docs.rs/tray-icon/0.24.2/tray_icon/struct.TrayIconBuilder.html)及[本地核查记录](history/issues/2026-12-11-issue436-256-platform-boundaries.md)。

遇到图标缺失或点击无菜单时，先区分两种症状，并在运行应用的同一图形会话执行以下只读检查：

```bash
cat /etc/os-release
printf 'desktop=%s\nsession=%s\n' "$XDG_CURRENT_DESKTOP" "$XDG_SESSION_TYPE"
ldconfig -p | grep -E 'lib(ayatana-)?appindicator3?\.so' || true
```

若系统有 `gdbus`，还可以查询当前会话的 StatusNotifierWatcher 是否有所有者：

```bash
gdbus call --session \
  --dest org.freedesktop.DBus \
  --object-path /org/freedesktop/DBus \
  --method org.freedesktop.DBus.NameHasOwner org.kde.StatusNotifierWatcher
```

返回 `false` 是当前会话没有该宿主的线索，不能直接证明库缺失；返回 `true` 也不代表菜单已成功显示。GNOME 可用 `gnome-extensions list --enabled` 核对已启用扩展，再按当前桌面版本确认 AppIndicator 支持；其他桌面按其托盘设置核查。不要仅依据发行版名称安装随机扩展或更改桌面协议。

反馈时附上应用版本、安装包格式、上述输出、图标是否可见、左/右键各自表现，以及同次启动的错误日志。上游 [#436](https://github.com/leookun/cursor-byok/issues/436) 尚缺 Fedora 版本、桌面环境和这些诊断信息；当前未完成 Fedora 实机验收。

## Rocky Linux 9 / RHEL 9

上游 [Issue #486](https://github.com/leookun/cursor-byok/issues/486) 报告 Rocky Linux 9.5 安装 RPM 时缺少 `libwebkit2gtk-4.1.so.0`。本仓库已把依赖和支持边界写清楚，但尚未在 Rocky/RHEL 主机上完成安装、启动和托盘回归，因此不把该问题标记为彻底解决。

反馈 Linux 安装问题时，请附上以下信息：

```bash
cat /etc/os-release
uname -m
dnf repolist 2>/dev/null || true
ldconfig -p | grep -E 'webkit2gtk|appindicator|librsvg' || true
```

不要把 API Key、插件凭据或其他敏感配置贴到 Issue 中。
