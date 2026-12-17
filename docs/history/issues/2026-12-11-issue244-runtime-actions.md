# #244：运行中未知 ConversationAction 的错误边界

日期：2026-12-11。当前代码此前在已有 Run 期间收到未实现的 `ConversationAction` 时只写 warning 并继续，客户端既没有收到错误，也无法区分“已处理”和“服务器不支持”。本轮先添加失败回归复现该行为，再修复为向活动 Run 发送明确协议错误。

## 数据流

```text
AgentClientMessage::ConversationAction
    → server/src/cursor/conversation/runtime.rs
    → 已实现动作：继续既有运行时路径
    → 未实现动作：Run 结果通道 → invalid_argument EndStream
```

未实现动作包括 `ResumeAction`、`SummarizeAction`、`ShellCommandAction`、`StartPlanAction` 等。它们仍未实现；改变的是失败语义：活动 Run 收到这类动作时结束为 `invalid_argument`，消息中包含动作名称，例如：

```text
unsupported runtime ConversationAction: ResumeAction
```

没有活动 Run 时仍只记录 warning，因为此时没有可交付的 Run 结果通道；没有伪造成功结果，也没有把未实现动作映射成已有 Task/注入语义。

## 验证

新增回归 `unsupported_runtime_action_fails_the_active_run_explicitly`：

- 修复前失败：结束帧没有 `error.code`（旧行为只是继续运行）；
- 修复后通过：结束帧为 `invalid_argument`，错误消息保留动作名称；
- provider 只收到原始模型请求一次，没有重试或伪造第二轮。

定向验证：

```text
cargo test --locked -p cursor-server --test interrupt
24 通过、0 失败
```

全量验证：

```text
cargo test --locked -p cursor-server --all-targets
1,078 通过（538 单元 + 540 集成）、0 失败、51 忽略
58 组 test result 汇总，来源 /tmp/issue244-runtime-all.log

cargo clippy --locked -p cursor-server --test interrupt -- -D warnings
通过

cargo fmt --all -- --check
通过
```

## 与 #244 的关系和边界

这是 #244 运行时协议错误边界的独立修复，避免客户端静默等待或把未实现动作当作成功。它不实现跨代理 `SendToAgent` 投递、父代理/项目会话路由、完整协调器或真实 Cursor UI；这些边界仍见[通信契约核查](2026-12-11-issue244-send-to-agent.md)。本轮未触发 GitHub Actions、未发布，也未操作安装版应用。
