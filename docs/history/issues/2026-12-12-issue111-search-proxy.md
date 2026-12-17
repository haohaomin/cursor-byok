# Issue #111：WebSearch 代理路径核查

2026-12-12，当前 checkout `a77340b4`。上游 [#111](https://github.com/leookun/cursor-byok/issues/111) 仍 OPEN，正文只有截图；维护者说明“需要开启代理，访问不到 duckduckgo 可能会这样”，后续评论询问自定义二级代理。没有 WebSearch 工具参数、请求 URL、HTTP 状态、响应正文或客户端/代理日志。

## 当前源码路径

```text
server/src/cursor/conversation/runtime.rs
  └─ ToolDispatcher::with_results(store, web_cache)
      └─ WebSearch::managed(store)
          └─ crate::network::client(store)
              └─ persisted outbound_proxy → reqwest proxy client
```

运行中的会话使用 `ToolDispatcher::with_results`，因此 WebSearch 会从 Store 读取持久化代理设置。`server/src/search/federation.rs` 中的 `WebSearch::built_in` / `with_engines` 使用无 Store 的 reqwest 默认客户端，仍可能使用系统代理，不能称为强制直连；当前生产会话没有调用该构造路径。managed 搜索每次通过 `network::client(store)` 新建客户端，此处不经过全局客户端缓存；自定义代理配置对本机回环地址保留 no-proxy 规则。

## 验证

- `cargo test -p cursor-server search:: --lib -- --nocapture`：26 项通过，0 失败。
- `cargo test -p cursor-server network:: --lib -- --nocapture`：14 项通过，0 失败；包含自定义 HTTP 代理、认证 WebSocket、代理切换和回环 no-proxy。
- `server/src/search/catalog.rs` 的 DuckDuckGo 只是多引擎之一；单个引擎失败会记录并继续合并其他结果，全部无结果时返回失败列表。

managed 调用链由源码核对确认；上述测试分别验证搜索聚合和网络代理行为，没有直接覆盖 managed WebSearch 通过代理发起搜索的完整 HTTP 链路，也没有访问真实 DuckDuckGo，也没有原作者的 Cursor/BYOK 版本、搜索参数、脱敏请求及失败返回。因此不能判断原截图是未开启代理、代理不可达、DuckDuckGo 被阻断、解析器变化还是客户端展示问题。

## 结论

Issue 保持未解决（D / 待补信息）。下一次可判别复现至少需要：Cursor/BYOK 版本、完整搜索参数、是否走 Remote/本地会话、代理模式与可达性、各引擎 HTTP 状态/错误以及最终 WebSearch 返回。当前没有安全的独立生产修复；本轮仅更新证据，不推送、不触发 Actions、不发布。
