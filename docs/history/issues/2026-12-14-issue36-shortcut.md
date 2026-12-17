# #36 的终端和编辑器快捷键

[原帖](https://github.com/leookun/cursor-byok/issues/36)希望在终端按 Ctrl+K 后用自然语言生成命令。2026-12-14 本机 Cursor 3.34.8 Desktop 和 Glass 均保留[3.31.15 的重定向](../pull-requests/2026-12-04-pr196-current-cmdk.md)。本次进一步核对快捷键的生效条件。该动作接入 Agent，独立终端生成入口仍未恢复。

```text
快捷键的注册条件
├── Ctrl/Cmd+K        # 非 Glass 且编辑器或终端聚焦
└── Ctrl/Cmd+Shift+K  # 非 Glass 且编辑器聚焦

旧的终端生成命令、旧编辑命令 → cursor.cmdK.redirectToChat
    → aichat.newchataction → 显示一次迁移提示
    → 用户在聊天中提交后，BYOK 才有机会接收 Agent 请求
```

这里的非 Glass 条件是动作自身的 `!isGlass` 判断。两个包里都存在这段实现，不意味着两个界面都启用此绑定。命令别名可以独立调用，其他按键注册、用户自定义快捷键和真实窗口的焦点优先级未实测。

[复跑脚本](reproductions/issue36_shortcut.mjs)先校验两个原始包的 SHA-256，再分别执行快捷键注册片段。命令服务、上下文条件、通知和本地存储使用测试替身。每个包验证两个组合键各 8 种焦点与窗口模式组合。两个包各在 Cmd 和 Ctrl 提示分支调用直接动作和两个旧别名，总计 12 次，均只请求一次打开 Agent，每个提示分支仅首次显示提示。

```sh
node docs/history/issues/reproductions/issue36_shortcut.mjs
```

另用 REA CLI 6.9.0 对两个提取片段进行静态解析，Node.js 24.22.3，解析成功 2 个文件，0 个失败。证据 ID 为 `ev_b3f8f7924696cd07d6809709cf44ebd5b8f2cd84e4a960cc9213962de80ac588`。静态分析只覆盖快捷键注册片段，行为断言来自独立脚本。没有启动工作台、修改安装文件，也没有向官方服务或模型提交内容。

[开发版的选区修复](2026-12-14-issue244-task-dispatch.md)只处理 Agent 请求已经携带的内容。旧版独立生成、真实按键触发、选区插入及原作者的连接错误均未验收，#36 保持未完成。
