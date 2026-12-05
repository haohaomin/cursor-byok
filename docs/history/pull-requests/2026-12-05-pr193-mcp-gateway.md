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
│   ├── diagnostics.rs           # 安全的故障类别，丢弃后端正文和凭据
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

初版通过 8 项真实回环 HTTP 测试，PR #125 审查后扩展至 15 项（端口 80 使用注入监听地址的路由测试，其他场景使用真实回环 HTTP）：

- 网关鉴权、外部 Host/Origin、重复授权头及配置导出来源限制。
- 两个需要后端凭据的服务、相同工具名、两页目录与精确路由；保留 `isError`、`structuredContent`。
- 循环游标错误与正常后端结果并存。
- 原子保存、普通响应隐藏凭据、改址时防止隐式携带旧凭据、网关密钥轮换。
- 客户端取消向后端传递，不重跑，随后同一客户端仍可调用。
- 超大后端结果被拒绝，连接测试不执行工具。
- 2026-07-28 发现与已有初始化流程、网关自循环阻止。
- 入站请求体限额、禁用后立即拒绝、数据库重开持久化和大小写重复名称拒绝。
- 远程 HTTP 拒绝；端口 80 省略默认端口、同源管理通过，其他本地来源仍被拒绝。
- 两个数据库连接并发保存与旧快照拒绝；重复密钥轮换不撤销已导出的新密钥。
- 保存和测试入口拒绝监听器别名；认证错误返回 HTTP 状态且不泄露后端凭据或地址。
- 初始化/目录/调用阶段取消，以及真实 30 秒目录超时，均验证后端会话 DELETE；工具取消不重跑。

审查修订后，全工作区 `--all-targets` 复测为 60 个 suite、1045 passed、0 failed、51 ignored，包含 15 项网关回归和诊断脱敏单测；Rust Clippy 与前端完整检查通过。macOS 桌面调试构建通过。首次实现的完整工作区曾通过 1036 项；桌面初次调用漏传本机 SQLx 宏覆盖参数，修正命令后构建成功，没有为环境问题修改生产逻辑。CI 已加入 Windows/macOS 原生 MCP 回归；工作流语法检查与 24 项发布脚本测试通过。

浏览器使用真实 React 页面和合成管理响应，添加/测试完整载荷、凭据省略、保存失败草稿、旧快照冲突与刷新、明确清除凭据、导出、密钥重置更新显示、导出失败无法复制旧密钥、删除、中英文 820×558 布局共十组流程通过；截图已人工查看。

## PR #125 首轮审查处理

审查绑定初版提交 `86f6843c142f09116abf1f7ecfb21d9254c4fb75`。13 条意见逐项复核，未发布评论。

| 审查主题 | 处理与证据 |
| --- | --- |
| 远程 HTTP 明文传输 | 先复现管理测试返回 200，再要求非回环后端 HTTPS；回归返回 400。 |
| 网关使用自身作为后端 | 保存、测试及连接前统一检查端口和地址；匹配端口的域名会做有界 DNS 检查，拒绝回环解析。覆盖 localhost、尾点、IPv4 短写、IPv6 和映射 IPv4。 |
| 旧快照覆盖配置、重复轮换（2 条） | SQLite `BEGIN IMMEDIATE` 内比较 revision，成功后生成新 revision；旧页面或重复请求拒绝，保留其他客户端的后端与凭据。 |
| 不同桌面来源遭拒 | 不适用于当前架构：`desktop.rs` 使用 Rust 动态端口的外部 URL，开发模式也由 Rust 反向代理 Vite，API 是同源相对路径。保留严格边界；增加同源成功/不同本地端口拒绝回归。 |
| 默认 HTTP 端口 80 | 规范化 Host/Origin，路由与 SDK 初始化均接受省略 `:80`。 |
| 轮换后旧配置仍可复制 | 原页面已在打开确认框前清空配置；追加导出开始清空，并验证轮换成功、后续导出失败时旧密钥不可复制。 |
| 取消后会话残留 | SDK DropGuard 会异步删会话，但更严格探针发现删除可能先于工具取消；改用 SDK RequestHandle，等待取消通知后关闭，并由独立操作任务持有清理生命周期。三个阶段取消和目录超时均验证 DELETE，调用阶段还验证工具停止。 |
| 后端故障缺少诊断 | 新增独立诊断模块，只记录后端名称、操作和类型/状态；不记录 SDK 原始正文、URL 或凭据。认证真实 HTTP 与恶意正文单测覆盖。 |
| 重复 Authorization 测试 | 改为两个都有效的值，仍必须拒绝。 |
| 轮换配置测试 | fixture 每次轮换返回新密钥，断言对话框同步更新，并覆盖导出失败。 |
| 连接测试输入 | fixture 校验完整名称、URL、令牌与启用状态，浏览器也检查实际发送载荷。 |
| 聚合目录检查 | 同时核对两个后端的名称与两页工具名，补验空工具结果。 |

初版 Windows PR CI 中两项既有插件测试因 `plugin definition evaluation timed out` 失败，同一提交的 push CI 完整通过；最终修订 `cde2b39b` 的分支和 PR CI 均在 Linux、Windows、macOS 和前端完整通过，Docker 构建与容器验收通过。Windows/macOS 各 15 项 MCP 回归通过；Linux 工作区 60 个 suite、1043 passed、0 failed、51 ignored，插件专项 Linux/macOS 120 项、Windows 119 项通过。最终 Sourcery 检查成功，13 个讨论均已处理，无公开评论。

PR #125 已于 2026-12-05 合入，合并提交 `99e4d7d911acc591791a416bdd56115bd70852c2` 的文件树与已测试 head 一致。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47492662051)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47494463102)全部成功，已随 [v1.2.62](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.62) 发布。版本提交 `386da66b712f5e2a62d7844ad41aa5351c9cc5c8` 仅修改五个版本文件；20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单均已下载核验，正常发布且核验时为 Latest。未安装或执行下载包。[发布证据](../releases/2026-12-05-v1.2.62-evidence.json)。

**真实 Cursor、真实用户后端和端口转发未验收。** 测试服务为本地合成 MCP 后端，浏览器页面的管理响应为 fixture；没有修改正式 Cursor、没有使用付费账号，没有执行 #155 的 20 分钟任务。

[使用说明](../../mcp-gateway.md) · [结构化证据](2026-12-05-pr193-mcp-gateway-evidence.json)。
