# PR #492：辅助请求日志隔离

日期：2026-12-04。基线 `34d1274eb541b4361ae8b3b31cd526924311b11e`；来源 [上游 PR #492](https://github.com/leookun/cursor-byok/pull/492)，作者 `sunrisegm`，固定 head `5fff04775a174ba4ba3a1bffe130335fb6883fb0`。

**只采用通用宿主日志隔离修复，不接入 Claude 订阅 OAuth 插件。** 当前宿主的两项回归已复现：辅助 `network.fetch` 会抢占模型调用记录，详细模式还保存其请求正文。修复后辅助请求不参与模型调用日志和网络字节统计，随后同一调用中的模型流仍能记录。

## 采用范围

上游仍 OPEN、非草稿，17 文件、+2551/-6，无可见 review、评论或 CI；正文自报的 32 项测试、沙箱 worker 和 2026-09-30 账号测试不是本轮验证。

订阅登录部分不采用。[Anthropic 当前认证规则](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)限制第三方应用提供 Claude.ai 登录及代用户转接订阅凭据；文档同时区分直接运行未经修改的 Claude Code 与开发自有集成。该补丁在 BYOK 中保存令牌并自行调用 Messages API，不属于运行原版 Claude Code。本轮未登录、读取真实凭据或调用官方模型，也未逐项验证其 Claude 协议适配器。

通用日志缺陷独立存在于当前 API 2 宿主。现有 Copilot 插件在推理前可能先交换访问令牌，属于同一 `provider.invoke` 的普通 `fetch`；旧实现把第一个网络请求当作模型请求，与供应商无关。

## 复现与修复

```text
server/src/plugin/
├── worker.rs                     # 网络分发、调用记录归属和响应记录
├── worker/network_tests.rs       # 连接复用、白名单和取消回归
└── sdk/plugin.ts                 # fetch / stream 的日志契约说明

同一 provider.invoke
  普通 network.fetch（认证、额度等）
    → HTTPS/主机白名单/取消/大小限制 → 返回插件
    → 不领取模型 recorder，不保存请求或响应正文
  首次 network.stream.open（模型）
    → 原有校验 → 领取本次调用的 recorder
    → 请求/流式响应 → 调用统计及可选详细日志
  后续 stream
    → 保持原有仅首次领取规则
```

采用来源补丁的宿主分流思路，并移除普通 `fetch` 中不再适用的响应记录分支。未改变插件 API、网络权限、证书校验、取消、持久化凭据或模型流重试策略；SDK 仅补充说明，无须升级内置插件版本。

新增两个测试通过真实 `HostContext.call` 分发，以临时 SQLite 和回环 TCP 对端复现。对端在 TLS 阶段关闭，虚构刷新正文在旧实现中已提前写入数据库，因此无需真实证书或账号。详细模式断言没有辅助请求正文，普通模式断言没有辅助字节统计；随后同一 invocation 的模型请求必须仍可记录，且敏感请求头仍被省略。

- 基线：两项均失败；详细模式出现请求记录，普通模式误记 43 字节。
- 修复后：worker 九项通过，包含新增两项、模型流正文/统计、认证重试记录、连接复用、主机白名单和取消。
- 最终工作区：59 个 suite，970 通过、0 失败、50 忽略；另启用 Deno 2.9.6 补跑插件生命周期，49 通过、0 失败。九项 worker 回归已包含在工作区计数中。
- 工作区/all-targets Clippy `-D warnings` 与格式检查通过；最终分支/PR/主线 CI 通过，已合入并随 v1.2.55 发布核验。

首次工作区运行在既有生图 HTTP 状态断言失败后停止（该 suite 为 480 通过、1 失败、50 忽略）。增加断言诊断后，原用例单独复测通过；首次失败原因尚未确认，没有修改生图生产逻辑。完整复测结果另行记录，不能把第一次运行称为全绿。

这两项新测试没有完成成功的 TLS/响应交换；辅助响应不再写日志由已移除的记录路径保证，既有模型响应回归验证模型日志仍保留。没有检查或清理用户既有日志，也不据此声称历史日志包含真实令牌。真实账号、原生 UI 和安装包验收未执行。

[结构化证据](2026-12-04-pr492-auxiliary-recording-evidence.json)。

## 交付

本 fork [PR #118](https://github.com/haohaomin/cursor-byok/pull/118) 已合入，最终 head `fddbdaa399ac33d031ee05ae49b7c172d17d3491`，合并 `b11f98ea06a79a57f7adf037c5e4c099fdfcae7c`，两者文件树一致。分支 CI 的 Windows 插件夹具首次在 10 秒定义加载阶段超时，同 head 的 PR 检查通过；仅重跑失败 job 后分支也通过，没有修改生产代码来绕过检查。

[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47286319434)与[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47288180642)全部成功。v1.2.55 已公开发布；20 项资产、7 份签名和三个更新清单实际下载核验通过，中文发布说明已回读，已删除本项合入分支。发布提交仅更新五个版本文件，没有安装或运行下载包。[发布证据](../releases/2026-12-04-v1.2.55-evidence.json)。
