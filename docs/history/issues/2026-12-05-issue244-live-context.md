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
│   ├── conversation/inputs.rs             # 在内部续跑间保留输入身份与待确认状态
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

定向回归覆盖四种输入入口、相同/变化/回退快照、检查点 Resume、空 Hook、系统注入、缓存和缺失规则、手动摘要保留、取消、替换及迟到响应、原 Run 结束后自动续跑及最新执行限制、交付顺序、冲突身份和事务回滚。最终冻结代码的完整工作区 64 个 suite：1078 项通过、0 失败、51 忽略；新增 16 项回归。Clippy（workspace/all-targets，`-D warnings`）、格式及差异空白检查通过。初次 Clippy 指出测试构造中一个冗余 Default，删除后复测通过，未放宽检查。

本轮没有运行真实 Cursor UI 或外部 LLM。客户端省略 Hook 字段仍按完整快照处理，没有猜测“缺省即保留”；跨代理协调、真实 Agent Store 挂载/冲突、其他平台和远程工作区保留原有验收边界。#155 的 20 分钟测试未执行。

## 交付

代码与本地自动化验证已完成，交付状态以后续记录为准；尚未标记合入或发布。
