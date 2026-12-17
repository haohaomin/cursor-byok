# #174 HTTP 流失败与数据库恢复组合验证

基线 `96ef8bae`，工作树 `codex/issue318-status`。上游 [#174](https://github.com/leookun/cursor-byok/issues/174) 本轮读取仍 OPEN、无评论；原报告同时涉及异常重试重复追加模式提示与 Resume 丢失已输出内容。

当前组合场景未复现缺陷，未改生产代码。旧验证分别覆盖空响应 503 重试与 FakeProvider 恢复，本次把实际 HTTP 流解析、重试耗尽、SQLite 关闭重开和 Resume 连起来，保留为两项回归。

```text
server/tests/
├── issue172_repro.rs                    # 共享模拟 Cursor 协议输入、KV 确认与 Read 结果
└── issue172_repro/http_recovery.rs       # #174 HTTP 故障、数据库重开和两种 Resume 验证
```

时序与边界：

1. 独立 loopback HTTP 服务返回已完成文字及一个 Read 工具调用；模拟客户端提交成功结果。
2. 接下来九个 HTTP 响应各发送不同的文字标记，然后在缺少 `finish_reason` / `[DONE]` 时结束 SSE。真实 OpenAI Chat 解析器报告失败，运行引擎按生产策略等待八次五秒间隔后耗尽重试。
3. 确认九段文字已到达 Cursor 协议输出、首个 Run 为 `failed`，随后关闭 TransportRegistry 和 SQLite 连接池。
4. 重开同一个临时数据库，建立新 TransportRegistry 和新 Run。分别验证携带客户端检查点、完全不携带检查点两种 Resume；HTTP 服务返回成功文字，Run 为 `completed`。

每种场景共 11 次 HTTP 请求：成功工具调用 1 次、残缺 SSE 9 次、恢复成功 1 次。断言覆盖实际序列化请求中的历史结构前缀、工具及其他字段稳定；两段既有 Agent 模式提示各出现一次；完整文字、Read 结果、九段失败输出在恢复请求中各出现一次；Read 总共只执行一次。两个场景并行执行，合计 42.47 秒，2 通过、0 失败。机器可读结果（原始材料仅本地保留）。

验证结果：新增 2 项与相关 617 项合计 **619 通过、0 失败、51 项既有忽略**；相关检查含 lib 538、checkpoint_recovery 4、compaction 56、既有 issue172 6、prefix_stability 13。Clippy（lib 与该测试 target、`-D warnings`）和格式检查通过。本轮没有重跑完整工作区。

验证命令（本机需设置 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`）：

```sh
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' -p cursor-server --test issue172_repro http_recovery -- --nocapture
cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' -p cursor-server --lib --test issue172_repro --test prefix_stability --test checkpoint_recovery --test compaction -- --skip http_recovery
cargo clippy --config 'profile.dev.package.sqlx-macros.strip="none"' -p cursor-server --lib --test issue172_repro -- -D warnings
cargo fmt --all -- --check
```

项目技能所列 `runtime_modes` 独立测试 target 在当前结构已不存在；首次带该名称的命令未运行测试，随后改为上列现存 target，不把该不存在的 target 记为通过。定向日志 `/tmp/issue174-http.log`，相关测试与 Clippy 日志分别为 `/tmp/issue174-related.log`、`/tmp/issue174-clippy.log`。

这是实际 loopback HTTP 加模拟 Cursor 客户端，不是原供应商或原生 Cursor Resume UI 验收；同一测试进程内重建运行组件并重开数据库，不声称执行了操作系统级进程重启。尚未验证 UI 卡片重放及原截图环境，因此 #174 保持部分完成。主表重新统计为 100 个唯一 Issue：13 已完成、49 部分完成、38 未完成，另有 6 个补充条目。未操作安装版或正式数据，未推送、触发 GitHub Actions 或发布。
