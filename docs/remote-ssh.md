# 在 Remote SSH 和 WSL 中使用 BYOK Agent

## WSL 项目

如果 Windows 本地可以回复，打开 WSL 项目却一直重连，先区分模型请求和文件操作。WSL 2 使用 NAT 时，发行版中的 `127.0.0.1` 指向 WSL 自己，Windows 上只监听回环地址的 BYOK 服务可能无法从 WSL 直接访问。

1. 在 Windows 本地窗口选择 BYOK 模型，发一条短消息并记下时间。
2. 在 WSL 窗口打开编辑器设置，选择当前发行版的远程设置。记下 `cursorAgentHost.remoteInferenceRoute` 的原值，改为 `always`，执行 `Developer: Reload Window`。恢复原值后也要重载。
3. 新建 Agent 对话，用同一模型和模式发消息。请它读取一个 WSL 临时文件，再用 `pwd` 确认工作目录。模型请求经本机 Cursor 发出，文件与终端操作留在 WSL。

按发送时间查看 Windows 上的 BYOK 调用记录。没有记录时，检查 Agent Host 日志中的 `AgentService remote egress` 和具体连接错误。有记录时，核对模型和上游响应。Private Inference 远程环境会忽略该选项。这项设置针对 Agent 请求，远程扩展与 MCP 的连接需单独排查。

