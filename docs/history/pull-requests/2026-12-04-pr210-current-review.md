# PR #210：当前重试能力与旧补丁对照

2026-12-04 复核 [leookun/cursor-byok#210](https://github.com/leookun/cursor-byok/pull/210)：仍 OPEN、草稿，head `f9792dc1fb88b50c2557a89d84a62cbe2c03a5a1`、base `799dbda7e0ca30ab5d0bfe965fd1ab3c5da5c588`。七个旧 Go 文件，无评论、review 或可用 CI 检查。

**不移植原补丁。当前 Rust 已提供同一 Run 内的有限重试、等待期间的取消/新输入处理及部分输出保存，但策略与原 PR 不相同。** 此结论延续 [2026-11-06 的重叠候选核对](2026-11-06-pr211-grep-result-context.md#同时核对的重叠候选)，本次更正当前清单中仍写作待评估的状态，不新增生产代码或声称修复了新的故障。

## 实际范围

| 行为 | 旧 PR #210 | 当前 Rust |
| --- | --- | --- |
| 失败分类 | 新增 Go HTTP 状态错误类型；仅 429/502/503/504 | provider 保留结构化失败；运行层区分请求拒绝、账号、模型拒绝等终止情况，部分网络/协议失败可重试 |
| 重试次数与等待 | 最多三次，分别 2/5/10 秒 | 同一逻辑模型调用最多八次，每次五秒 |
| 已有部分输出 | 检测文字、思考、签名、结束原因或工具后，不再重试 | 先提交已显示的文字，结束未完成工具卡片，再从追加后的检查点继续；不重放已完成工具 |
| 生命周期 | 旧 actor 定时器恢复同一个流 | 同一 Run 的模型重试循环，等待期间仍处理取消和输入 |
| 账号绑定 | 旧实现未接入当前模型组/账号状态 | 同一逻辑调用保留账号绑定；与输出前的模型组故障切换分开处理 |

这些差异属于现有运行策略，不把当前实现描述成原 PR 的三次、零输出重试方案，也不因目录冲突就判定原 PR 本身有缺陷。

## 当前执行路径

```text
server/src/                         # 当前 Rust 服务端
├── provider/                       # 上游 HTTP/SSE 与错误事件解析
└── run/                            # 单个 Run 的持久化与重试边界
    ├── model_cycle.rs             # 失败类别及本次调用已产生的内容
    ├── interruption.rs            # 保留已经显示的文字
    ├── model_retry.rs             # 重试上限和等待时长
    └── engine.rs                  # 提交检查点、发布事件并继续同一 Run
```

```text
上游失败 → 模型循环返回失败/部分输出
         → 保存已显示文字到当前会话检查点 → 发布检查点
         → 判断是否可重试及剩余次数
           ├─ 终止失败 → 结束当前 Run
           └─ 可重试 → 等待（可取消/接收新输入）
                      → 使用追加后的历史与同一调用状态继续请求
```

## 证据与边界

核对主线合入 `5a5fa27f9f13221104b848fe82c783153f59c550`；它的文件树与已测试的 `a1847be4eb82b294f4083e6fab00a3a46e60c318` 完全一致。该版本全工作区 908 passed、0 failed、43 ignored，包含以下既有测试：

- `error_lifecycle::provider_failure_retries_from_the_current_checkpoint_without_hiding_partial_output`：两次调用保持 Prompt、Model、账号状态；历史保持前缀，部分文字只展示一次，未完成工具卡片结束。
- `issue172_repro::provider_failure_then_resume_preserves_visible_text_and_completed_results`：失败后恢复保留已显示文字和已完成工具结果。
- `run::model_retry`：初次调用后的八次上限、终止失败不重试。
- `run::model_cycle`：502/408 可重试，400/401 请求拒绝不重试，不把正文内的数字误当 HTTP 状态。
- `provider`：HTTP/SSE 失败分类及过载事件提取。

测试日志与完整工作区结果复用 [PR #343 续修证据](2026-12-03-pr343-compaction-runtime-evidence.json)，不重复执行相同测试，也不将 908 项全部视作 PR #210 的专项覆盖。本次没有运行旧 Go 补丁或新增原作者环境复现；真实供应商过载、Cursor UI 和所有网络断流时序仍未验收。原 PR 保持原状态，不发送评论或关闭它。
