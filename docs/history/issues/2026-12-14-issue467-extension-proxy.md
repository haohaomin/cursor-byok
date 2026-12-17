# #467 编辑器扩展未经过系统代理

2026-12-14，`codex/issue318-status`，基线 `111231ca`。本地已复现并修复编辑器扩展经接管端口访问外部站点时绕过系统代理的问题。[原报告](https://github.com/leookun/cursor-byok/issues/467)提到 V2EX 插件报错，Clash 看不到请求。缺少插件 ID、版本、目标 URL 和对应日志，尚不能确定原请求是否使用该端口。

## 复现和修复

接管开启后，Cursor 的 `http.proxy` 指向本地监听端口。修复前，非 Cursor 域名的 CONNECT 交给 Hudsucker，后者直接连接目标。隔离子进程将 `HTTPS_PROXY` 设为本机模拟代理，清空 `NO_PROXY`，向接管端口发送 `CONNECT extension.invalid:443`。修复前模拟代理等待两秒仍未收到 CONNECT，同组其余五项通过。修复后模拟代理收到原域名及端口，测试客户端只信任模拟目标的临时证书，也能完成 TLS 握手和双向收发。

```text
Cursor 编辑器 → 本地接管端口
├── Cursor 域名 → 保留原有拦截、后端路由和 Tab Direct 行为
└── 其他域名的 CONNECT 或普通 HTTP → 每次重新匹配系统代理
    ├── 回环目标、NO_PROXY 或未匹配代理 → 沿用直连
    └── 匹配代理 → 通过该代理转发，不读取模型供应商代理或凭据
        ├── CONNECT → 隧道建立后返回成功，扩展与目标自行协商 TLS
        ├── HTTP → HTTP 代理接收完整 URL，SOCKS 后的目标接收路径和查询
        └── 代理指向本地接管端口或建立失败 → 502，建立超时 30 秒 → 504
```

系统代理由 A 切换到 B 后，新请求使用 B，已有隧道留在 A，停止接管会关闭两条隧道。转发时移除编辑器发给接管端口的代理认证信息。上游只使用自己的代理凭据，拒绝连接后不尝试直连。使用现有依赖中的 hyper-util 系统匹配器及 HTTP、SOCKS 连接器。代理本身使用 HTTPS 时由系统 TLS 栈校验其证书。

```text
server/
├── src/local_app/
│   ├── proxy.rs                  # 区分 Cursor 路由与扩展流量，管理接管生命周期
│   ├── proxy/extensions.rs       # 匹配系统代理，建立隧道或转发 HTTP
│   └── proxy/extension_tests.rs  # 通过真实接管监听端口和本机模拟代理验证转发
├── src/network.rs                # 共享回环目标判断，自定义代理配置保持原逻辑
└── tests/network_proxy_refresh.rs # 单独验证 BYOK 插件客户端
```

## 验证范围

```sh
cargo test --locked --offline -p cursor-server --lib local_app::proxy::
cargo test --locked --offline -p cursor-server --test network_proxy_refresh
```

- 接管代理 11 项通过，含新增 6 项。覆盖 TLS 透传、代理切换与关闭、回环和 `NO_PROXY` 例外、代理自指、407 和连接拒绝、HTTP 认证隔离、101 升级双向传输、SOCKS5h 远端域名及默认端口。原 Cursor HTTP/2 双向流继续通过。
- BYOK 插件客户端 3 项通过，含新增 1 项。对 `https://plugin.invalid/probe` 发起请求，模拟系统代理收到 CONNECT 后主动拒绝，客户端报告失败。该项只验证目标与代理选择。原有系统和自定义代理切换、认证、在途流测试继续通过。参见[前次 SDK 复核](2026-12-10-issue467-proxy-check.md)。

接管代理 11 项另重复 5 轮全部通过。父测试进程设置不可用的 HTTP 和 HTTPS 代理，Cursor 双向流仍正常。扩展测试子进程各自指定本机模拟代理。全工作区离线回归包含默认忽略用例，64 个目标共 1,424 项通过，0 失败、0 忽略。逐项对照保留原 1,417 项，新增上述 7 项。严格 Clippy、格式及空白检查通过。

以上为本机隔离验证。未安装原插件，未修改真实 Cursor 设置、系统代理或系统证书。未验证直接自行联网的扩展、PAC、真实 Clash 或原作者环境。保留原帖待验标记，未提交、推送或发布。
