# Issue #482：2026-12-10 复核

2026-12-12 再次核对上游：Issue 仍为 OPEN，更新时间仍为 2026-09-28，评论仍为空。当前 checkout 仍未安装 LM Studio、未找到 `lms`，`127.0.0.1:1234` 无监听；因此没有新增真实 Responses 请求证据。

上游 [#482](https://github.com/leookun/cursor-byok/issues/482) 当前仍为 OPEN，最后更新时间为 2026-09-28，没有评论。原报告给出的环境是 Cursor 3.22.7、LM Studio OpenAI 兼容接口和 `qwen3.8-27b`；Responses 请求在 `tools.18` 返回 400，但没有附第 19 个工具的名称或 schema。

本机复核：`/Applications` 中没有 LM Studio，未找到 `lms` 命令；默认 LM Studio API 端口 `127.0.0.1:1234` 没有监听。因而不能向真实 LM Studio 发送 Ask 工具请求，也不能断言既有 MCP schema 修复覆盖了原工具。旧记录中的四项模拟 HTTP/Responses 回归证明已识别的对象 schema 缺口得到修复，不证明原始 `tools.18` 根因。

结论仍为部分完成：保留已发布的 schema 修复，不改生产代码；需要原用户的 LM Studio/模型配置，或可运行的 LM Studio 实例及实际第 19 个工具 schema，才能复现剩余现象。未运行 Rust 测试，因为本机缺少目标服务，且本轮没有重建当前 Rust 测试目标；未推送、触发 CI 或发布。
