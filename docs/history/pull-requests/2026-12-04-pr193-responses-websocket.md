# PR #193：原生 Responses WebSocket 独立实现

日期：2026-12-04。来源为 [leookun/cursor-byok#193](https://github.com/leookun/cursor-byok/pull/193)，审查 head `3e5e035043bb8b04393c10a8f93ad82e687214cf`。本轮基于 fork main `d1cd2872e5b5038ae45dee367f8cb783da3d1694` 独立实现原生 API 传输，不采用旧 Go 组合补丁。

## 结果和范围

原生 OpenAI Responses 模型可通过 `ws://` / `wss://` URL 选择 WebSocket，同一 Run 内复用连接并发送增量输入；原有 HTTP/SSE 模型保持原传输。渠道、模型编辑、备份和模型发现沿用现有配置边界，无新数据库字段。[配置指南](../../responses-websocket.md)。

这不代表整个上游 #193 完成：Codex/ChatGPT 插件的 WebSocket 路径、MCP hub、真实供应商和 Cursor 验收仍未完成；不声称加速比例。旧统计文件和 IPv6 回环问题的采用决定见[前次审查](2026-12-04-pr193-network-audit.md)。

## 当前执行路径

```text
模型 / 渠道 URL（ws 或 wss）
  → ModelConfig 验证：仅 Responses
  → Cursor 模型调用 / 外部 HTTP API 转模型请求（WS 不走 HTTP 直转）
  → ProviderRouter：按已保存代理配置取得客户端及配置代次
  → 当前 Run 的连接槽：同一 Run 串行租用；不同 Run 不共享
  → response.create：完整输入 / 已确认响应 ID + 新增输入
  → Responses 共用事件解析器 → 模型输出、工具、用量、调用日志
  → 有效终止事件归还连接；错误、取消或流被丢弃则销毁连接
```

```text
server/src/
├── api/byok/mod.rs                          # 外部 HTTP 请求的 WS 路由与状态参数验证
├── model/run_state.rs                        # 当前 Run 的内存传输资源，不进入检查点
├── model/configuration.rs                    # URL 与协议配对验证
├── network/websocket.rs                      # 复用代理/TLS 客户端与配置代次
├── provider/openai_responses.rs              # 共用 Responses 模型事件解析
├── provider/openai_responses/transport.rs    # HTTP/SSE 与 WebSocket 事件来源
├── provider/openai_responses/websocket.rs    # 连接租用、心跳、身份和终止校验
├── provider/openai_responses/continuation.rs # 比对已完成上下文，仅在前缀相符时续传
└── control/service/discovery.rs              # WS 地址对应的 HTTP 模型目录
```

连接状态不写入 SQLite，也不截断规范历史。压缩、指令、模型参数或工具变化时不沿用旧响应链；凭据、地址或代理代次变化时重新连接。摘要等辅助 Run 拥有独立传输资源。

使用 `reqwest-websocket 0.5.1` 复用现有 reqwest 0.12 的握手、代理及平台 TLS；0.6 需要 reqwest 0.13，因此本轮没有升级现有客户端依赖。新依赖委托成熟 WebSocket 库处理协议，不手写生产握手。

## 与旧补丁的区别

- 保留输出上限、metadata、store、Fast 和其他正常 Responses 参数，仅移除 WebSocket 不使用的 stream/background。
- 不以服务端 cwd/HOME 推测客户端状态，不修改正式 Cursor 安装。
- 不自动回退 HTTP，不在未知断线后重发推理。只有显式 previous_response_not_found 且未开始当前响应时，最多重发一次完整上下文。
- 接受当前响应 ID 的终止事件；拒绝重复旧事件、未请求的 stream_id、缺失或变化的响应 ID。Ping/Pong 不转换为模型输出。
- 请求总超时和现有空闲超时继续生效；长连接在下一轮获取时按 55 分钟上限重新建立。

## 验证记录

| 检查 | 结果与范围 |
| --- | --- |
| 原始 WS 基线 | 3 项失败，错误为不支持 ws scheme |
| 协议 / 历史关联回归 | 102 项通过，其中原生 WS 17 项；其余为既有 Responses、前缀、压缩与检查点 |
| 代理 / TLS / 目录 / 客户端代次 | 4 项通过；只向测试客户端信任临时证书，未安装系统 CA |
| 工作区全量（外部 API 补修前） | 62 个 suite，1024 passed，0 failed，50 ignored |
| 最终外部 API、WS 与渠道 | 52 项通过，含真实 ProviderRouter → WS 服务四种请求方式和 SQLite 备份恢复 |
| 前端 / 桌面构建 | npm run check 与 Tauri debug no-bundle 通过；未启动或替换正式桌面应用 |
| 静态检查 | 最终 workspace/all-targets Clippy -D warnings、cargo fmt 和 diff 空白检查通过 |
| 浏览器 | 中英文及 820×558 共六项通过，截图已检查；合成管理响应，无真实模型 |

本地全量结果早于外部 API 的小范围补修；该补修已有 52 项专项复测。最终提交 `34480d496b5eb04ed856112ceda15c6ee3e64c97` 的分支与 PR CI、合并后的主线 CI 均通过：Linux 全量 59 个 suite、1023 passed、0 failed、50 ignored，另外 115 项插件生命周期检查通过；Windows/macOS 平台检查及前端均通过。Codex 审查绑定该提交且无发现；Sourcery 因额度跳过。完整结构化范围见[证据](2026-12-04-pr193-responses-websocket-evidence.json)。

失败基线使用真实本机 WebSocket 服务及生产适配器，三个用例均因不支持 ws URL 失败；不是 FakeProvider。集成时另用真实 ProviderRouter 复现外部 HTTP API 误走直转（502）和上一响应 ID 被静默丢弃（错误地返回 200），补修后分别使用统一模型路由和明确 400 拒绝。后续新增的协议、代理、持久化和 UI 回归各自标注范围。浏览器使用真实 React 组件和合成管理响应，不能算原生桌面、真实 Cursor 或付费模型验收。

## 发布边界

[PR #122](https://github.com/haohaomin/cursor-byok/pull/122) 已合入，合并提交 `6fa39569b04c9315dfe3f26746181fc9f2678efb` 与测试 head 文件树一致。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47345122994) 和[四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47347770884)成功。[v1.2.59](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.59) 已正常发布，核验时为 Latest；版本提交 `3dd745df1a121d98de132779127f2ccae5742c6a` 位于 main，较测试源码仅更新五个版本文件。

已实际下载全部 20 项资产并核对大小/SHA-256，使用原更新公钥验证 7 份 Minisign 签名，三个更新清单的版本、平台、URL、签名/校验和全部匹配；中文发布说明已回读。没有安装或执行下载包。[发布证据](../releases/2026-12-04-v1.2.59-evidence.json)。

协议依据：[OpenAI WebSocket mode](https://developers.openai.com/api/docs/guides/websocket-mode)。
