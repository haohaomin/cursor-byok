# PR #447：首次上传与后续 Append 乱序

日期：2026-11-30。来源：[lawyer112 的上游 PR #447](https://github.com/leookun/cursor-byok/pull/447)，固定 head `4dfabeeadd0c4e01fa6cb7761cbcb8d74b7dc6ae`。本次基线 `ca6c31152417dc83f1ffb47f5d3178756af07600`（v1.2.26）。上游 open、非 draft、未见 CI；已读取正文、完整 diff、评论与 review。

## 结论与范围

已复现当前代码在首次 RunRequest 仍上传时，错误拒绝先到的后续心跳。选择性采用原 PR 的“等待初次模型选择后再分流”方案，按当前模块补齐回归。

原 PR 还包含 MCP schema、模型别名、团队元数据和 CLI 启动器。本次不整体合入：schema 规范化与团队元数据已有独立实现；模型别名和新启动器不在本修复内。上游维护者[建议优先使用官方 CLI 的 `agent -e` 入口](https://github.com/leookun/cursor-byok/pull/447#issuecomment-5681233499)，没有导入另一套 PowerShell/bash/Node 启动栈。

## 复现

临时数据库、真实 Axum 请求缓冲/路由、合成 Provider，未访问 Cursor 或供应商账号：

1. 首次请求 `append_seqno=0`，只提供 HTTP body 的前 5 字节，保持剩余上传未完成。
2. 等到服务器确实开始读取，再发送同 request ID 的 `seqno=1` 心跳。
3. 基线立即返回 HTTP 400：`first BidiAppend message must select a model`。
4. 释放首次上传后，首次请求成功。失败点是后续请求误被视作首条请求，不是模型拒绝。

基线用例 **0 passed / 1 failed**。补丁后相同等待断言通过，并扩展验证文本、检查点 KV 确认、TurnEnded、单次模型调用与持久化 completed 状态。

## 当前修复路径

```text
并发 HTTP 请求：相同 request_id，两个上传生命周期
  首次 seqno=0：完成缓冲 → 解码模型 → 注册 Local / Upstream 路由
                                             │ 唤醒等待者
  后续 seqno>0：完成缓冲 → 尚无路由 → 最多等待 30 秒
                                             ↓
                              按首次请求确定的路由继续
                              ├─ 本地：原 Transport inbox 按 seqno 排序
                              └─ 上游：原 HTTP 转发路径
```

```text
server/
├── src/api/cursor/handlers.rs         # 后续消息的有限路由等待；不猜模型或目标
├── src/cursor/transport/registry.rs   # 复用已有路由通知与查询，无修改
├── src/cursor/transport/inbox.rs      # 复用原有序号排序，无修改
└── tests/bidi_startup.rs              # 隔离 HTTP 上传、确认回包与等待边界回归
```

没有路由时，`seqno=0` 或负序号仍立即拒绝；后续请求等不到首次选择则超时返回错误，不创建本地 transport。取消 HTTP handler 的等待即释放等待 future，之后相同 request ID 的请求仍按实际路由处理。这是在原请求生命周期内等待首次上传，不创建额外模型 Run，不重放模型或工具。

## 验证

- 五项专项通过：本地完整完成、初始消息立即拒绝、相符上游路由唤醒（无关 request ID 不唤醒）、孤立请求 30 秒超时、取消等待后无新建或重放。
- 上游分流用无效上游 URL 在原校验器处终止，以证明选择了转发路径；没有连接真实上游或宣称端到端代理验收。
- 工作区 **51 个 suite，776 passed / 0 failed / 29 ignored**；Clippy workspace/all-targets `-D warnings` 通过。本次没有插件代码变化，忽略的 Deno 环境用例未另跑。
- 本机 Cargo 沿用 `--config 'profile.dev.package.sqlx-macros.strip="none"'`，未修改仓库构建规则。
- 真实 Cursor 并发上传、真实供应商和 CLI 尚未验收。#155 的 20 分钟测试未运行。

本 fork [PR #81](https://github.com/haohaomin/cursor-byok/pull/81) 已于 2026-11-30 合入 main（`7dcbf338`）。最终 head `8e769f1` 的分支/PR CI 全部成功，Codex 复审无发现；主线 CI 与 v1.2.27 四平台发布成功。20 项资产、7 份签名、三个更新清单、五个版本文件和标签祖先关系均已核验；中文发布说明已回读确认，没有安装下载包。v1.2.26 不包含此项。[结构化结果](2026-11-30-pr447-bidi-startup-evidence.json) · [发布证据](../releases/2026-11-30-v1.2.27-evidence.json)。
