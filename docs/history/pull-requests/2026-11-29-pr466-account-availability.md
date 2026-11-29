# PR #466：账号启停与调用准入

日期：2026-11-29。来源：[leookun/cursor-byok#466](https://github.com/leookun/cursor-byok/pull/466)，核对 head `1cfcf4a994f357f27426387344efc0c795dcc6dd`，仍为 OPEN。当前 fork 基线为 `dac6e271cc2d55d22d3386b4929c8f328317ea06`。

## 结论与范围

选择性重实现宿主账号启停和调用保护；没有原样合入旧 PR。当前已复现并修复“找不到 Ready 账号就退回第一条记录”的行为。上游的 Google 5 小时/每周配额桶和 RetryInfo/重置时间解析仍另行处理，不能将整个 #466 标成完成。

原补丁以 Disabled 覆盖健康状态，启用时重置 Ready；同时所有账号冷却时仍返回一条账号。本 fork 将人工启停与插件健康分开，保留当前凭据轮换和迟到结果保护，无可用账号时明确报错，不提前消耗冷却账号。

## 复现

在未修复选择器上运行四项临时数据回归：

| 场景 | 旧行为 | 修复后 |
| --- | --- | --- |
| 唯一账号 Invalid | 被选中，断言失败 | 拒绝调用 |
| 唯一账号冷却未到期 | 被选中，断言失败 | 拒绝调用 |
| 唯一账号冷却但无恢复时间 | 被选中，断言失败 | 提示刷新状态 |
| 前两条不可用、第三条冷却到期 | 选择第三条，对照通过 | 保持通过 |

基线日志：`/tmp/pr466-availability-baseline.log`，3 failed / 1 passed。缺口位于 `select_resource` 的 `records.first()` 回退；原准备流程只在插件返回 patch 时检查健康，不提供准备步骤或返回 null 的插件不能保证拦截。

## 当前结构

```text
server/src/
├── plugin/state.rs                      # 保存宿主 enabled 与独立的插件健康/凭据
├── plugin/registry.rs                   # 可用账号选择、准备前后检查和调用准入
├── plugin/descriptor.rs                 # 给管理界面投影启停状态，不暴露凭据
├── plugin/registry/availability_tests.rs # 选择、持久化、接口和刷新期间停用回归
└── control/{mod,plugins,service}.rs      # PUT 账号 enabled 的管理 HTTP 路径
apps/desktop/src/features/plugins/
├── PluginResourcePanels.tsx             # 账号开关、停用与健康状态显示
└── PluginManagementPage.tsx             # 保留无可用账号时的管理入口
```

```text
模型调用/模型同步 → 选择已启用且 Ready 或冷却到期的账号
  → 再读当前状态 → 凭据准备 → 保存轮换凭据 → 再读当前状态
  → 仍可用才调用插件；认证重试也使用同一检查

准备期间停用：独立写入 enabled=false
  → 不改变凭据修订、不丢弃已轮换的 refresh token
  → 轮换保存后拒绝下一次模型调用
```

- `enabled` 是宿主管理策略，缺省启用；不进入插件 patch/draft 协议。插件更新和重复导入保留此设置，重启仍保留。
- 启用不会清除 Invalid/Cooling。手动刷新和重新登录仍可修复健康状态。
- 启停更新不改凭据修订时间，否则会错误丢弃刷新过程中取得的新 refresh token；已有迟到结果校验保持。
- 停用不主动取消已经开始的模型响应。调用前、认证重试前及准备后重新检查；已发出的凭据轮换仍保存结果。
- 临时冷却不移除已配置模型；全部账号被人工停用时不再向 Cursor 列出该提供方模型。
- 浏览器检查发现原界面只对 configured 提供“账号管理”。改为已有账号或模型即可管理，避免全部停用后无法重新启用。

## 验证

- 50 个工作区 suite：768 passed / 0 failed / 16 ignored。
- 插件专项含 Deno Worker：52 passed / 0 failed / 0 ignored；Deno 2.9.6。覆盖初次准备和 401 重试期间停用、轮换保存、无 prepare hook、HTTP 布尔校验、重启和重新导入。
- `cargo clippy --workspace --all-targets -- -D warnings` 通过。
- `npm run check` 通过；中、英、葡、俄语言目录完成扫描与译文检查。
- Playwright 使用 localhost 前端和明确的合成账号接口：中文停用→关闭→重新进入管理→启用成功，PUT 布尔值与开关状态匹配，中英文 960×640 截图布局正常。模拟冷却账号同时保留停用和冷却标记。
- `npm run tauri:build -- --debug --no-bundle` 通过（使用当前机器的 sqlx-macros strip 配置覆盖）；构建文件保留在共享 target，未安装。

实现提交 `933f906c8d76d02530d62feffe8f2bf991c3d45d` 已推送至 `codex/plugin-account-availability`，并创建 [本 fork PR #75](https://github.com/haohaomin/cursor-byok/pull/75)。最终分支/PR CI 通过，Codex 对实现提交审查无发现，其后仅补文档；已合入 main（`efa6ce2425c08ce465b7011ae3f21802c0e4933e`）。主线 CI 与 v1.2.22 发布成功，20 项资产、7 份签名及三个更新清单核验通过；[发布证据](../2026-11-29-v1.2.22-release-evidence.json)。

测试计数、原始日志摘要和截图位置见 [结构化证据](2026-11-29-pr466-account-availability-evidence.json)。

## 未验收与后续

本轮未连接真实 OAuth 账号、未运行真实 Cursor 模型请求，未安装构建包。浏览器合成接口与 Rust 管理路由分别验证，不冒充同一端到端生产链路。开发预览曾出现模拟空图标和 favicon 404 控制台信息，不属于真实账号请求。

继续核对并实现 #466 的 Google 配额桶及限流时间解析，保留现有 401 凭据恢复和失败时旧配额保护；真实 Google/Grok/ChatGPT 账号验收仍缺测试账号。
