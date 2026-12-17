# 在 Remote SSH 和 WSL 中使用 BYOK Agent

## WSL 项目

如果 Windows 本地项目可用，打开 WSL 后 Agent 连接失败，先确认同一个 BYOK 模型在本地可以回复。在 WSL 窗口打开编辑器设置，选择当前发行版的远程设置，记下原值，将 `cursorAgentHost.remoteInferenceRoute` 设为 `always`。执行 `Developer: Reload Window`，新建对话，用同一模型发一条短消息。要恢复原值，改回后再次重载。

按发送时间查看 Windows 上的 BYOK 调用记录。没有记录时，检查 Agent Host 日志中的 `AgentService remote egress` 和具体连接错误。有记录时，核对模型和上游响应。Private Inference 远程环境会忽略该选项。这项设置针对 Agent 请求，远程扩展与 MCP 的连接需单独排查。

[Cursor 社区的 WSL 排查示例](https://forum.cursor.com/t/wsl-workspaces-fail-with-getaddrinfo-ebusy-while-local-windows-workspaces-work/174072)涉及 DNS 错误。当前仅[验证了路由选择](history/issues/2026-12-14-issue468-wsl.md)，尚未在 WSL 实机验证 BYOK。

## Remote SSH

Cursor 3.21.16 起提供远程 Agent 推理路由选项。若本地 Agent 正常、SSH 窗口报 `Failed to establish a socket connection to proxies: PROXY 127.0.0.1:端口`，先让远程 Agent 的模型请求经过本机 Cursor。[Cursor 官方说明](https://forum.cursor.com/t/remote-ssh-agent-stuck-on-reconnecting-after-cursor-agent-host-rollout/172620/8)

1. 在本机启动 BYOK，开启 Cursor 接管，确认一个 BYOK 模型能正常使用。
2. 使用 Cursor 3.21.16 或更新版本连接 SSH 主机。
3. 打开**编辑器设置**，选择 **远程 [SSH: 主机]**，搜索 `cursorAgentHost.remoteInferenceRoute`，将值设为 `always`。若进入的是 Cursor 自身设置页，先点击 **Editor Settings → Open**。
4. 执行 **Developer: Reload Window**。
5. 新建 Agent 对话，明确选择带供应商标记的 BYOK 模型，读取一个远端临时文件并运行一个无副作用的命令验证。

如果原生 HTTP MCP 或远程扩展报 `connect ECONNREFUSED 127.0.0.1:18080`，先确认扩展运行在哪台机器。远端进程访问的 `127.0.0.1` 指向远端自己。**保留本机 BYOK 代理，以下操作只针对远程主机。**

1. 在 **远程 [SSH: 主机]** 设置中关闭 `http.useLocalProxyConfiguration`，重载窗口，刷新 MCP 工具列表。可参考 [VS Code 远程故障排查](https://code.visualstudio.com/docs/remote/troubleshooting)。
2. 如果仍报相同错误，检查远端生效的 `http.proxy` 和扩展宿主进程的 `HTTPS_PROXY`、`HTTP_PROXY`（包括小写形式）。关闭本机代理配置后，这些地址仍可能生效。只移除已确认失效的远端值。远端需要代理时，改用从该主机能连接的地址。
3. 重连后分别验证 MCP 工具列表和 BYOK 模型回复。若仍失败，记录扩展运行位置、出错时间、目标主机、代理端口的监听情况及脱敏后的 MCP 日志。不要粘贴含用户名、密码或令牌的代理地址。

[Cursor 3.34.8 的八组代理回放](history/issues/2026-12-15-issue175-mcp.md)验证了选择顺序，完整 SSH 与 HTTP MCP 流程仍待实机验证。

也可在该主机的远程 `settings.json` 中合入以下配置，保留已有其他设置：

```json
{
  "cursorAgentHost.remoteInferenceRoute": "always",
  "http.useLocalProxyConfiguration": false
}
```

```text
远程 Agent ──模型请求──→ 本机 Cursor → 本机 BYOK → 已配置的模型服务
     │                     ↑                │
     └──远程文件/终端工具    └────响应─────────┘
```

这个设置需要在远程窗口重载后生效。每个 SSH 主机独立配置；本机接管状态不能用来判断远端是否已配置。Cursor 的 Private Inference 远端会忽略 `always`，不在本次验证范围内。无需为此公开 BYOK 监听端口或关闭证书校验；若出现证书错误，应记录报错进程和完整错误，另行定位。

2026-10-27 使用 Cursor 3.27.14、BYOK v1.0.17、macOS → Linux、OpenAI Chat 模型实测：`auto` 出现上述代理连接错误；改为 `always` 后，流式回复、Read、Shell、文件写入、续聊、取消后继续、窗口重载后新对话通过。[详细证据与限制](history/issues/2026-10-27-issue469-check.md)

**源码中的 WebFetch 分页已通过真实 SSH 验收。** 长网页通过同一 WebFetch 工具逐页返回，同会话续读及跨会话隔离也通过。[修复与验收证据](history/issues/2026-10-27-issue469-webfetch-fix.md)。**v1.1.0 已包含此修复；v1.0.17 仍使用旧缓存引用。**

**远程 Semble 的采集实现已通过 PR #8 合入 main，并随 v1.1.0 发布。** `codex/remote-semble` 的远程采集、忽略规则、分页、大目录、相关查询及取消已通过既有 SSH 实测，见 [分页验收](history/issues/2026-10-27-issue469-paging-live.md)。后续真实审批测试在 Cursor 3.27.22 中出现 `Review cancelled or failed`；本地已实现独立终端审批卡片候选并通过自动化，**修复后真实批准/拒绝仍未验收，候选尚未提交**。完整状态见 [工作状态](work-status.md)。v1.0.17 的 Semble 仍不应视作支持远端独有路径。

MCP、Skills、Tab、提交信息和其他模型协议尚未完成本轮远程验收，不能据此宣称所有远程能力均已支持。

源码中的 Cursor 页面新增 **SSH** 指南按钮，使用相同配置步骤；该界面已随 v1.1.0 发布。v1.0.17 用户现在即可在 Cursor 中手动设置并按上述范围复测。

## User 技能打开后为空

在 Remote SSH 窗口中，Customize → Skills 的 **User** 分组无法单独说明文件在哪台机器上。Cursor 3.34.8 的[隔离对照](history/issues/2026-12-14-issue415-uris.md)显示，点击工作区外的技能时，编辑器可能把相同的绝对路径交给远程主机。

1. 先保留空白标签页，避免保存或覆盖文件。记录当前窗口连接的主机、技能路径和 Cursor 版本。
2. 分别在普通本地窗口和已连接目标主机的 SSH 窗口，通过文件菜单打开同一路径的 `SKILL.md`。如果提示文件不存在，取消创建。对比两端的文件大小和内容。
3. 如果两端内容不同，直接在含有正确文件的窗口打开它。若两端内容一致但点击仍为空，记录点击时间、编辑器日志中的文件地址及读取错误。分享日志前隐去主机名和个人目录，保留地址前缀及两次打开是否指向同一主机。
