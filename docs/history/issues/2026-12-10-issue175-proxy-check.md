# Issue #175：SSH Remote MCP 的 HTTP 代理错误

2026-12-10 复核原帖与全部四条评论，并检查当前 fork 的 Cursor 接管与 MCP 后端实现。**故障证据比旧清单更具体，但本地没有可复现该 Cursor Remote SSH 流程的客户端，未修改生产代码，Issue 仍未解决。**

## 原始证据

Issue [#175](https://github.com/leookun/cursor-byok/issues/175) 配置 Streamable HTTP MCP（示例为 `https://mcp.deepwiki.com/mcp`）后，Cursor 读不到工具；作者怀疑与代理有关。首条补充评论提供完整关键错误：

```text
MCP HTTP exchange failed
... falling back to SSE: fetch failed
connect ECONNREFUSED 127.0.0.1:18080
```

作者确认移除 Cursor 的 `http.proxy` 和 `http.proxyKerberosServicePrincipal` 后 MCP 恢复，但 BYOK 模型随之不可用。之后作者称 Remote SSH 下能改成 stdio 的 MCP 已切换到 stdio，stdio 工作正常。由此可以确认症状与 Remote SSH 中 HTTP MCP 的代理连接有关；日志本身还不能证明失败请求由哪个 Cursor 进程发出，也不能证明拒绝连接的 `127.0.0.1` 属于远端主机还是本机。

## 当前代码边界

```text
本机 Cursor 设置
  └── server/src/local_app/settings.rs
      写入 http.proxy、http.proxyKerberosServicePrincipal、http.proxySupport

本机 BYOK 管理的 MCP 后端
  └── server/src/mcp/backend.rs
      由应用内 reqwest 客户端访问 Streamable HTTP 后端，并按配置应用出站代理

Cursor Remote SSH 扩展宿主中的原生 HTTP MCP
  └── 不经过上述 BYOK MCP backend 客户端
      原帖的 127.0.0.1:18080 拒绝连接属于此链路的候选故障点，当前无进程级证据
```

因此，`server/tests/mcp_gateway.rs` 对 BYOK 管理的 MCP 网关通过的结果不能覆盖原帖中的 Cursor 原生 HTTP MCP。当前没有证据支持在 `server/src/mcp/backend.rs` 加兼容逻辑；盲目绕开或清除 `http.proxy` 还会让 BYOK 模型请求失效。

## 复现缺口与下一步

- 原帖没有 Cursor/BYOK 版本、目标 SSH 主机信息、远端扩展宿主日志上下文，或 `18080` 的监听/转发状态。
- [VS Code 远程故障排查文档](https://code.visualstudio.com/docs/remote/troubleshooting)说明远程扩展宿主无法访问仅在本机可用的网络设备；远程扩展若继承了无效的本机代理，应在 Remote 设置关闭 `http.useLocalProxyConfiguration`，并为远端单独配置 `http.proxy` 或远程服务器进程的代理环境。结合本项目将 Agent 模型请求路由至本机 Cursor 的 `cursorAgentHost.remoteInferenceRoute=always`，候选验证组合是：保留本机 BYOK 代理，远程设置关闭本地代理配置，远端仅在需要时设置远端可达代理。
- 尚需在 Cursor Remote SSH 中保持 BYOK 模型可用，配置只读 HTTP MCP，并记录本机与远端的代理设置、`18080` 监听地址及 Cursor MCP 日志。只有实测确认该设置组合后，才能将 #175 标为已解决；官方文档是网络边界依据，不是本问题的实测结果。
- 如果配置后仍失败，再按日志确认哪个网络命名空间访问 loopback，并验证对应端口转发/主机路由或精确绕过范围；目前没有依据修改 `server/src/mcp/backend.rs`。

本轮只读 GitHub 和本地源码及官方远程文档；未连接 SSH 主机运行 Cursor、未改用户设置、未发送 Issue 评论、未触发 CI 或发布。

## 2026-12-14 应用内指南跟进

应用内 `CursorRemoteGuide` 现在在 Agent 路由说明之外，补充远程 HTTP MCP/扩展连接 `127.0.0.1` 失败时可选的 `http.useLocalProxyConfiguration=false` 设置；同时明确该设置只影响远程窗口，若远端仍需出站代理，应单独配置远端可达地址。中文、英文、葡萄牙文和俄文目录已更新。

验证：桌面 `npm run check` 通过（33 项测试、TypeScript、Node 类型检查、Vite 构建）；`npm run tauri:build -- --debug --no-bundle` 首次因 SQLx dylib 符号剥离报错，补充 `--config 'profile.dev.package.sqlx-macros.strip="none"'` 后构建通过。该改动完善使用说明，不构成 Cursor Remote SSH/MCP 实机验收；#175 仍未解决。未推送、触发 Actions 或发布。

## 2026-12-11 文档跟进

官方 VS Code Remote 故障排查页仍明确建议在 Remote 设置关闭 `http.useLocalProxyConfiguration`，并在需要时单独配置远端代理。已将该设置与 `cursorAgentHost.remoteInferenceRoute=always` 一并加入 [Remote SSH 指南](../../remote-ssh.md) 的远程 `settings.json` 示例，帮助保留本地 BYOK 路由同时避免远端原生扩展继承不可达的本机代理。此文档跟进不构成 Cursor Remote SSH/MCP 实机验收；#175 保持未解决，仍需用原场景验证。
