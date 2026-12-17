# Issue #469：2026-12-10 上游与验收边界复核

2026-12-12 再次核对上游：Issue 仍为 OPEN，更新时间仍为 2026-10-13；正文明确给出 Cursor 3.21.16 和本地代理 `127.0.0.1:64674` 的连接失败，评论另报 Node TLS `unable to verify the first certificate`。仍没有目标主机、完整证书链或可安全用于真实 Cursor Agent/Remote SSH 对话的验收会话，因此不改变既有结论。

上游 [#469](https://github.com/leookun/cursor-byok/issues/469) 仍为 OPEN，最后更新时间为 2026-10-13。正文环境为 Cursor 3.21.16，错误是通过本地代理 `127.0.0.1:64674` 建立 socket 失败；评论包含 Cursor 侧 TLS 错误 `unable to verify the first certificate`，提示若根 CA 已安装，可尝试 Node.js `--use-system-ca`，另一位用户认为相同报错可能与版本有关。没有目标主机、完整证书链或完整复现步骤，也没有确认该错误与本地已复现的远程 Shell 审批自动取消属于同一根因。

仓库已有的边界仍有效：远程 Semble 采集/分页已做真实 SSH 验收并发布；审批自动取消已有隔离真实 Cursor 证据及修复，修复随 v1.2.1 发布，但批准/拒绝仍未成功验收。当前已安装 Cursor 内核应用停在登录/注册页，没有可用 Agent 会话，无法在本轮做 Remote SSH 对话复测。没有选择任一已配置服务器运行 Cursor 测试或更改远端证书/环境变量，因为上游没有指出哪台主机或提供证书链样本。

结论：#469 保持部分完成。下一步先需要原用户补充 `unable to verify` 错误发生的客户端/远端侧、目标主机、完整证书链与 Cursor 版本，再与已记录的审批取消分开验证。现有证据见 [分页 SSH 验收](2026-10-27-issue469-paging-live.md)、[审批事件](2026-10-30-issue469-approval-evidence.json) 和 [当前代码状态](../../issues.md)。本轮只更新复核记录，未改生产代码、未运行全量测试、未触发 CI 或发布。
