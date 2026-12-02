# PR #512 / Issue #389：自动审批边界审查

日期：2026-12-03。来源 [PR #512](https://github.com/leookun/cursor-byok/pull/512)，固定 head `08f5c335c6a00271aa58b8a35bf4f97f68ab27d6`、base `eb7c270022c5cd8d831307adf571a78542d1c676`；关联 [Issue #389](https://github.com/leookun/cursor-byok/issues/389)。PR 为 OPEN、非草稿，12 个文件；本次读取未见 reviews、普通评论、行内评论或 check runs。

## 结论

**不原样采用；需求仍待独立实现。** 当前 fork 有原生审批字段和 WebFetch 审批生命周期，但没有该 PR 的模型审查器，也没有声明 `supports_smart_mode_classifier`。本次发现的问题属于候选补丁，不代表当前公开版本已经启用了这些放行路径。

后续只读核对 Cursor 3.31.15，补充模式、实际沙箱策略、人工审批重试、Ask 只读和强制提示 Hook 的边界；见 [当前客户端静态契约](2026-12-03-pr512-native-contract.md)。该核对没有新增生产实现，也不计作真实客户端验收。

原补丁自带 12 项 Auto-review 测试全部通过；新增七项边界检查为 **1 passed / 6 failed**。失败归为下列三类：

| 触发条件 | 实际观察 | 采用前必须满足的条件 |
| --- | --- | --- |
| Shell 命令、WebFetch URL 或 MCP 参数超过 8,000 字符 | 审查输入只包含前缀；Shell 的完整尾部仍在执行消息中，`Allow` 会给完整请求设置 `skip_approval=true`。三个用例分别复现命令尾部、URL 合成数据和 MCP 目标丢失 | 完整动作进入审查；超过审查预算则保留人工审批，不能用前缀替代完整动作的授权 |
| 模型给出 allow JSON 后直接 EOF，或以 `Done(Length)` 结束 | `classify` 不要求正常完成；两个合成流均被接受为 `Allow` | 正常结束且得到完整有效裁决才可放行；异常/截断结果转人工审批 |
| 审查模型很快返回，而工具卡片尚在调用方待发消息中 | 独立 `tokio::spawn` 直接 `TransportHandle.emit`；阻止自动执行的审批请求已进入输出流，但工具卡片仍未发布 | 卡片和审批/执行请求由同一输出所有者按序发布；中断时废弃尚未发出的请求 |

第一类对应候选 `auto_review.rs` 的 `input`、`bounded`、`truncate` 和 `apply`；第二类对应 `classify`；第三类对应 `AutoReviewer::start` 与 `ToolDispatcher::start`。源码顺序问题由隔离调度复现，**没有验证真实 Cursor 是否因此显示错误卡片**。异常流测试使用 Provider trait 的合成事件，**没有宣称已复现某个真实供应商的断流**。

## 输入到执行的实际路径

```text
候选 PR #512
RequestContext 的 Auto-review 标志与用户规则
  → 会话内存状态 → 当前 Run 的 ExecContext
  → 创建工具卡片，暂存在 DispatchedTool.messages
  → 预留 Exec / Interaction ID
  → 独立审查任务（最长 30 秒，同一 Run 的模型）
      → 截短的动作输入 → 裁决
      → 检查 ID 仍待处理 → 直接写 Transport 输出
  → 调用方稍后发布工具卡片

当前 fork（未采用候选）
工具调用 → codec → 默认保留客户端审批
  → 客户端批准/拒绝 → 对应工具的结果处理
WebFetch → 原生交互审批 → 批准后才取缓存/发起请求
```

后续实现应沿当前模块分工接入：

```text
server/src/cursor/
├── compile/run.rs                       # 读取该次 Run 的客户端配置与权限
├── tools/codec/                         # 将已确定的审批状态编码为客户端消息
├── tools/runtime.rs                     # 运行中的工具所有权、中断和待发消息
├── tools/tool_call_dispatch/interaction.rs # WebFetch 批准后才继续网络/缓存操作
└── conversation/output.rs               # 按序发送卡片和执行/审批消息
```

独立审查调用应保持会话历史不变；不能把审查提示词或裁决写回既有 provider 前缀。恢复会话、配置改变、取消、超时、重复通知和迟到结果都需要单独验证。真实 Cursor 的 Auto-review、明确拒绝与人工批准仍是最终验收项。

## 复现方法与证据

用本地已有的精确 base 导出隔离源码，再应用 GitHub 返回的 12 个文件补丁；逐个计算 Git blob SHA，全部与 GitHub 文件记录一致。先跑原补丁的 12 项测试，再将 [附加回归](2026-12-03-pr512-auto-review-audit-regression.rs) 追加到隔离副本的 `server/src/cursor/tools/auto_review.rs`。除附加测试外，没有改动候选代码。

```sh
CARGO_TARGET_DIR=/Users/renhao/works/cursor-byok/target \
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  --package cursor-server --lib cursor::tools::auto_review::tests::

CARGO_TARGET_DIR=/Users/renhao/works/cursor-byok/target \
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  --package cursor-server --lib cursor::tools::auto_review::audit_regressions::
```

第二条命令在上述候选 head 上预期失败，是采用前的契约检查；归档测试不进入本 fork 日常 Cargo 测试目标。所有命令、URL 和 MCP 参数都只是合成数据，没有执行 Shell、抓取网页、调用 MCP 或消耗真实模型账号。

在本 fork PR #100 head `984aa9f3fce540c3db09b1ba5773e8775bdd17c3` 上执行 `git apply --check`，六个现有文件的上下文冲突；该检查没有写入生产源码。当前主线保留原有审批保护，未合入候选，也未修改正式 Cursor 安装。

[结构化证据](2026-12-03-pr512-auto-review-audit-evidence.json)包含源文件 SHA、复现计数、日志摘要与验证范围。
