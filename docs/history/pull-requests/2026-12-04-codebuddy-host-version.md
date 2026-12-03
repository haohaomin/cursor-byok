# CodeBuddy：独立服务端的插件版本门槛与升级

日期：2026-12-04。PR #111 与 #112 已合入并随 v1.2.49 发布核验；补修见 [PR #112](https://github.com/haohaomin/cursor-byok/pull/112)。

## 已复现的问题

- 新插件的 `minAppVersion: 1.2.49` 会排除当前独立服务端：`server/src/config.rs` 使用服务端自身 `CARGO_PKG_VERSION`（0.1.0），桌面才会覆盖为桌面应用版本。原嵌入加载测试指定虚拟版本 99.0.0，未覆盖实际宿主门槛；改成真实版本后只加载 4/5 个插件，缺少 CodeBuddy。
- PR #112 初稿仅降低最低版本；自动审查指出旧桌面会接受其并不具备的动作契约，且已缓存的 0.1.0 插件不会重写。后者已用旧版本清单独立复现：首次安装通过，升级时仍只加载 4/5 个插件。

## 修复

`minAppVersion` 保留为 0.1.0，与其他内置插件一致；继续执行 API 2、语义版本和正常清单验证。新增 `requiredCapabilities` 声明实际需要的两项宿主行为：`resource-action-auth-retry` 和 `daily-resource-actions`。当前宿主只识别已实现的能力，未知或重复声明拒绝加载；旧宿主的清单解析器拒绝未知字段，因此不会加载此插件。这个旧宿主边界来自固定源码中的严格解析契约，没有冒充运行旧桌面二进制的验收。

CodeBuddy 插件自身版本提升到 0.1.1，沿用既有版本更新机制同步已缓存的 0.1.0 包，不增加同版本隐式重写或版本号兼容分支。账号数据保存在独立的数据目录，不在模块同步范围内。

嵌入测试使用真实服务端版本和仅含 installed/ 的目录；首次安装与模拟 0.1.0 旧包升级后都要求加载 CodeBuddy 的明确 manifest ID，不能只靠与同一个内置插件表比较数量。

## 验证与交付

- 真实宿主版本加载基线：0 passed / 1 failed。
- 缓存旧包升级基线：0 passed / 1 failed（upgrade=true）。
- 最终全部宿主插件组：113 passed / 0 failed，包括安装、升级、已知/未知/重复能力、账号及取消等既有回归。
- 最终 Clippy 与桌面 debug no-bundle 状态见 [结构化证据](2026-12-04-pr483-codebuddy-evidence.json)。
- 主线 CI 47214056338 在发布前主动取消，自动发布 47215342354 已跳过；补修已由 PR #112 合入，最终分支/PR CI、[新主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47221511967) 和自动发布通过。这次取消不是代码检查失败。

真实 CodeBuddy 账号及原生 Cursor/Tauri 验收仍未完成。自动审查的缓存更新意见已通过版本提升及失败/修复回归处理；旧宿主意见通过能力声明解决；独立 manifest ID 断言也已补齐，没有发送 GitHub 评论或触发评论。
