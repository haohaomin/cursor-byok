# Issue #477：当前子代理准入复核

2026-12-12，当前 checkout `0e7743d3`。上游 [#477](https://github.com/leookun/cursor-byok/issues/477) 与 [PR #484](https://github.com/leookun/cursor-byok/pull/484) 仍 OPEN。原作者只询问维护者贴出的 `Cursor subagent request must include both parent headers` 是否对应自己的故障，没有提供本机日志或确认升级后恢复。

## 当前验证

`cargo test -p cursor-server --test subagent_admission -- --nocapture`：**13 passed, 0 failed**。

覆盖父请求头/父工具头单独缺省、空父头拒绝、根 Run 缺省 `message_id` 仍拒绝、无 ID 子代理重试去重、父进度保留，以及自定义角色正文选择、清空、追加、自动压缩和 SQLite 重开恢复。

当前实现的自动化证据支持协议修复仍有效，但没有证明原作者的卡住现象就是该准入错误，也没有覆盖真实 Windows Cursor、真实 Agent UI、升级后的安装包或外部模型。

结论：#477 保持部分完成；本轮仅更新验证记录，未推送、触发 Actions 或发布。

2026-12-14 [后续本地首包验证](2026-12-14-issue477-admission.md)复现并修复了无效本地首包仍登记连接及已有连接绑定部分更新。未确认与原作者的故障为同一原因。
