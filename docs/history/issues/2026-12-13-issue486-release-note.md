# 2026-12-13 #486 Linux RPM 安装说明

上游 [Issue #486](https://github.com/leookun/cursor-byok/issues/486) 报告 Rocky Linux 9.5 安装 RPM 时找不到 `libwebkit2gtk-4.1.so.0`。原作者接受通过发布说明或文档交代 Rocky/RHEL 9 支持范围。

Tauri 2 的 Linux 桌面运行时依赖 WebKitGTK 4.1。项目的 Linux 桌面产物由 Ubuntu 22.04 发布任务构建，未在 Rocky/RHEL 9 主机验证。更换 RPM 的依赖名称或忽略该依赖不会提供缺失的 ABI，因此本轮不改伪造 RPM 依赖，也不宣称这些发行版已支持。

已更新 [Linux 安装指南](../../linux.md)，说明没有 WebKitGTK 4.1 来源的 Rocky/RHEL 9 主机不适用当前构建，并澄清 AppImage 也依赖宿主 WebKitGTK。当前 GitHub Release 草稿包含安装提示，自动发布生成变更说明时也追加同一范围提示和版本化指南链接。

验证包括 `node --test .github/scripts/prepare-release-draft.test.mjs`（7 项通过）、actionlint 检查发布工作流及 `git diff --check`。未在 Rocky/RHEL/Fedora 图形主机安装或启动，也未触发 Release workflow、提交、推送或上游留言。#486 仍为部分完成。
