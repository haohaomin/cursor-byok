# #477 子代理首包拒绝与同一请求 ID 重试

2026-12-14，分支 `codex/issue318-status`，基线 `111231ca`。开发版修复了本地 BidiAppend 被拒后仍登记连接、影响有效重试的问题。空父请求头和缺省父请求头是两种不同输入。前者仍返回 HTTP 400，后者继续允许。

[上游 #477](https://github.com/leookun/cursor-byok/issues/477) 和 [PR #484](https://github.com/leookun/cursor-byok/pull/484) 均开放。原作者没有提供同一次卡住时的请求记录。单头和缺省消息 ID 的[既有修复](2026-10-02-issue477-fix.md)与本次修复分开记录。原作者环境、实际工作台的 Planning next moves 状态和 Windows 恢复仍待验，#477 保持部分完成。

## 复现

先用同一个请求 ID 发起 RunSSE，随后提交带模型选择的本地子代理首包。在回环服务中，首包携带空的 `x-parent-request-id` 和会话 `bad`。第二包使用相同请求 ID 和序号 0，指定会话 `child-conversation`，只带 `x-parent-agent-tool-call-id`，不提供用户消息 ID。

| 阶段 | 修复前 | 修复后 |
| --- | --- | --- |
| 无效首包 | HTTP 400，已登记连接并绑定 bad | HTTP 400，未登记连接 |
| 等待中的 RunSSE | 提前收到 HTTP 响应，尚无有效 Run | 观察 400 ms 仍在等待有效首包 |
| 复用请求 ID 发起有效请求 | HTTP 400，冲突字段为 conversation_id | HTTP 200，子任务完成，流正常结束 |
| 现有连接已绑定父请求，后续上传的父请求冲突 | 可能先填入错误的会话 ID | 整组绑定不改变 |
| 本地首包的 append_seqno 为 -1 | HTTP 200，顺序队列从 0 开始，忽略该消息 | HTTP 400，不会创建连接 |

原先的测试只检查 HTTP 400 与没有模型请求。补充检查后，子代理专项 4 项失败、12 项通过，另有一项负序号测试失败。首轮 HTTP 故障基线对应空父请求头，其他拒绝分支由 Rust 回归验证。400 ms 是脚本的观测窗口。未出现有效上传时仍按[原有的 30 秒选路期限](2026-12-14-issue461-transport.md)处理。

## 处理顺序

```text
server/src/
├── api/cursor/
│   ├── handlers.rs          # 本地首包登记前检查序号、会话和父请求头
│   └── bidi.rs              # 在连接接受本次上传后统一提交关联信息
└── cursor/transport/
    ├── handle.rs            # 在同一把锁内核对会话、父任务和图片会话身份
    └── registry.rs          # 已有职责，登记连接、唤醒等待订阅并管理连接序号
```

```text
BidiAppend → 选择本地模型 → 校验首包
  ├─ 无效 → 400，等待者继续等待，不创建连接
  └─ 有效 → 取得或登记连接 → 检查本次上传与既有绑定
       ├─ 冲突 → 400，已有连接和身份保持原值
       └─ 一致 → 补齐缺失字段 → 按序进入会话运行时 → 模型
            → 工具回执和检查点 → SQLite → RunSSE 终止帧
```

[连接绑定](../../../server/src/cursor/transport/handle.rs)的锁只覆盖同步检查与更新，发送队列和网络调用不持锁。首次模型请求未携带图片身份与尚未发起模型请求分别表示，重传不会替换首次图片服务设置。普通无元数据回执跳过绑定。官方上游转发路径不变。已有运行不会因为一个冲突包被关闭，也没有新增重试或自动改写 ID 的逻辑。

## 父子任务对照

[复现脚本](reproductions/issue477_admission.py)调用本机独立服务。父模型发出一个前台 Task，脚本取得服务端生成的 SubagentArgs，先让子请求的 RunSSE 等待，再注入一份无效首包。有效重试均不带用户消息 ID。子模型发出 UpdateCurrentStep 并返回终答。脚本把终答作为 SubagentResult 回传，父模型据此继续回答。

| 首包无效字段 | 有效重试使用的父请求头 | 按工具 ID 关联子任务进度 | 父任务收到终答 |
| --- | --- | --- | --- |
| 空父请求 ID | 仅工具调用 ID | 是 | 是 |
| 空会话 ID | 仅父请求 ID | 否 | 是 |
| 负序号 | 两头齐全 | 是 | 是 |
| 空父工具调用 ID | 均缺省 | 否 | 是 |

没有工具调用 ID 时，不根据文本猜测关联关系。脚本核验原始检查点字段、两条历史的前缀、父子各自的工具调用 ID 和结果，以及数据库中的运行状态。每组父子任务共四次模拟模型请求，父子各一条已完成的 Run。独立子任务对照不生成进度工具，每组只发出一次模型请求。

真实运行了开发服务、HTTP、BidiAppend、RunSSE、临时 SQLite 与工具分发。客户端的重试、子请求构造、KV 回执与结果转交由脚本驱动。没有验证真实客户端会自动重试，也不能确定原作者卡住时发送了相同输入。未使用正式数据库或账号。

## 回归与复跑

[子代理准入](../../../server/tests/subagent_admission.rs)、[首包与订阅](../../../server/tests/bidi_startup.rs)和[图片会话](../../../server/src/cursor/tools/image_generation/tests.rs)均覆盖冲突保护。两个并发上传使用不同的会话 ID 和父工具调用 ID，重复 20 次，每次一个请求成功、另一个被拒，绑定的两项均来自成功请求。

最终脚本的独立子任务 4 组通过，父子任务 4 组各 3 轮共 12 次通过。先前使用初版脚本验证的场景不重复累计。Rust 全工作区 64 个目标、1,377 项通过，零失败、零忽略。按目标和用例名核对，上轮 1,371 项全部保留，新增 5 项子代理准入和 1 项本地首包回归。全工作区严格 Clippy、格式及差异检查通过。

本机需要 Rust、Python 3 和 protoc。若 protoc 不在 PATH，设置 PROTOC 与 PROTOC_INCLUDE。

```sh
cargo test --offline --locked -p cursor-server --test subagent_admission --test bidi_startup --test error_lifecycle --test interrupt
cargo build --offline --locked -p cursor-server --bin cursor-server
python3 -B docs/history/issues/reproductions/issue477_admission.py --direct
python3 -B docs/history/issues/reproductions/issue477_admission.py
```
