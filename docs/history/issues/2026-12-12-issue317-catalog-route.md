# Issue #317：DeepSeek 模型目录与本地代理路由复核

2026-12-12，当前 HEAD `d5ddf37f`。GitHub Issue 仍 OPEN；正文称配置上游 DeepSeek 后打开 Cursor “没有一点反应”，一条评论称刷新模型仍无变化，另一条评论建议在 Cursor 配置中新增/选择模型和上游并刷新 IDE。原作者没有回复确认；正文截图没有请求日志、版本或连接状态。

## 当前服务端路径

```text
本地已配置模型
  → Store::cursor_model_catalog().published（默认选择为 All）
  → AvailableModels / GetUsableModels 处理器
  → 追加到 Cursor 返回目录；上游失败时返回本地目录

Cursor 请求 api2.cursor.sh/{模型目录 RPC}
  → 本地代理 should_route_cursor_request
  → 本地 Cursor 路由
```

当前源代码中 `handlers.rs` 注册 `AvailableModels` 和两种 `GetUsableModels` RPC；`model_catalog.rs` 从已发布目录构造模型并合并到上游响应，上游不可用时返回本地目录；`local_app/proxy.rs` 将这三个 RPC 判定为本地路径。迁移 `0017_add_model_channels.sql` 的初始目录选择为 `all`。

## 验证

- 新增本地代理路由断言，覆盖 `AvailableModels`、`AgentService/GetUsableModels` 和 `AiService/GetUsableModels`，确认 `POST api2.cursor.sh` 会进入本地路由：1 项通过。
- 现有 `channel_selection_filters_all_cursor_catalogs_and_defaults_but_keeps_aliases` 通过，验证 `All`、`None`、`Channel` 下 `AvailableModels` / `GetUsableModels` 与默认模型返回一致。
- `cargo fmt --all -- --check`、`git diff --check`、`cargo clippy --locked -p cursor-server --lib -- -D warnings` 通过。

这是服务端协议与本地代理路由证据，不是 Cursor UI 验收。没有在隔离 Cursor 配置中按评论新增/选择 DeepSeek 模型，也没有记录 Cursor 实际发出的 RPC、返回的模型目录或后续 Agent 请求；因此不能确认用户操作后是否恢复，也不能把问题归因于服务端。#317 保持未解决，后续需要原作者确认配置步骤及版本，并捕获模型目录请求与 Agent Run 的到达情况。本轮没有调用真实供应商、改动生产逻辑、推送、触发 Actions 或发布。

## 2026-12-14 目录查询挂起及损坏响应

在 [目录处理器](../../../server/src/cursor/services/model_catalog.rs)中复现两种会影响本地模型可见性的独立故障。本地 SQLite 中有一条模拟的 deepseek-chat 配置，官方服务使用回环 HTTP。第一次测试在客户端的 1 秒期限内没有拿到目录。第二次测试拿到带 HTML 类型的错误页面，页面后拼接了本地模型字节。

现有本地模型时，两种目录查询均从进入处理器开始计时，最多等待上游 5 秒。若客户端声明更短的 Connect 期限，等待时间为声明时限的 80%，上限仍为 5 秒。超时、非 200 状态或无法解析目录时返回已发布的本地目录。正常响应先校验再拼接原始字节，保留未知字段和信封格式。没有本地条目时不缩短官方请求的等待时间。

[回归测试](../../../server/src/cursor/services/model_catalog/channel_tests.rs)覆盖两种目录请求挂起、HTML 和截断数据、官方与本地合并、仅官方、未知字段、裸消息和带帧消息。目录专项 13 项通过，全工作区 Clippy 通过。若官方目录较慢，该次列表可能暂时只显示本地模型。原帖未提供客户端目录请求或日志，未验证真实 DeepSeek 服务。
