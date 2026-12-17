# #373、#444 与 PR #378 的自动压缩及失败恢复

2026-12-15，分支 `codex/issue318-status`，基线 `111231ca` 加已有开发改动。本地复现并修正两个缺口。一个是流内错误只给出超限代码时未触发压缩，另一个是摘要替换前校验失败时，压缩过程中已经接收的输入没有写入当前检查点。没有改动用户已有的数据库、模型配置或提示词。

[上游 #373](https://github.com/leookun/cursor-byok/issues/373) 只有截图，未给出错误码。[#444](https://github.com/leookun/cursor-byok/issues/444) 描述 grok2api 压缩后遗忘和反复执行任务。两条仍开放且没有评论。此次验证覆盖服务端能控制的输入保留和恢复顺序。原作者的供应商、摘要语义质量和客户端是否实际发起恢复仍待验证，两项保留部分完成。

[上游 PR #378](https://github.com/leookun/cursor-byok/pull/378) 首尾两次核对 head 均为 `1b29c79f1baac8295141f7e96e429b803980d2a1`。目标 main，开放、非草稿、存在冲突，8 个文件，+1082/-58。没有普通评论、审查、行内评论或该提交可见的检查运行。对照[已交付的检查点、用量和输出预算处理](2026-12-02-pr378-current-audit.md)，保留当前架构和可配置超时。未引入上游的固定超时或失败后摘录替换原文。本轮两项为独立修复，没有合入上游补丁。

## 复现与结果

| 触发条件 | 修改前 | 修改后 |
| --- | --- | --- |
| 上一轮已成功，下一次请求收到流内 `context_length_exceeded`，错误文字仅为 input refused | Chat、Responses 各两组均直接结束，未发出摘要开始事件 | 四组均在原 Run 内自动压缩，发布检查点后再报告摘要完成 |
| 已生成完整摘要，但恢复当前目标和请求上下文后仍超出输入预算 | 普通插入和打断两项回归均返回 RunEnded，预期 Applied | 保留原历史，已接收的消息及上下文写入一次，交付确认后报告原来的预算错误 |

第一项的流内分类此前只保留通用请求错误和展示文字。现在内置适配器和插件宿主共用分类。识别 `context_length_exceeded`、`model_context_window_exceeded` 和 `model_max_prompt_tokens_exceeded`，不把完整响应写入错误消息。数字状态 400、413、422 可以保留超限含义。401、429、503 与超限信号冲突时仍采用原来的授权、限流和临时故障分类，避免误触发压缩。普通请求及摘要分批都使用同一判断。普通 HTTP 请求错误只有文字时仍可按既有文字规则识别。

第二项出现在模型成功结束和提交摘要之间。原有摘要请求失败路径已经会保存已接收的输入，但替换校验走了另一条直接返回的路径。现在两者在替换历史前统一处理。旧运行中的待处理消息可能被进程内的后续运行接收，未持久化前无法依赖它跨进程恢复。

```text
server/src/
├── provider/
│   ├── mod.rs                          # 提取流内错误字段
│   └── failure.rs                      # 保留超限分类并排除模型切换
├── plugin/registry/provider_failure.rs  # 插件传递状态、错误代码和类型
├── alias/health.rs                     # 上下文超限不计为渠道冷却
└── run/
    ├── compaction.rs                   # 判断超限及保留纯文本拒绝识别
    ├── engine.rs                       # 普通请求超限时进入一次恢复流程
    └── engine/compaction.rs            # 缩小超限批次，校验替换内容并交付追问

旧历史 → 模型拒绝超限 → 同一 Run 摘要
  ├── 摘要批次超限 → 放回原片段 → 缩小本批并重试
  ├── 摘要或替换校验失败 → 停止接收新批次 → 向原检查点追加已接收的输入
  │   → 等待提交确认 → 返回原错误 → 新 Run 可从该检查点恢复
  └── 校验成功 → 替换历史 → 发布检查点 → 报告压缩完成 → 同一 Run 继续
      → 后续模型调用失败 → 重启服务 → 携带已发布检查点的 Resume
```

## 回环实测

使用临时 HOME、SQLite、真实开发服务、模拟 Cursor Connect 客户端和本机 HTTP 模型。每次恢复均重启服务进程。耗时含本地编解码、结束等待和需要时的重启。

- [结构化超限后恢复](../issues/reproductions/issue373_overflow.py)覆盖 Chat、Responses 各自有无数字状态 400 的四组。每组先建立成功轮次，触发自动摘要，再让摘要后的第一个模型请求立即失败。重启后以新 Run 恢复，历史以失败调用为前缀，保留摘要和当前任务，未复活已压缩的原文。每组共 5 次 HTTP 调用，4.769–5.109 秒。
- [摘要过长时的追问](../issues/reproductions/issue444_oversize.py)在摘要请求开始后发送用户追问。只有服务重新请求原摘要片段才释放暂停的请求，两个请求的历史完全一致。输入预算为 30,000，摘要输出上限为 45,000。超长结果未替换历史，Cursor 收到一次追问确认，解码 SQLite 中检查点的最后一轮得到原追问。重启续答保留压缩前的原始前缀，追问只有一次。两种协议分别为 4.736、5.121 秒。
- [摘要批次再次超限](../issues/reproductions/issue444_batches.py)先完成一次 Read，再让普通请求和首个摘要请求连续超限。两种协议均将固定随机序列分为 5,547、6,388、65 个字符，拼接后与 12,000 字符原文完全相等。模拟模型仅回传该次请求中能读到的标记。最终普通请求包含早期目标、读取首尾标记和当前任务，未携带完整原文。各 8 次模型调用、1 次读取、1 次摘要完成，分别为 4.798、4.736 秒。模型由脚本控制，未据此判断真实模型是否主动重复工具。

另复跑[流内错误和模型组](../issues/reproductions/issue53_stream_errors.py)八组。四个无效请求各发一次，输出前限流或过载才切换，部分输出后仍在原模型上续答。插件进程回归覆盖两种协议的错误类型和敏感响应不回显。未调用正式账号。

```sh
cargo test --offline --locked -p cursor-server --lib structured_ -- --include-ignored
cargo test --offline --locked -p cursor-server --test compaction --test prefix_stability --test interrupt --test conversation_delivery
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue373_overflow.py
python3 -B docs/history/issues/reproductions/issue444_oversize.py
python3 -B docs/history/issues/reproductions/issue444_batches.py
python3 -B docs/history/issues/reproductions/issue53_stream_errors.py
```

插件进程测试需要 DENO_TEST_EXECUTABLE，脚本可用 PROTOC 指定本机编译器。旧开发服务使用第一个脚本的 `--before` 验证未触发压缩。修正后服务 SHA-256 为 `d50d5793d9909d1e965579a6d601edbdaa98dad33e2c11e34b24e8fcbad5a099`。本地日志在 `target/dec15-review/` 下的 `issue373-before.log`、`live-input-red.log`、`issue373-focus.log`、`issue*-final.log`、`issue53_stream_errors-r6.log`、`issue373-clippy.log` 与 `round6-group*.log`。

定向共 174 项通过，包括 6 项结构化错误、58 项压缩、60 项消息交付、37 项中断和 13 项前缀测试。全工作区按测试目标和名称与上轮对照，64 个目标，保留原 1,437 项，新增 2 项[超预算输入回归](../../../server/tests/compaction/live_input.rs)、1 项[错误分类回归](../../../server/src/run/compaction.rs)、1 项[插件进程回归](../../../server/src/plugin/registry/install/stream_tests.rs)，合计 1,441 项通过、0 失败、0 忽略。全工作区严格 Clippy 与格式检查通过。
