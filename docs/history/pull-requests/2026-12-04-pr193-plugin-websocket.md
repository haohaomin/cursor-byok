# PR #193：Codex 插件 Responses WebSocket

日期：2026-12-04。来源 [上游 #193](https://github.com/leookun/cursor-byok/pull/193)，固定 head `3e5e035043bb8b04393c10a8f93ad82e687214cf`，作者 drvcode-code；本轮查询仍 OPEN，无评论、review 或可见 CI。继续独立实现插件传输，旧 Go 组合补丁不合入。

## 已复现的缺口

主线 `488f066749bc3182d2d5e487e27ad8cf6856069a` 已有原生 Responses WebSocket，但插件宿主只有 HTTPS/SSE。两项新增基线均失败：Codex 没有可选的 WebSocket Provider，SDK 将成功升级的 HTTP 101 当作失败。实现期间另以一项失败用例确认，两个 Provider 若共用原模型名称，Cursor 模型列表无法直观看出传输方式；现已为 WebSocket 目录增加显示后缀，保持上游 ID 不变。

## 实现结构

```text
server/
├── plugins/build-in/codex-auth/
│   ├── provider.ts                  # 两个显式传输入口，共用账号与失败分类
│   └── plugin.json                  # 插件版本及 Responses WebSocket 能力要求
└── src/
    ├── plugin/registry.rs           # 传递当前 Run 与已选资源
    ├── plugin/worker.rs             # 调用、取消及宿主网络分派
    ├── plugin/worker/responses.rs   # WSS 权限、调用归属及解析完成确认
    ├── plugin/sdk/worker.ts         # Deno 与宿主的流读取和确认通信
    ├── plugin/sdk/protocol/openai_responses.ts # 共用事件解码及明确终态检查
    └── provider/openai_responses/websocket.rs # 原生与插件共用的 Run 连接租用
```

```text
完整规范历史 → Registry 选择账号/固定 Run → 插件构造 Responses 正文
  → 宿主检查声明主机、WSS/TLS → 租用当前 Run 的连接 → 供应商事件
  → 插件验证文本/工具/终态 → 确认归还连接 → 标准模型事件 → 原有历史和检查点保存
  失败、取消或调用丢弃 → 关闭本次连接；不归还、不自动转 HTTP
```

同一 Run 的后续调用只在输入前缀与生成参数匹配时使用 `previous_response_id` 及新增输入，持久化历史保持完整。插件、Provider、账号、凭据和网络客户端代次进入连接身份；换 Run 不共享连接。宿主保留升级失败的真实状态码、正文和 Retry-After，插件仍可执行现有授权刷新及额度处理。取消清理与连接登记串行化，避免取消后插入无人清理的连接。

补充审查另复现 WebSocket 错误帧中的明确 401 被丢成普通错误；SDK 现将整数 400–599 保留为结构化失败，401 可进入现有授权刷新、429 可进入限流处理，不从错误文本、字符串状态或小数猜测。新增失败基线转绿，54 项 Codex 脚本及 119 项宿主插件复跑通过。

PR 审查指出 `response.incomplete` 被用于后续增量续传。新增本机 WSS 回归先复现失败，再将完整与未完整终态分开；确认未完整终态后可复用连接，但清空响应 ID/历史续传状态，下一次发送完整历史。该回归及 120 项宿主插件测试通过。

Codex 请求保留现有订阅端点规则、Fast 参数及账号头；WS 握手头参考固定 [OpenAI Codex 源码](https://github.com/openai/codex/blob/5d16c890efa1cfc915825ad62d1be0e5ad8d889f/codex-rs/core/src/client.rs)。原生连接租用遵循 [Responses WebSocket 文档](https://developers.openai.com/api/docs/guides/websocket-mode)。这些来源不等于本轮已完成真实 ChatGPT 服务验收，也不证明特定速度收益。

## 验证状态

Deno 协议/目录/账号语义回归已通过；真实 Deno Worker 与本机 WSS/TLS 测试服务完成工具调用及结果续传，确认连接复用和新增输入。宿主专项覆盖 101、429/Retry-After、主机权限、账号/Run 隔离、取消和提前确认拒绝。测试 CA 只加入该测试客户端，没有写入系统信任。

初始本地工作区 62 个 suite、1028 passed、0 failed、51 ignored，该轮在最后的目录名称与取消登记补修前启动。最终补修后 120 项宿主插件测试（含五项 WSS/真实 Deno Worker 测试）、五个内置插件共 187 项 Deno、类型检查、工作区全目标 Clippy 与格式通过。

最终分支、PR、主线和 Docker CI 全部成功；主线 Linux 工作区 59 个 suite、1027 passed、0 failed、51 ignored，插件专项 Linux/macOS 为 120 项、Windows 为 119 项通过。分支 CI 第一轮 Windows 在 10 秒插件定义加载时限处失败，尚未进入相关断言；同一提交的 PR Windows 通过，失败项原样复跑后通过。日志与复跑范围保留在证据中；复跑使用同一提交。

Codex 对初始提交指出的未完整响应续传已复现、补修并解决审查线程；最终提交未另触发 bot 审查。Sourcery 达到审查额度，生成摘要或检查成功不作为完整审查证据。

[PR #124](https://github.com/haohaomin/cursor-byok/pull/124) 已合入，合并 `3dfaf9fedc412c30f14fbd182fa184c8a67b0159` 与测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47371911771)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47374625461)成功。2026-12-05 随 v1.2.61 交付，20 项资产、7 份签名、三个更新清单已实际下载核验，中文发布说明已回读。[发布证据](../releases/2026-12-05-v1.2.61-evidence.json) · [结构化实现证据](2026-12-04-pr193-plugin-websocket-evidence.json)。

未使用真实 ChatGPT 账号、未发起付费推理、未安装或修改正式 Cursor；原生 UI、真实供应商限流/续期及性能未验收。独立 MCP 网关仍未实现，不将整个上游 #193 标为完成。

[使用说明](../../responses-websocket.md)。
