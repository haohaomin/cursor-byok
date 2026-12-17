# Issue #499 的两组错误和 PR #498

2026-12-15 复核[原帖](https://github.com/leookun/cursor-byok/issues/499)、六条评论和四张图片。时间线未见直接关联的 PR。两个报告需要分别复现。

| 来源 | 能从截图确认 | 仍缺 |
| --- | --- | --- |
| [原作者](https://github.com/user-attachments/assets/b770a4b2-8749-48e5-a193-c129bfdcf239) | Connection Error，模型栏为 DS V4 High，下方只露出部分请求 ID | 客户端版本、窗口类型和对应的调用日志 |
| [评论者的错误与版本](https://github.com/leookun/cursor-byok/issues/499#issuecomment-6007765717) | Windows system setup，Cursor 3.23.23，Ask 模式，Ark Code Latest 1M High，提示 Internal Error | BYOK 版本、工作区是否远端、对应请求经过的入口 |
| [同一评论者的成功窗口](https://github.com/leookun/cursor-byok/issues/499#issuecomment-6060172315) | Agent 窗口选择同名模型并收到回复。工作区路径以 /home/ 开头 | 路径不能确定是 SSH、WSL、容器或其他环境。测试也没有固定交互模式 |

[一位用户](https://github.com/leookun/cursor-byok/issues/499#issuecomment-6064737032)称 #498 有效，[上述评论者](https://github.com/leookun/cursor-byok/issues/499#issuecomment-6073350963)也确认有效。两人都不是原作者。[PR #498](https://github.com/leookun/cursor-byok/pull/498) 的 head 为 `c7114878c33076340c0c2f1e77ce4e7512d1960e`，开放，35 个文件，未见评论、审查或检查结果。它针对 #469，包含远程设置说明、Semble 和 WebFetch，反馈没有指明哪一项改变了结果。

本次重新执行[路由探针](reproductions/issue468_agent_route.mjs)。Cursor 3.34.8 本机安装包的路由选择函数通过 18 组组合，覆盖本地、SSH、WSL，三档设置和是否使用 Private Inference。本地窗口忽略远程路由开关。普通远程环境选择 always 才会直接选外部路由，auto 先探测。该探针没有连接远程主机，无法代表 3.23.23 的实际行为。

## 复验顺序

1. 固定模型、交互模式、工作区和输入，记录 IDE 窗口类型、时间与错误类别。单独记录成功的 Agent 窗口用于对照。
2. 对照本地 BYOK 调用记录。若有记录，查看实际接口、HTTP 状态和响应流。若没有记录，先确认模型和接管，再看 Agent Host 的连接错误。
3. 仅 SSH 或 WSL 失败时，按[远程指南](../../remote-ssh.md)在对应远端范围复测，保留改动前后的结果。不要把其他用户的版本套到原始报告。

本次未改动用户设置，未复现原始请求。#499 保持未解决。[上次核查](2026-12-12-issue499-pr498-evidence.md)的处理结论不变。
