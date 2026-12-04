# 插件管理

从 v1.2.25 起，在桌面应用的「插件配置」页面初始化运行环境，然后点击「添加插件」，选择包含 `plugin.json` 的插件根目录。目录应提供当前 API 2 的 manifest、入口和图标；安装时会校验并复制目录，之后编辑原目录不会自动更新已安装插件。

遇到同一插件 ID 时，应用会要求确认替换。替换保留已保存账号、启停状态和模型缓存，重新加载插件代码；尚未完成的旧插件登录流程会失效，需要重新发起。内置插件不能用此入口覆盖。

如果提示插件正在使用，请等当前调用或刷新结束后重试。校验失败不会覆盖旧插件；文件替换失败会尝试还原旧目录。

单个目录最多包含 512 个文件及子目录、总计 32 MiB；只接受指向所选目录内部的符号链接，并在复制时展开。不要选择整个项目或含依赖缓存的大目录。浏览器打开的管理页面没有原生目录选择能力，请使用桌面应用。

实现和验收边界见 [PR #495 记录](history/pull-requests/2026-11-29-pr495-custom-plugin-install.md)；安装包是否包含此功能以对应版本发布说明为准。

从 v1.2.26 起，无需账号的插件显示「模型管理」，即使模型列表为空，也能进入后点击「同步模型」重试，再选择启用的模型。有账号的插件仍使用「添加账号 / 账号管理」；同时提供独立模型的混合插件也能在未添加账号时进入管理。

这是通用插件管理能力，不代表内置 OpenCode 免费服务；该候选服务未采用，见 [PR #479 审查](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)。

## CodeBuddy CN（v1.2.49 起）

在「插件配置」初始化运行环境后，CodeBuddy 支持浏览器登录及导入凭据文件。添加账号后同步模型，目录来自 CodeBuddy 配置接口；账号授权失效时重新登录。仅接入中国区网关。

服务运行期间，会按宿主本地日期对启用账号自动签到；失败后约 15 分钟重试，当日已成功不会重复提交。CodeBuddy 的每日自动签到默认开启且不显示独立开关，停用账号会停止该账号自动任务。账号管理可手动签到；插件卡片更多菜单中的批量签到处理全部账号，不受搜索或分页影响，并逐项显示结果。

导出文件包含账号凭据，请按账号密钥保管。真实账号登录、签到和模型服务尚未验收；使用范围和隔离测试证据见 [适配记录](history/pull-requests/2026-12-04-pr483-codebuddy.md)。安装包是否包含功能以其发布说明为准。

插件作者如需动作认证恢复或每日动作，应在清单中分别声明 `requiredCapabilities` 的 `resource-action-auth-retry`、`daily-resource-actions`。宿主拒绝未知或重复能力；不认识此字段的旧宿主会拒绝整个清单。`minAppVersion` 不能代替具体能力声明，因为独立服务端和桌面的版本号独立。修改内置模块或清单时应提升插件自身 `version`，已有模块缓存才会更新。

## Codex WebSocket

Codex 的 WebSocket Provider 与普通 Codex Provider 共用已有 ChatGPT 账号。同步模型后，名称带 `(WebSocket)` 的条目使用 WSS，原条目保持 HTTP/SSE。连接失败会直接报告，不自动改用 HTTP；使用方法和验收范围见 [Responses WebSocket](responses-websocket.md)，合入与版本状态见[实现记录](history/pull-requests/2026-12-04-pr193-plugin-websocket.md)。

插件作者使用该传输时需声明 `requiredCapabilities: ["responses-websocket"]`，在 `permissions.network` 中列出目标主机，并将 `wss://` 地址交给 SDK 的 `streamOpenAiResponses`。宿主只在模型调用中开放此能力；协议库负责解析终态并调用流的 `complete()`，失败或迭代器退出时关闭流。普通 `network.fetch` 仍只支持 HTTPS，原有 SSE 流不需要完成确认。