[Windows 11 与 Ubuntu 22.04 实测](issues.md#上游问题复测)中，Windows 能访问临时服务，WSL 2 的 NAT 网络访问同一回环地址时连接被拒。将模型请求交给 Windows 上的 BYOK、在 WSL 执行 Read 和 Shell 后，四组协议回放均通过。客户端和模型由测试程序模拟，尚未在原生 WSL 窗口完成对话。[Cursor 社区示例](https://forum.cursor.com/t/wsl-workspaces-fail-with-getaddrinfo-ebusy-while-local-windows-workspaces-work/174072)中的 DNS 错误需要单独排查。

模型列表加载成功只说明目录可读。对照本机调用记录和 Agent Host 日志，确认出错时是否收到 `BidiAppend` 与 `RunSSE`，或单独的 `Run`。若日志提到 `NetworkService/IsConnected` 解析失败，即使 HTTP 状态为 200 也请保留错误类型和版本号。[连接探测复测](issues.md#剩余问题复测)记录了这一独立缺陷。分享排查结果时请去掉认证头、密钥、个人路径和对话内容。

### Windows 共享路径下的 Git 检索

如果从 Windows 打开 `\\wsl.localhost\Ubuntu-22.04\…` 下的仓库，Semble 搜索报 `dubious ownership` 或 `Git refused to evaluate ignore rules because of repository ownership`，说明 Windows 侧的 Git 无法判断这份仓库的排除规则。采集会在请求源码正文前停止。

在对应的 WSL 发行版里重新打开同一个项目，确认终端里的 `pwd` 指向 Linux 项目目录，再重试搜索。[Windows 与 WSL 的检索对照](issues.md#windows-11-与-wsl-2)使用了同一份嵌套仓库，未修改 Git 全局信任配置。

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

如果同时遇到上述两类问题，可在该主机的远程 `settings.json` 中合入以下两项，保留其他设置。仅 Agent 重连时先只改第一项。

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

**远程 Semble 采集随 v1.1.0 发布，独立终端审批卡片已随 v1.2.1 发布。** 采集、忽略规则、分页、大目录、相关查询及取消已通过 [SSH 实测](history/issues/2026-10-27-issue469-paging-live.md)。Cursor 3.27.22 的 SSH 窗口曾在用户操作前返回 `Review cancelled or failed`。[PR #13](https://github.com/haohaomin/cursor-byok/pull/13) 将采集审批放在单独的终端卡片上。更新后仍需在同一 SSH 环境验证窗口交互。

当终端策略要求逐次审批时，一次搜索可能需要多次确认。首次列出目录，随后按需读取允许搜索的文件。若拒绝任一步，本次搜索停止。官方 CLI 已在本机验证逐步批准、拒绝和等待审批，详见[终端卡片区分用户拒绝与启动失败的复测结果](issues.md#剩余问题复测)。

[Windows 11 官方 CLI 经手动 SSH 转发连接 macOS BYOK](history/issues/2027-01-01-issue469-fix.md#windows-工作区的跨主机审批)时，逐步批准、拒绝、取消和大文件翻页后均能继续追问。取消后 CLI 会断开旧连接，服务端发出的终端卡片完成事件可能无法送达。原生 Remote SSH 窗口的自动路由和审批显示仍待复测。

如果采集以 127 退出并提示缺少 Python，请检查**工作区所在主机**的终端环境。开发版在 Linux、macOS 和 WSL 中按 PATH 的绝对目录顺序查找 `python3`、`python` 和带数字版本号的命令（如 `python3.15`）。首次通过 Python 3.9 及以上版本检查的解释器负责本次采集。[版本与审批对照](history/issues/2027-01-01-issue469-fix.md#工作区的-python-命令)

MCP、Skills、Tab、提交信息和其他模型协议尚未完成本轮远程验收，不能据此宣称所有远程能力均已支持。

桌面端可从 **Cursor → 更多 → SSH / WSL 指南** 查看步骤。“复制 Agent 路由配置”只复制第一项，保留当前 MCP 和扩展代理配置。

### 区分 MCP 连接失败和证书错误

在出错窗口执行 `Developer: Show Running Extensions`，确认 MCP 扩展所在的主机。打开“输出”，选择对应 MCP 服务的日志，查看本次重新连接后的完整错误。单独一行 `fetch failed` 无法确定原因。

| 本次连接的证据 | 下一步 |
| --- | --- |
| `ECONNREFUSED 127.0.0.1:端口`，或代理日志显示连不到下一跳 | 在扩展所在主机核对端口和生效的代理。若指向了另一台机器的回环地址，按上面的步骤修改远程配置。 |
| 已连通代理，后续出现 `DEPTH_ZERO_SELF_SIGNED_CERT` 等证书错误 | 核对目标域名、证书链和扩展所在主机的信任设置。请保留证书校验。 |
| 状态行包含 `connected: false`，同时显示 `statusType: connected` | 以本次是否成功初始化、刷新工具列表和调用工具为准。重连前已有的缓存无法证明本次连接成功。 |

[Cursor 3.34.8 本机复测](issues.md#剩余问题复测)使用内置 MCP 扩展测试了 HTTP 和 HTTPS。BYOK 代理可达且测试证书受信任时能刷新工具列表。

[Windows 11 的 Cursor 内置扩展经 SSH 转发复测](issues.md#windows-11-与-wsl-2)时，显式代理端口失效后，修改 Agent 路由或关闭本地代理配置都未能恢复连接。代理端口恢复后，扩展重新生成了工具列表，随附 SDK 也能调用测试工具。这次使用手动转发和模拟 MCP 服务，原生 Remote SSH 窗口仍待验证。

## User 技能打开后为空

在 Remote SSH 窗口中，Customize → Skills 的 **User** 分组无法单独说明文件在哪台机器上。Cursor 3.34.8 和 [3.36.4 的隔离对照](history/issues/2027-01-01-issue415-check.md)显示，点击工作区外的技能时，编辑器可能把相同的绝对路径交给首个工作区目录所在的远程主机。

[Cursor 3.37.9 的编辑器对照](history/issues/2027-01-01-issue415-check.md#同一路径的空文件与缺失文件)中，本机文件有正文，模拟远端的同路径文件为 0 字节，点击后显示空白。模拟远端缺少该文件时，编辑器报告文件不存在。排查时请把“文件存在但为空”和“打开失败”分开记录。

1. 保留空白标签页，避免保存或覆盖文件。记录当前窗口连接的主机、Cursor 版本和标签页的完整路径。留意用户目录和项目目录下是否有同名技能。
2. 分别在普通本地窗口和已连接目标主机的 SSH 窗口，通过文件菜单打开同一路径的 `SKILL.md`。如果提示文件不存在，取消创建。对比两端的文件大小和内容。
3. 如果两端内容不同，直接在含有正确文件的窗口打开它。若两端内容一致但点击仍为空，记录点击时间、编辑器日志中的文件地址及读取错误。分享日志前隐去主机名和个人目录，保留地址前缀及两次打开是否指向同一主机。

[本机窗口复测](issues.md#剩余问题复测)发现两个容易混淆的情况。用户和项目的技能文件夹同名时，列表里可能只有用户目录那一项。列表载入后再清空文件，旧描述仍可能可见，而编辑器会显示当前的空文件。单凭列表描述或 AI 的读取结果无法确认点击时的文件内容。尚未在原帖的 SSH 窗口复现。
