# #337、#461、#442 跨连接重传和启动等待

基线 `111231ca`，本地未发布。2026-12-15 复核上游三项均开放。

- [#337](https://github.com/leookun/cursor-byok/issues/337) 提到队列已显示发出、中转没有请求以及子代理思考强度不一致。无评论。关联的 [fork PR #3](https://github.com/haohaomin/cursor-byok/pull/3) 已合并，head `345aad6d517d5eb5544a5d0a93cf5da8c862ab52`，四个文件，仅测试和记录。五项检查通过，审查指出的空值断言已收紧。选模另见[父子交接](2026-12-15-issue346-handoff.md)。
- [#461](https://github.com/leookun/cursor-byok/issues/461) 环境为 Cursor 3.20.21 和 BYOK 1.0.0，模型测试成功但 Agent 无输出。唯一回复建议重启、新建对话。没有请求追踪。
- [#442](https://github.com/leookun/cursor-byok/issues/442) 三条评论，报告环境为 Cursor 3.12 和插件 0.1.7，打开新窗口后旧窗口恢复。#461、#442 时间线均未发现关联 PR。

## 已送达服务端的追问

[交叉回放](reproductions/issue337_transports.py)复用[原重传用例](reproductions/issue337_replay.py)和[双向客户端](reproductions/pr493_run.py)。先用双向 Run，再重启服务改用 BidiAppend 与 RunSSE，随后反向验证。Chat 和 Responses 各两种顺序，每种四个用例。

| 先交付 → 重启后再发 | 检查点来源 | 最终历史 |
| --- | --- | --- |
| 显式注入 → 同 ID 普通消息 | 服务保存 | 两轮，已有消息只出现一次 |
| 普通消息 → 同 ID 显式注入 | 客户端提供 | 两轮，已有消息只出现一次 |
| 普通消息 → TurnEnded 之后重传 | 服务保存 | 两轮，不重开模型请求 |
| 显式注入 → 同文新 ID | 客户端提供 | 三轮，新消息正常交付 |

16 组各四次模型请求、两次成功 Read。重传没有中断新工具或把结果重复送给模型。逐项检查确认事件、SQLite 历史和实际 HTTP 模型输入。普通消息的回执另交给隔离的客户端管理方法，核对未处理列表。未模拟用户界面自动发送，仍不能确定原帖消息是否到达服务端。

## 独立发现的双向请求退出延迟

[上次](2026-12-14-issue461-transport.md)修复的 RunSSE 等待者已能在关服时退出。[新增双向入口](../pull-requests/2026-12-15-pr493-agent-run.md)在首个 RunRequest 之前尚无已登记连接，原先只监听 30 秒计时器。

```text
上传首帧的前两个字节 → 等待剩余字节
  ├─ 正常运行 → 29 秒时收到片段也不重置首包期限
  └─ 服务关闭 → 连接注册表发出关闭信号 → 取消读取并返回 canceled
```

修复前[直接入口回归](../../../server/tests/bidi_startup/agent_run.rs)在关闭后一秒仍未返回。[独立进程](reproductions/pr493_shutdown.py)收到 SIGTERM 后耗时 10.011 秒，触及强制关闭期限，无响应。现在由注册表的关闭信号中断等待。三次实测 0.005、0.019、0.017 秒，均只返回一帧 canceled，未请求模型。22 项启动套件通过，正常 30 秒期限另用 Tokio 虚拟时钟验证。

修复覆盖当前开发版关闭期间的半帧上传。没有证据将它归为三份历史报告的共同根因。未更改原生 Cursor 设置、正式数据库或上游状态。
