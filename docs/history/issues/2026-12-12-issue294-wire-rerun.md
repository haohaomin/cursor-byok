# #294：Anthropic HTTP 请求中的历史图片过滤复核

2026-12-12，基线 `bfeec064`。原问题描述 DeepSeek-v4-flash 的 Anthropic 文本模型在粘贴图片后，每轮回放均提示无法读取图片。当前模型级 `strip_images` 路径已有单元/配置测试；本轮增加实际 HTTP/SSE 序列化验证，仍不使用真实 Cursor 或供应商。

## 验证路径

```text
模型配置 strip_images=true
  → ProviderRouter 解析模型设置
  → 对旧回合投影历史应用图片过滤
  → Anthropic provider 序列化 HTTP 请求
  → 隔离 Axum endpoint 捕获 JSON body
```

新测试提供两条 provider-visible 消息：旧回合含 `OLD_TURN_TEXT` 与图片字节，当前回合含 `CURRENT_TURN_TEXT`。隔离 Anthropic 端点收到实际请求后断言两个文本均保留，图片字段和标记图片字节均未进入请求。

- 新增 `text_only_anthropic_requests_strip_images_from_replayed_history`：通过。
- 完整 `model_connectivity`：**4 项通过、0 失败**。
- `cargo clippy --locked -p cursor-server --test model_connectivity -- -D warnings`、格式和差异空白检查通过。

该测试证明当前服务端在 Anthropic HTTP 边界过滤历史图片并保留文本；没有验证 Cursor 设置 UI、真实 DeepSeek-v4-flash、供应商对多轮请求的语义或原作者环境。没有生产代码改动。#294 保持部分完成，真实客户端/供应商仍待验；未推送、触发 Actions 或发布。
