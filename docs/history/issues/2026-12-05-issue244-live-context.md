# #244 续修：运行中追加消息的完整上下文

**已复现并修复：对话运行中追加用户消息时，文字可以到达模型，但本次携带的会话 Hook、规则等请求上下文被丢弃。** 同时补齐上下文加载跨越 Run 结束、取消和替换时的交付边界。该修复是 #244 的局部进展，完整 Agent Store 和项目编排仍未完成。

## 失败基线

基线 `ac82d1f274897d83410ed7fbb71e5827b0bdfea5`，包含已发布的 v1.2.64 修复。

- 普通运行中 `UserMessageAction` 和 `InjectContextAction` 的内联、动态上下文均未投影到模型；外层 `request_context_parts` 在转发时丢失。
- 在上下文回传期间，原 Run 已正常结束：本次输入进入待处理队列，但没有自动启动后续 Run，也没有 Delivered 确认。
- 内部续跑最初沿用 Run 启动时的执行配置：追加输入携带的新 `admin_command_denylist` 在后续 Shell 请求中变回空列表。补修后保留最新原生执行配置，内部续跑仍禁用旧的自动审批授权。
- 上下文加载期间替换 Run：旧加载 future 被取消后仍占用等待位置，新请求报 `Cursor request context is already being loaded`。

前一版本的三个独立失败探针及本轮正式失败回归均保留在本机忽略目录，见[结构化证据](2026-12-05-issue244-live-context-evidence.json)。这些是合成协议、真实传输 actor、真实 SQLite 和本地 FakeProvider 证据，不是 Cursor UI 或外部模型验收。

## 实现与所有权

```text
server/src/
├── cursor/
│   ├── compile/context.rs                 # 解析本次内联/动态快照与静态 Blob
│   ├── compile/context_projection.rs      # 统一新 Run 和实时快照的附加上下文
│   ├── conversation/runtime.rs            # 转发完整输入；原 Run 结束后启动内部续跑
│   ├── conversation/output/injection.rs   # 编译上下文/用户批次，先入队再等待回执
│   ├── conversation/inputs.rs             # 在同一传输的内部续跑及显式替换间保留输入身份与确认状态
│   ├── services/context_sync.rs           # 加载缺失上下文；取消释放、按编号匹配响应
│   └── protocol/message_ids.rs            # 上下文与工具共享同一传输内的编号分配
├── run/messages.rs                        # 提交时去重并原子保存上下文/用户批次
└── store/checkpoints.rs                   # 恢复包含多条消息的原子检查点
```

```text
ConversationAction（内联或动态上下文 + 用户消息）
  → 加载静态上下文（若缺失则请求客户端）
  → 编译 request-context + runtime 两条候选消息
  → 按收到的顺序入队
  → Run 提交时比较最新上下文
  → SQLite 同一事务保存整个批次
  → 发布检查点及 Delivered / UserMessageAppended
  → 后续模型请求

加载期间原 Run 正常结束
  → 会话内存保留待交付批次、确认状态及最新执行限制 → 内部新 Run → 初始批次提交 → 确认并继续模型

取消或替换 Run
  → 释放旧上下文等待位置 → 新请求使用新编号 → 迟到旧响应被忽略
```

当前上下文变化使用追加事件表达，旧历史和系统提示词不重写。相同快照不重复；A→B→A 保留三次变化；迟到重试不会把已省略的旧 A 重新追加到 B 后。静态规则可从本地 Blob 读取或经客户端回填，动态 Hook 保留本次输入值。批次写入失败时，上下文与用户消息一起回滚。Queued 表示进入会话内存队列；Delivered 对应消息已经写入 SQLite，不把尚未提交的内存队列称为崩溃后可恢复。

`output.rs` 中的输入处理迁入 `output/injection.rs`；删除固定 Exec ID 0 的上下文关联方式，改用与工具共享的编号。没有修改数据库 schema、供应商协议或新增依赖。

## 验证与边界

定向回归覆盖四种输入入口、相同/变化/回退快照、检查点 Resume、空 Hook、系统注入、缓存和缺失规则、手动摘要保留、取消、替换及迟到响应、原 Run 结束后自动续跑及最新执行限制、交付顺序、冲突身份和事务回滚。首版冻结代码的完整工作区 64 个 suite：1078 项通过、0 失败、51 忽略；新增 16 项回归。Clippy（workspace/all-targets，`-D warnings`）、格式及差异空白检查通过。初次 Clippy 指出测试构造中一个冗余 Default，删除后复测通过，未放宽检查。

