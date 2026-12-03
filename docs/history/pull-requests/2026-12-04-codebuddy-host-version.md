# CodeBuddy：独立服务端的插件版本门槛

日期：2026-12-04。PR #111 已合入，尚未发布。交付前复核发现新插件的 `minAppVersion: 1.2.49` 会排除当前独立服务端：`server/src/config.rs` 使用服务端自身 `CARGO_PKG_VERSION`（0.1.0），桌面才会覆盖为桌面应用版本。

原嵌入加载测试指定了虚拟的 99.0.0，仅验证模块能否完整打包，未覆盖实际宿主的版本检查。将该测试改为实际 `CARGO_PKG_VERSION` 后，五个内置插件只加载了四个，缺少 CodeBuddy；此失败已独立复现。

修复将 CodeBuddy 的最低应用版本与其余内置插件统一为 0.1.0，继续使用现有 API 2 检查；不修改独立服务端版本号，不绕过宿主版本校验，也不增加兼容层。测试使用仅含 installed/ 的目录，并在首次安装和升级后检查全部内置模块，以覆盖正式包没有源码目录的场景。

主线 CI 47214056338 在发布前主动取消，自动发布 47215342354 已跳过该次构建。补修在独立分支 `codex/codebuddy-host-version` 完成后重新走 CI 和发布链；这次取消不是代码检查失败。

验证：实际版本加载基线 0 passed / 1 failed；修复后 1 passed / 0 failed（首次安装和升级均覆盖），workspace/all-targets Clippy 通过；最终桌面 debug no-bundle 构建通过。真实 CodeBuddy 账号及原生 Cursor/Tauri 验收仍未完成。
