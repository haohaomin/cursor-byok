# PR #193：独立 MCP 网关

日期：2026-12-05。来源 [leookun/cursor-byok#193](https://github.com/leookun/cursor-byok/pull/193)，固定 head `3e5e035043bb8b04393c10a8f93ad82e687214cf`，作者 drvcode-code。

采用多后端聚合与两个元工具的产品目标，按当前 Rust/React 架构独立实现。原 Go/Vue 补丁不直接合并，原来源保护问题的真实 HTTP 失败基线见[采用前复核](2026-12-05-pr193-mcp-audit.md)。

## 结构与生命周期

```text
server/src/
├── mcp/
│   ├── http.rs                  # 真实回环地址、来源校验、网关鉴权、请求准入
│   ├── handler.rs               # list-all-tools / call-tool 路由与目录聚合
│   ├── backend.rs               # SDK 客户端、分页、限额、取消与连接释放
│   └── mod.rs                   # 网关共享存储与并发所有权
├── control/mcp.rs               # 设置、连接测试、显式配置导出
├── store/settings/mcp.rs        # 原子配置快照与凭据保留规则
└── app.rs                       # 仅把网关挂到实际回环监听
apps/desktop/src/features/mcp/
├── useMcpGateway.ts             # 设置快照和异步管理操作
├── McpGatewayPage.tsx           # 后端列表、启停、配置导出与密钥重置
├── BackendEditor.tsx            # 后端输入与连接测试
└── McpGateway.module.scss       # 复用桌面主题的布局样式
```

```text
管理 UI → 同源管理 HTTP → SQLite service_settings 原子快照
客户端 → Host/Origin → 网关密钥 → 请求/会话准入
  → 两个元工具 → 读取当前启用配置 → 精确选择 serverName
  → 后端操作准入 → 独立 SDK 客户端（后端凭据 + 出站代理）
  → 初始化/发现 → 有界分页或单次调用 → 保留结果语义 → 客户端
  → 正常完成/取消/超时 → 关闭后端连接、释放并发许可
```

沿用已有 `service_settings` JSON 存储，不修改历史迁移。普通设置响应不返回任何密钥；导出响应显式禁止缓存。保留用户手工管理 Cursor 配置的边界，不覆盖全局配置或推断远程主目录。

## 协议依据与验证

使用[官方 Rust SDK](https://github.com/modelcontextprotocol/rust-sdk) `rmcp 3.12.1`；依赖版本及校验和写入 Cargo.lock。使用 SDK 的来源保护、请求体限额、响应解析前限额、生命周期协商和取消机制。SDK 依赖 reqwest 0.13，独立 MCP HTTP 客户端复用本项目的代理设置；不强制升级现有 reqwest 0.12 调用路径。

当前已通过 8 项真实回环 HTTP 测试：

- 网关鉴权、外部 Host/Origin、重复授权头及配置导出来源限制。
- 两个需要后端凭据的服务、相同工具名、两页目录与精确路由；保留 `isError`、`structuredContent`。
- 循环游标错误与正常后端结果并存。
- 原子保存、普通响应隐藏凭据、改址时防止隐式携带旧凭据、网关密钥轮换。
- 客户端取消向后端传递，不重跑，随后同一客户端仍可调用。
- 超大后端结果被拒绝，连接测试不执行工具。
- 2026-07-28 发现与已有初始化流程、网关自循环阻止。
- 入站请求体限额、禁用后立即拒绝、数据库重开持久化和大小写重复名称拒绝。

全工作区首次完整复测：63 个 suite、1036 passed、0 failed、51 ignored（当时包含前七项 MCP 测试）。随后补齐第八项测试并复测；Rust Clippy、前端完整检查、macOS 桌面调试构建通过。桌面首次调用漏传本机 SQLx 宏覆盖参数，修正命令后构建成功，没有为环境问题修改生产逻辑。

浏览器使用真实 React 页面和合成管理响应，添加/测试、凭据省略、保存失败草稿、明确清除凭据、导出、密钥重置、删除、中英文 820×558 布局共八组流程通过。早期自动化执行因勾选遮罩和同 URL 未刷新而中断，修正操作方式并重新运行全部场景通过；截图已人工查看。

最终跨平台 CI、合并和发布仍待完成。

**真实 Cursor、真实用户后端和端口转发未验收。** 测试服务为本地合成 MCP 后端，浏览器页面的管理响应为 fixture；没有修改正式 Cursor、没有使用付费账号，没有执行 #155 的 20 分钟任务。

[使用说明](../../mcp-gateway.md) · [结构化证据](2026-12-05-pr193-mcp-gateway-evidence.json)。