本轮没有运行真实 Cursor UI 或外部 LLM。客户端省略 Hook 字段仍按完整快照处理，没有猜测“缺省即保留”；跨代理协调、真实 Agent Store 挂载/冲突、其他平台和远程工作区保留原有验收边界。#155 的 20 分钟测试未执行。

## PR #128 审查续修

首版提交 `f931a97371559a56bddc40810c2eca0cb81f4889` 的本地 1078 项通过；三平台云端 Clippy 因新版 Rust 弃用 `AtomicU32::fetch_update` 而失败。编号分配改用现有 parking_lot 的短时互斥计数，保留唯一性和耗尽检查，没有压制警告或引入版本兼容分支。

| 审查项 | 复核和处理 |
| --- | --- |
| 迟到注入无交付或拒绝（4811568828） | 已复现：TurnEnded 后收到注入，最终既无 Delivered 也无 Rejected。已结束的目标明确返回 Rejected，要求新回合提交；输出循环关闭接收端并拒绝尚未处理的动作，避免结束竞态静默丢失。仅依据 RunPhase 提前拒绝会误拒已经加载中的输入重传，已通过失败回归修正为按接收状态处理。已经开始加载并接受的输入仍走内部续跑。 |
| 已保存输入重放（4811568837） | 已复现：重连重放同一输入意外再次调用 Provider。交付前先核对持久化事件，直接确认，避免重新编译时间戳、打断工具或重新调用模型；待处理初始批次即使已保存，也发布可确认的检查点。 |
| 替代 Run 接管排队消息漏确认（4811568840） | 已复现 Delivered 为 0。输入身份现在属于同一传输中的会话，在显式替代 Run 间保留；Queued 在批次实际入队后发送。回归同时确认旧输入、新用户输入及最新上下文均进入后续模型请求。 |
| A→B→A 只检查数量（4811568844） | 已加强现有回归，逐条检查 A、B、A 正文并排除错误标记，同时保留完整历史前缀与系统提示词断言。 |
| 正常结束会取消 Tasks（4811568835） | 与当前路径不符：TurnCompleted 进入等待且不取消 Tasks；只有 Transport 失败/取消/终止关闭分支取消。正常加载交接回归通过，不移除取消保护。 |
| take_pending 与 activate 间隙（4811568833） | 未在本轮单传输 live 输入路径复现：内部续跑先等待 previous.finished，旧 Output 已结束；新 Output 在 activate 后才消费 runtime_actions。跨传输 registry 并发交付不是本轮已验证的边界，保留后续调查，不称为并发交接全面通过。 |
| 匹配时保留已省略上下文（4811568841） | 当前调用链不传入未去重的 live 候选：compile::prepare 先投影/去重再调用前缀匹配，实时批次直接走 Run 提交。既有重试/恢复及新增持久化重放通过；Store 匹配保持规范消息语义，不重复实现提示词去重策略。 |

新增三项交付回归，Hook 套件 27 项通过；审查补修后的工作区 64 个 suite、1081 项通过、0 失败、51 忽略；末次收尾重传修正另经 27 项 Hook/交付定向复测，最终代码 Clippy、格式和差异空白检查通过，总计新增 19 项回归。未发送公开审查回复或触发评论。

## 交付

[PR #128](https://github.com/haohaomin/cursor-byok/pull/128) 已合入，合并提交 `4ecee0fd3cb410029f3c28e3bd7fad8959399d01` 与最终测试 head `c9dc2b6f2d932cd80a75b08f7994aea09a51c819` 文件树一致。最终分支、PR、Docker 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47537622030) 全部成功；最终代码 Linux 工作区 61 个 suite、1079 passed、0 failed、51 ignored，插件生命周期 Linux/macOS 120 项、Windows 119 项通过。本地 macOS 工作区结果为 1081 项，平台覆盖不同，未混为同一统计。

首轮云端 Clippy 的弃用警告已修复；最终分支/PR/主线检查直接通过。审查发现、已修复项和未覆盖的跨传输边界按上表保留，不将检查成功描述为没有审查发现。

[四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47539089862) 完成，v1.2.65 为正常 Latest；发布提交 `008e830a133d3388c919283e103fcc06b2738ee6` 仅更新五个版本文件。20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单已实际下载核验，中文说明已回读。没有安装或运行下载包，本次实时上下文修复的真实 Cursor UI、外部模型和跨传输并发验收仍未完成，#244 保持部分完成。

[发布证据](../releases/2026-12-06-v1.2.65-evidence.json)。
