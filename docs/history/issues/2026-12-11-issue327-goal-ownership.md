# #327：目标动作的持久化归属校验

2026-12-11，基线 `84d1f93e`。上一轮已拒绝迟到清除通知，本轮再独立复现目标通知的两项归属缺口；新增补丁仅本地，#327 保持部分完成。原 CreateGoal 缺失问题及已发布功能范围见[原实现](2026-11-27-issue327-goal-mode.md)，迟到清除见[前序补修](2026-12-11-issue327-stale-clear.md)。

## 两项失败基线

均通过生产 Transport、临时 SQLite 和 FakeProvider 复现；没有使用真实 Cursor：

| 场景 | 修复前实际结果 | 预期 |
| --- | --- | --- |
| 创建归属 goal-session 的目标；通知的请求与传入 GoalState 同时改成 different-session，并请求暂停 | 只校验传入 GoalState，已保存的原目标被暂停 | 返回已保存 ACTIVE 目标，不运行模型、不写入变更 |
| 创建根目标；带 subagent_type_name 的通知省略 goal_state，其他检查点字段相同 | 在检查子代理前进入清除分支，根目标被删除 | 子代理不能清除根目标 |

新增两项测试分别在未修改生产代码时失败：第一项返回 PAUSED 而非 ACTIVE，第二项返回 None 而非原 GoalState。两者不是原 #327 beta5 缺少工具的复现，也不能证明正常 Cursor 已发送过这种通知。

## 当前处理路径

```text
server/
├── src/cursor/goals/action.rs          # 目标通知的归属校验与状态转换
└── tests/tool_presentation/goals.rs    # 生产传输层下的会话与父子边界回归

GoalContinuationAction + 客户端检查点
  → 读取数据库中的当前目标与历史
  → 子代理通知：直接返回已保存状态
  → 请求会话不拥有已保存目标：直接返回已保存状态
  → 校验传入目标或当前历史上的清除动作
  → 合法根会话的暂停/清除/续跑
  → 持久化或启动下一轮模型请求
```

原来的子代理检查移到可选目标字段分支之前，并校验已保存目标的归属。`owns` 的既有语义保持不变：有 agent_session_id 时按会话 ID，无该字段时按 conversation_id；没有新增账号认证机制或改变普通用户消息的处理方式。

测试辅助函数增加请求配置入口，用于明确构造两类通知。归属测试另验证合法所有者随后省略检查点仍能正常续跑，目标仍归属于 goal-session；拒绝的通知不增加模型请求。此前工具栏恢复、清除、迟到通知、压缩和重复续跑测试继续保留。

## 验证与边界

目标专项 **16 通过、0 失败**；最终服务端全量 **1072 通过、0 失败、51 项既有忽略**，包含两项新增归属回归。全服务端/all-targets Clippy、格式、差异检查通过；未重跑桌面 crate，不称为完整工作区验证。

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --test tool_presentation goals::
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo clippy --locked -p cursor-server --all-targets -- -D warnings
cargo fmt --all -- --check
```

测试只覆盖服务端目标通知的归属约束，不能作为跨账号权限审计，也未验收真实 Cursor 自动通知、父子代理 UI 或真实模型。普通用户输入的检查点接纳不在本次生产改动范围。没有修改数据库结构、协议、安装版应用或正式数据。

主表仍为 13 已完成、49 部分完成、38 未完成，另有 6 项补充。未推送、触发 Actions 或发布。
