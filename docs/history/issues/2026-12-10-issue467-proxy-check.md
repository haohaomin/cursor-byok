# Issue #467：插件代理不可用复核

GitHub Issue 仍为 OPEN。原报告称安装 V2EX 插件并打开 Clash 后，请求没有经过代理；没有插件标识、请求地址、代理方式或错误日志。

## 当前网络路径

BYOK SDK 插件的 `network.fetch` / `network.stream` 通过进程内 host bridge 转发到 Rust `HostContext`，再由 `NetworkClients::plugin_client` 建立 HTTP 客户端。默认代理方式使用系统代理；自定义方式使用应用保存的地址和凭据。代理配置变化后，缓存客户端会刷新，已发出的流保持运行。桌面设置将模式显示为“默认”或“自定义”。

```text
插件 SDK network.fetch / stream
  → JSON host_call
  → Rust HostContext
  → NetworkClients::plugin_client
  → 系统代理（默认）或保存的自定义代理
  → 插件目标地址
```

此路径适用于通过 BYOK SDK 发出请求的插件，不能推断名为 V2EX 的原插件一定使用了该接口。

## 当前代码验证

运行：

```sh
CARGO_TARGET_DIR=$REPO/target cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test network_proxy_refresh -- --nocapture
```

结果：2 项通过。`system_proxy_changes_refresh_all_client_roles` 使用隔离子进程、可控代理和本地 HTTP 服务，确认插件客户端从代理 A 切到代理 B，禁用代理后走直连，失效代理不会静默降级为直连；同时检查重定向行为和正在读取的流。`custom_proxy_refresh_preserves_auth_and_ignores_system_changes` 确认插件客户端遵循自定义代理、认证凭据及配置更新。

## 状态与边界

当前证据证明 BYOK 插件宿主的系统/自定义代理路由有回归覆盖，不证明原 V2EX 插件请求进入了此 host bridge，也没有实测作者的 Clash、插件版本或失败 URL。未改生产代码，未联系 Issue 作者，未推送、触发 CI 或发布。因此清单记为部分验证，原 Issue 仍未解决；继续取证需要原插件 ID、请求域名、应用代理模式和失败日志。
