# PR #360：设备授权轮询边界复现

2026-11-30。来源 head `efffe398157e3ea4bf9e3d1a0f62ee8b6811de5f`，当前 fork `aa1b6ea40a65e207af05ecb69444f42c107154e3`。这是 PR #84 连接复用修复之外的独立审查与修复。

从两个固定提交 `git archive` 提取完整 Codex 插件和各自 SDK，使用相同 [四项回归](2026-11-30-pr360-oauth-boundaries-regression-test.ts) 注入合成响应。Deno 未授予网络、环境或文件读取权限；两份 fixture 的类型检查通过。

| 输入/契约 | 当前 fork | 上游候选 |
| --- | --- | --- |
| 第一次 fetch 抛 AbortError 且 signal 已取消，不应重试 | 调用 fetch 1 次，通过 | 调用 fetch 2 次，失败 |
| HTTP 403 + 明确 access_denied，应结束为 denied | pending，失败 | pending，失败 |
| HTTP 401 + 合成 access_token，不应授权完成 | completed，失败 | completed，失败 |
| 设备响应成功后，授权码交换返回 HTTP 401 + 合成 access_token，不应授权完成 | completed，失败 | completed，失败 |

当前 1 passed / 3 failed；候选 0 passed / 4 failed。新增无条件 catch 重试不采用。当前 fork 三项缺口需要独立修复：先处理明确终止错误，再处理端点的空 403/404 等待语义；只有成功 HTTP 响应才能产生凭据。授权码交换亦须检查状态，不应只检查 JSON 中是否有 token。

契约依据：[RFC 8628 §3.5](https://www.rfc-editor.org/rfc/rfc8628.html#section-3.5) 区分 pending/slow_down 与拒绝/过期；[RFC 6749 §5.1](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.1) 和 [§5.2](https://www.rfc-editor.org/rfc/rfc6749.html#section-5.2) 分别定义成功与错误令牌响应。没有据此假定 OpenAI 的自定义设备端点完全遵循标准错误状态码；原有裸 403/404 的等待行为需在修复测试中保留。

这些是插件函数与合成响应的真实执行结果，不是原生 Worker→供应商请求验收；“fetch 调用 2 次”不证明取消后确实发出两次外部 HTTP，也没有验证上述 completed 草稿进入了持久化。无真实账号，未与 OpenAI 端点通信，未更改安装应用或正式凭据。

复跑：在每份快照 `server/plugins/build-in/codex-auth/` 放入本回归，使用该目录的 deno.json 执行 `deno check` 与 `deno test`；四个回归均为本报告的失败契约。结果、边界与日志哈希见 [结构化证据](2026-11-30-pr360-oauth-boundaries-evidence.json)。

## 独立修复

在 `codex/codex-oauth-boundaries` 按当前 API 2 修复，不采用候选重试：

```text
server/plugins/build-in/codex-auth/
├── oauth.ts               # 明确 OAuth 状态、HTTP 成功边界和调用取消
├── oauth_contract_test.ts # 11 项回归，包含上述失败契约及正常等待/成功对照
└── plugin.json            # 内置版本 0.1.9 → 0.1.10，触发已有安装升级
```

明确拒绝/过期/slow_down 优先于端点的裸 403/404 等待语义；未知明确错误不会被消息中的 pending 字样掩盖。设备 token 与授权码交换均要求成功 HTTP 状态，错误字段不能与 token 一起被接受；正常 `status: success` 和 `error: null` 元数据不阻止成功。开始、轮询和授权码交换在网络调用前后检查取消，交换期间取消不转为普通失败；没有引入请求重试。

[OpenAI 官方实现固定提交](https://github.com/openai/codex/blob/7caec30d71274a454258e7cd8e24327225269e25/codex-rs/login/src/device_code_auth.rs)也将裸 403/404 用于继续轮询，并拒绝其他非成功状态。本次仅据此核对端点分支，没有推断真实账号当前一定返回某种 payload。

验证：26 项 Codex 插件测试通过（15 项既有 + 11 项新契约），类型及格式检查通过。真实 OAuth/原生 UI、取消后的实际宿主 HTTP 数量和资源持久化场景仍未验收。72 项宿主插件测试（含 Deno Worker 和内置安装/升级，0 ignored）、工作区全目标 Clippy 通过。最后的 TypeScript pending 消息条件补充后重跑 26 项 Deno 和类型检查通过；宿主/Rust 结果来自该小修订前，不声称重跑。本轮完整工作区与跨平台结果待 PR CI。

状态：[PR #85](https://github.com/haohaomin/cursor-byok/pull/85) 已合入 main（`6ab8fd3`），最终 head `8fa37ba` 的 [PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/46445071809) 全部通过，Linux 工作区 779 passed / 31 ignored、三平台插件专项各 72 passed；Codex 审查无发现，Sourcery 额度跳过。分支 CI 的重复 macOS 任务两次因 GitHub 托管 ARM64 运行器容量不足未获分配，未进入编译或测试；未将该任务算作通过，依据同一 head 已通过的完整 PR CI 合并。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46453118860) 最终全部通过：首轮 macOS 同样未分配运行器，仅重跑该任务后通过；Linux 工作区 779 passed / 31 ignored，三平台插件专项各 72 passed。v1.2.31 已发布并核验 20 项资产、7 份签名和三个更新清单，见 [发布证据](../releases/2026-12-01-v1.2.31-evidence.json)。此修复不计入 v1.2.30。
