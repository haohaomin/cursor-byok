# #244 后台批次通知的交付和历史归属

2026-12-14，基线 `111231ca`，分支 `codex/issue318-status`。开发版已修复项目消息误去重、同一批次的显示合并、运行中通知丢失归属，以及批次携带的工具和提醒被丢弃。只改本地工作树。

[上游 #244](https://github.com/leookun/cursor-byok/issues/244) 与 [PR #245](https://github.com/leookun/cursor-byok/pull/245) 仍开放。原提案针对 Cursor 3.14.7。本轮按已安装的 3.34.8 核对接收端，未采用旧版 Go 补丁。原生发信、完整项目协调、跨端 UI 仍待验，保留部分完成。

## 先复现后修改

| 隔离输入 | 修改前观察 | 当前回归要求 |
| --- | --- | --- |
| 同一任务的两条项目消息，时间和正文相同、thread_id 不同，中间关闭并重开数据库 | 第二个线程被当作重传，模型请求共 1 次 | 两个线程分别投递，倒序重传仍共 2 次 |
| 一批包含两个子任务完成通知 | 最终检查点仅有 1 个 Turn | 实时显示与检查点各有 2 条，线程和工具 ID 逐条匹配，仅末条包含共享的回复 |
| 同一批次 A、A、B | invalid_argument 整批拒绝 | 原样重复的 A 只投递一次，B 仍送达 |
| 批次第 3 号字段带有 MCP 工具 | 模型工具列表缺少该工具 | 使用批次所带的上下文，无额外请求上下文的 Exec |
| 批次带提醒，末尾另有仅记录状态的通知 | 模型收到 0 次提醒 | 最后一条可见通知收到 1 次，状态通知不唤醒模型 |
| 父任务已在生成，另一连接提交工作消息 | 第一阶段修复后父连接仍只显示 1 条 | 父连接显示两条，各自持有对应回复，通知连接仅确认接收，原运行继续 |

额外验证了冲突情况。同一批次、同一完成身份却给出不同终态时，整批拒绝，未确认也未消耗后续修正批次。重复的完成通知仍按任务身份判断；工作消息和项目消息则按原因、时间、线程、标题、内容、输出路径、状态与通知上下文区分。批次顺序和连接 ID 不参与去重。没有新增数据库表或迁移。非终态事件的身份算法发生变化，旧构建已消费的同一非终态消息若在升级后再次送达，可能再次显示。本轮重启重放验证使用同一开发版本。

## 归属和时序

```text
protocols/cursor/agent_v1.proto                # 批次提醒、上下文及通知的工具关联字段
server/src/cursor/
├── compile/
│   ├── context.rs                            # 优先接收当前上下文，缺省时才向客户端请求
│   ├── insert_messages.rs                    # 验证、去重和逐条编译，提醒落在末条可见消息
│   ├── run.rs                                # 配对模型消息和显示消息，保留原有顺序
│   └── action.rs                             # 交接时随批次传递原生通知
├── conversation/
│   ├── pending.rs、registry.rs                # 按当前运行和事件 ID 寻找待确认的通知
│   ├── runtime/generation.rs                  # 空闲时启动后续运行，继承已排队的消息
│   └── output.rs                             # 消息提交后由拥有该运行的连接发布显示更新
└── checkpoint/
    ├── builder.rs、turns.rs                   # 保存每条通知的 Turn、用户内容和步骤引用
    ├── steps.rs                              # 切换消息前结清前一段输出
    └── tool_recovery.rs                      # 后续工具恢复时选取最新的消息
```

```text
通知到达 → 校验原始批次 → 更新后台状态 → 排除已消费和不可见项
  ├─ 没有新消息 → 确认接收，无模型请求
  ├─ 父任务空闲 → 逐条追加消息 → 一次模型续答，回复属于末条
  ├─ 父任务运行中 → 保持当前运行 → 提交事件 → 原连接追加消息 → 续答
  └─ 正在摘要 → 保留原消息和显示信息 → 后续普通运行接手
```

首次编译可用批次的内联工具定义。已在进行中的模型请求仍沿用所属运行的工具目录。后台通知不会凭空追加整份工作区上下文。模型请求历史保持原前缀，显示消息与模型消息不共用一个拼接后的批次 ID。

## 对照证据

- Cursor Desktop 3.34.8 的 `UserMessage.SimulatedMessageMetadata.tool_call_id` 是字段 8。批次 `system_reminder` 和 `request_context` 分别为字段 2、3，用户消息的 `thread_id` 为 17。Workbench SHA-256 为 `73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9`。
- [Agent Host 隔离脚本](reproductions/issue244_notifications.mjs)从 `9972.js` 提取通知处理方法、批次分配、线程和工具关联函数。SHA-256 为 `5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c`。REA CLI 解析 6 段，0 失败，证据 `ev_67c2433d190282261670036ea713949f96a88b2bed920ee465de6e0f10fc58e0`。普通会话和根项目各 4 组通过。模拟了资源、格式化、消息 ID 生成及存储依赖，隔离结果用于确认交付顺序和字段，不用于推断客户端重传策略。
- [本机 HTTP 脚本](reproductions/issue244_notifications.py)分别以 Chat 和 Responses 接口运行独立的本机服务与临时 SQLite。每组按顺序发送 A、A、B，随后 B、A，再发 C、B。三个线程正文和时间相同，每批附带仅记录状态的通知。两组都只看到 A、B、C 各一次，实际模型请求累计分别为 1、1、2。检查点中的三条消息与实时消息逐字段核对，两份回复属于 B、C，工具列表一致，第一轮历史是第二轮的完整前缀。服务端及 Connect 传输真实运行，客户端和模型为模拟端。
- 运行中收信与数据库重开后跨线程重传两项各重复 5 次，全部通过。使用明确的队列信号启动回复，取消了测试原来的固定 50 毫秒等待。通知、摘要与交接专项 27 项通过。
- 全工作区 64 个测试目标共 1,387 项通过，0 失败，0 忽略。逐名比对保留上轮全部 1,381 项，新增 6 项回归。全工作区 Clippy 严格检查、格式检查和文档链接检查均通过。

```sh
cargo test --offline --locked -p cursor-server --test conversation_delivery -- worker_notifications summary_notifications summary_handoff
cargo build --offline --locked -p cursor-server --bin cursor-server
node docs/history/issues/reproductions/issue244_notifications.mjs
python3 -B docs/history/issues/reproductions/issue244_notifications.py
```

HTTP 脚本要求可用的 protoc 和标准 include，可指定 `PROTOC` 和 `PROTOC_INCLUDE`。本轮未连接正式账号、修改正式应用、发送真实跨代理消息或重跑长时 Shell。不能据此认定 #337 的队列卡住、#155 的长任务超时或 #379 的供应商报错已解决。另见[跨代理投递边界](2026-12-11-issue244-send-to-agent.md)和[摘要期间的交接修复](2026-12-14-issue155-337-turn-end.md)。
