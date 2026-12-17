# #121 官方任务与本地模型组并行

[#121](https://github.com/leookun/cursor-byok/issues/121) 希望一个窗口的官方请求执行期间，另一窗口能独立使用 BYOK。此前的[混合名单测试](2026-12-04-issue478-model-review-check.md)覆盖了模型上下文，未经过 HTTP 首包选路。本轮已在开发版修正两个可复现的缺口。

```text
server/src/
├── cursor/protocol/proto.rs     # 首选 RequestedModel 的非空 ID，再取 ModelDetails 的非空 ID
├── api/cursor/bidi.rs           # 解码 Agent 请求并按相同规则取得 ID
├── api/cursor/handlers.rs       # 按请求选择本地执行或官方转发
├── cursor/compile/model.rs      # 以选中的 ID 和原请求参数构造模型
├── cursor/compile/run.rs        # 按有效父模型 ID 保存继承选项
└── alias/lifecycle_tests/bidi.rs # 在回环地址并行运行模拟官方与模型组请求
```

1. 旧代码将模型组列入目录，分流时只识别插件和数据库中的单个 API 模型。组 ID 被发给模拟官方端，得到 HTTP 400。现有和已删除的组 ID 均留给本地路由处理。已删除的组不会被当作官方模型重试。
2. 旧代码在 RequestedModel 有参数但 ID 为空时，分流取到了 ModelDetails 中的 ID，执行却使用空字符串。现在两处共用选择规则并保留参数，两处都没有 ID 时拒绝请求。

隔离测试中，模拟官方请求保持等待，另一条请求以真实 SQLite 模型组进入本地执行，完成一次模拟 Read 并续答。首次输出后遇到临时错误，重试仍使用原目标。释放模拟官方端后，官方请求独立返回 HTTP 202。测试用的是两个请求 ID，没有调用真实账号或实测双窗口。已验证的入口是 BidiAppend，工具结果由测试客户端直接送入同一连接。

初次修正后服务端库、Bidi 启动、提示词前缀及子任务相关 665 项通过。全工作区 Clippy 通过。#121 保留部分完成。
