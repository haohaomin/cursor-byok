# #133 编辑器 Edit Selection 的连接错误

2026-12-14 核对[原帖](https://github.com/leookun/cursor-byok/issues/133)及[唯一截图](https://github.com/user-attachments/assets/da5ab56d-00d5-4591-bb86-62950a211d9c)。截图为编辑器内的 `Edit selected code` 输入框，下拉项为 `Edit Selection`，提交区显示 `Connection Error` 和复制请求 ID 的入口。标题提到 3.6。上游仍开放，无评论和关联关闭 PR。

这条报告可以定位到编辑器选区。另一个 [#36](2026-12-14-issue36-shortcut.md) 明确提到了终端生成命令。两者都缺少当次 RPC 和代理日志。截图没有展示用户按了哪个快捷键、模型 ID、路由或 HTTP 状态，无法据此确认请求经过 BYOK。

## 现版入口

Cursor 3.34.8 的[快捷键复跑](reproductions/issue36_shortcut.mjs)在 Desktop 和 Glass 两个包中各通过六次命令派发。注册条件排除 Glass。旧编辑命令别名经 `cursor.cmdK.redirectToChat` 请求打开 Agent。接着在 Desktop 隔离运行[两个 Open Chat 动作](reproductions/issue133_open_chat.mjs)，用模拟服务记录是否请求插入新选区。

```text
旧编辑命令 → aichat.newchataction → composer.startComposerPrompt2
  ├─ 聊天已聚焦，普通侧栏 → 隐藏侧栏
  ├─ 当前聊天隐藏且保留代码或终端选区 → 打开，insertSelection=false
  └─ 其余已测普通聊天状态 → 打开，insertSelection=true
用户在聊天中提交 → AgentRunRequest → BYOK 编译本轮选区与附件 → 模型
```

十组覆盖聊天显示或隐藏与已有代码、终端、两种选区或均无选区的组合，另含不在已选聊天列表以及侧栏聚焦。前八组使用同一条已有聊天、未聚焦、无后台 Agent 的条件。动作只请求打开或隐藏聊天，未观察实际插入、编辑器修改或网络发送。不能把该结果外推到 3.6 的行内面板。

```sh
node docs/history/issues/reproductions/issue36_shortcut.mjs
node docs/history/issues/reproductions/issue133_open_chat.mjs
```

脚本固定安装包 SHA-256。用本机 REA CLI 6.9.0 静态解析两个动作的提取片段，解析错误为零，证据 `ev_3b08c9daa46a4a2a1b66a8ad35b02cb62688f6b3a72559cbb1f8578902465a37`。未启动或修改正式客户端。外部服务行为由替身提供。

[代码选区的行列传递](2026-12-14-issue244-task-dispatch.md)和[文件与目录附件](2026-12-14-issue104-attachments.md)只覆盖 Agent 已经收到的字段。验收原故障仍需在出现该面板的版本中将同次请求 ID、RPC、服务端路由和插入结果对齐。当前不恢复[旧 PR #196](../pull-requests/2026-12-04-pr196-current-cmdk.md)的历史路径，#133 保留未完成。
