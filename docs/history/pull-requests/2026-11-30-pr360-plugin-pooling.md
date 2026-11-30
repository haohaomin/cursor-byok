# PR #360：插件 HTTP 连接复用

2026-11-30。来源 [上游 PR #360](https://github.com/leookun/cursor-byok/pull/360)，固定 head `efffe398157e3ea4bf9e3d1a0f62ee8b6811de5f`、base `31e9f5cbc98a7d28cffcb5efbb9323cd3e143354`；复核时 OPEN、非草稿、无 CI/reviews/comments。当前 fork 基线 `779ceec`。

## 结论与失败证据

仅独立实现连接复用。当前 fork 每次插件请求都构建 HTTP 客户端，新增回归观察到顺序请求的 TCP 对端端口不同；基线 1 passed / 1 failed。修复后两项均通过，同一连接上的 Authorization 分别为 first、second、无凭据，没有沿用上一请求的凭据。

原候选只比较数据库中的代理设置，不能检测默认模式下的环境代理变化。抽取精确 cache/builder 方法，使用恒定的持久化设置替身和真实 loopback HTTP，在隔离进程中将环境代理 A 改为 B；等待 2100ms 后仍走 A，0 passed / 1 failed。这不是完整上游宿主或真实数据库验收；[隔离 harness](2026-11-30-pr360-plugin-pooling-candidate-regression.rs) 和 [证据](2026-11-30-pr360-plugin-pooling-evidence.json)记录抽取方法哈希与失败日志哈希。

## 实现与所有权

```text
server/src/
├── app.rs                    # 创建共享 NetworkClients，交给控制服务和插件注册表
├── network.rs                # 增加插件客户端角色；统一连接缓存、代理变化检测和失效
└── plugin/
    ├── registry.rs           # 把同一连接管理器传给各插件 Worker
    ├── worker.rs             # 每次校验 URL/域名权限，再附加本次请求的凭据、记录器和取消令牌
    └── worker/network_tests.rs # 真实 loopback TCP 复用、凭据隔离和权限回归
server/tests/
└── network_proxy_refresh.rs  # 全部客户端角色的代理更新、旧流完成、失败及重定向契约
```

```text
插件调用 → Worker 校验 HTTPS/允许域名 → NetworkClients 获取插件客户端
  → 本次请求 headers/body → 请求/流式响应 → 原有记录与取消处理
设置保存 → SQLite → ControlService.invalidate → 下一请求创建新客户端
环境代理变化 → 下次获取时按既有 2 秒检查间隔检测 → 下一请求走新代理
旧请求持有的 client/response → 继续接收直至完成，不被缓存替换中断
```

不新增持久化表，不移动或删除现有模块；删除 Worker 逐请求构建客户端的路径。保留 HTTP/1.1、30 秒连接超时、fetch 的 60 秒总超时、禁止重定向、逐请求域名白名单及现有流式响应限制。未引入上游 OAuth 重试、回调 state 例外、新供应商或更新地址/签名变更。

## 验证

- 插件专项 **72 passed / 0 failed / 0 ignored**，包含 Deno Worker 和两项新增宿主回归。
- 代理集成测试 **2 passed**：覆盖插件角色、环境代理和 NO_PROXY、自定义地址/凭据、即时缓存失效、设置读取失败、死代理不直连、302 不跳转、切换代理期间旧响应完成。
- 网络专项 **9 passed**，包括 Cursor HTTP/2、HTTP/1.1 和双向流取消。
- 工作区全部目标 Clippy `-D warnings`、Rust 格式和 diff 检查通过。
- 本轮没有再运行本地完整工作区；完整工作区与跨平台结果以本次 PR CI 为准，不沿用上一个版本的数字。

连接测试通过正式 Worker 生成请求，再仅将传输目标改为 loopback HTTP，避免安装测试根证书。它验证客户端复用和请求边界，不是供应商 HTTPS、真实 OAuth、原生 Cursor UI 或性能基准验收。没有修改宿主系统代理、正式凭据或安装应用。

候选 harness 可复制为独立 crate 的 `src/lib.rs`，edition 2021，依赖 axum 0.8、tokio 1（full）、reqwest 0.12（default-features=false，native-tls-alpn/system-proxy/socks），运行 `cargo test --offline --lib -- --nocapture`；预期唯一测试失败并显示 A/B 路由差异。

交付状态：[PR #84](https://github.com/haohaomin/cursor-byok/pull/84) 已合入 `aa1b6ea`；最终 head `9386d92` 的分支/PR CI、Codex 审查及主线 CI 通过，Sourcery 因额度跳过。PR 与主线日志均确认 Linux 工作区 779 passed / 31 ignored，三平台插件专项各 72 passed；重叠结果不累加。v1.2.30 已发布，20 项资产、7 份签名和三个更新清单已完整核验，见 [发布证据](../releases/2026-11-30-v1.2.30-evidence.json)。上游 #360 整包仍不采用；[此前范围审查](2026-11-30-pr360-scope-audit.md)保持有效。
