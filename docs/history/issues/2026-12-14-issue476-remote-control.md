# #476 Remote Control 的模型选择

[原帖](https://github.com/leookun/cursor-byok/issues/476)发布于 2026-09-22。[截图](https://github.com/user-attachments/assets/74cef90a-7ef2-4c9e-8c43-46066c6aeaf8)只展示所选模型不可用和重新选择按钮，没有客户端版本、目标机器、模型 ID 或 RPC。不能从这张图判断请求经过了哪个执行入口。

| 入口 | 已核实的行为 | 验收边界 |
| --- | --- | --- |
| 操作已有本地 Agent | [Cursor 10 月 6 日发布说明](https://cursor.com/changelog/remote-control-local-agents)说明 iOS 可操作仍在电脑上运行的 Agent。该公告晚于原帖 | 需要验证配对后的续答是否仍携带原模型 ID，是否抵达本机 BidiAppend |
| 从桌面端启动指定工作机上的后台 Agent | 3.34.8 中存在将目标工作机和模型选择一起交给 StartBackgroundComposerFromSnapshot 的路径 | 后台服务的请求不进入本机 BidiAppend，不能据此承诺本地模型可用 |

```text
本机 Agent → BidiAppend → handlers.rs → 本地配置、模型组或插件 → 供应商
工作机入口 → StartBackgroundComposerFromSnapshot → handlers.rs 的默认转发 → Cursor 后台服务
```

[只读脚本](reproductions/issue476_remote_model.mjs)固定 3.34.8 工作台哈希，在隔离环境中提取模型选择函数，替代配置服务和消息构造器。4 组输入均保留原 ID。另核对第 58 号 requested_models 字段及 RPC 调用位置。未运行工作台入口、配对设备、创建远端任务或向官方提交本地密钥。

[本地模型组选路修正](2026-12-14-issue121-model-routes.md)只覆盖本机 Agent。当前仍无法证明 #476 已解决。复测时应按时间和请求 ID 对照本机调用记录，分别记录桌面原对话续答、从配对设备续答及新启动工作机任务的结果。诊断信息应去除认证头、密钥和对话正文。
