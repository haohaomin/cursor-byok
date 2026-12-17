# #327：迟到清除通知误删新目标

2026-12-11，基线 `df4b1e13`。目标工具已实现，但本轮独立复现旧清除通知删除新目标的生命周期缺口；生产代码已加检查点匹配保护。新增补丁仅本地，真实 Cursor 目标界面仍待验收，#327 保持部分完成。

[上游 #327](https://github.com/leookun/cursor-byok/issues/327) 本轮只读核对仍 OPEN，正文为 beta5 缺少 CreateGoal，维护者评论称后续支持。既有 PR #65 / v1.2.13 已交付创建、更新和自动续跑协议，见[原实现与发布记录](2026-11-27-issue327-goal-mode.md)。本轮缺口不等同于原版本缺少工具。

## 复现与修复

```text
旧目标创建 → 客户端清除（检查点中移除 goal_state）
  → 用户创建新目标 → 新目标与历史持久化
  → 旧清除通知重传
    修复前：直接删除当前目标，新目标丢失
    修复后：旧历史与当前检查点不匹配，返回当前目标与历史
  → 关闭传输层、重开 SQLite → 省略客户端检查点恢复新目标
  → 基于最新检查点清除 → 正常移除目标
```

新增 `stale_toolbar_clear_cannot_remove_a_replacement_goal` 在生产修改前失败：期望保留新 GoalState，实际为 None。初次夹具试图调用私有 checkpoint 读取方法导致编译错误，修正夹具后取得上述行为失败；编译错误不计为生产故障。

当前清除通知通过缺省 `goal_state` 表达，没有目标 ID，因此不能证明它针对当前目标。现在只有 `root_prompt_messages_json` 和 `self_summary_count` 与保存的检查点一致时才应用清除；否则只确认并返回最新状态，不调用模型、不覆盖已保存历史。该行为也意味着基于过期历史的清除不会生效，客户端应在最新检查点上操作。

```text
server/
├── src/cursor/goals/action.rs          # 校验清除动作所依据的历史，持久化有效状态
└── tests/tool_presentation/goals.rs    # 经 Transport 验证通知重传、数据库重开与当前清除
```

未改变模块边界、协议或数据库结构。测试同时验证旧通知返回完整最新历史、重开 SQLite 后目标 ID 保持一致、当前清除可用；模型请求总数为 5（两次目标创建各两轮，重开后续跑一轮），清除通知不产生模型请求。

## 验证与边界

目标专项初版 14 项通过。最终服务端全量 **1070 通过、0 失败、51 项既有忽略**，进程退出码 0；其中 `tool_presentation` 为 43 项，包含数据库重开后的新增回归。规则测试断言清理后另跑专项 9 项通过，不重复计入 1070。全量执行期间唯一后续代码变更为该等价测试断言清理，生产代码保持不变。

全服务端/all-targets Clippy、格式与差异检查通过。未将结果称为完整工作区验证：本轮未重跑桌面 crate。

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --lib rule_scope_tests
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo clippy --locked -p cursor-server --all-targets -- -D warnings
cargo fmt --all -- --check
```

全服务端 `--all-targets` Clippy 首次发现上一轮 #55 测试的 `cloned_ref_to_slice_refs` 提示；仅将该断言的克隆数组改为借用切片，未修改 #55 生产逻辑，重跑 Clippy 已通过。此前 #55 报告的 lib 与指定集成目标 Clippy 通过仍成立，但没有覆盖 lib test 的这条提示。

真实 Cursor 的自动通知、工具栏点击和模型行为未验收；临时数据库、生产 Transport 与 FakeProvider 只能证明上述受控协议路径。本轮没有操作安装版应用及其数据，未推送、触发 Actions 或发布。主表完成符号不变，仍为 13 已完成、49 部分完成、38 未完成，另有 6 项补充。
