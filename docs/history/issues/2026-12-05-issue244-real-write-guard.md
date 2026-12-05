# #244 相关写入保护：真实 Cursor 拒绝覆盖与恢复验收

**三项通过：正常写入、拒绝覆盖模型未读到的外部修改、重新读取后成功写入。** 这是 [PR #121](https://github.com/haohaomin/cursor-byok/pull/121) / v1.2.58 写入保护的真实客户端验收；没有新增生产修复，不代表 #244 的完整共享存储或跨代理编排完成。

## 环境和范围

- 源码基线 `465ac64ab219bd5b2ccf19061e1affc2d4b8e63b`，当前生产 Store、路由、工具、检查点和传输模块；隔离 SQLite 与临时工作区。
- 实际 Cursor 3.33.23，bundle ID `com.todesktop.230313mzl4w4u92`，UI 显示 Grok Build。实际 IDE、客户端读写执行器、文件指纹记录及磁盘文件参与验收。
- 模型侧为 `WriteGuard Scripted LOCAL` 本地确定性 Provider；没有外部 LLM 调用。外部修改由隔离 runner 在收到真实 Read 结果后直接写入临时文件，发生在 Cursor Exec 之外；没有伪造 ReadResult 或 WriteError，也不是实际第二个 Agent/Agent Store 的修改。
- 三条 Run 位于同一对话 `ab098290-d3e0-4f16-a447-69cf9d7aa16a`，均 completed / HTTP 200；共九次本地 Provider 调用。
- 后端 `127.0.0.1:61560`、代理 `127.0.0.1:61561`，复用已信任 CA。正式安装 BYOK 1.1.0 未替换，本次验收当前源码，不表示已升级安装包。

## 实测结果

| 场景 | 预期与实际 | UI 和磁盘证据 |
| --- | --- | --- |
| 无外部修改：Read → Write | 通过；正常写入 | `WG_CONTROL_PASSED`，`control.txt +1`；原内容和新增行均在磁盘 |
| Read A → 外部写 B → 按旧内容整份 Write C | 通过；客户端返回 WriteError，未覆盖 B | `Edit attempted` / `WG_STALE_REJECTED`；磁盘仍仅有 `WG_EXTERNAL_EDIT`，没有旧内容替换标记 |
| 新一轮 Read B → Write B + 新增行 | 通过；正常恢复编辑 | `guarded.txt +1` / `WG_RECOVERED`；磁盘同时含 `WG_EXTERNAL_EDIT` 与 `WG_RECOVERED_EDIT` |

后端内部为每次 Write 读取文件生成差异。三条 Run 的原始响应均确认：模型 Read 携带 `record_agent_view=true`，内部 Read 不携带此标记，Write 携带 `refuse_unread_changes=true`；内部 Read 与 Write 共用工具调用 ID。

```text
真实模型工具 Read A（记录客户端已读版本）
  → 本地脚本收到 A → 外部写入 B
  → 脚本工具 Write C
  → BYOK 内部 Read B（不更新模型已读版本）
  → Cursor Write 检查 A 与 B 不同 → 返回错误，保留 B
  → 后续用户轮次重新 Read B → Write B + 新增行 → 成功
```

其中“模型工具”由本地脚本 Provider 发起；真实 LLM 是否自主重读并正确合并未在本轮验证。

## 关键时序与原始协议

冲突 Run：`c052ceb1-dbc9-412c-a229-c11c8ed5b473`，以下为 2026-12-05 北京时间：

| 时间 | 原始证据 |
| --- | --- |
| 20:18:31.245 | 客户端首次 ReadSuccess 返回 `WG_ORIGINAL` |
| 20:18:31.373 | runner 外部写入 `WG_EXTERNAL_EDIT` 并读回确认；模型仍只看过旧内容 |
| 20:18:31.382 | 客户端内部 ReadSuccess 返回 `WG_EXTERNAL_EDIT` |
| 20:18:31.390 | 客户端 WriteError：文件在上次读取或写入后已改变，未写入；要求重新读取后重试 |
| 20:18:53.513 | 独立磁盘检查确认外部内容保留；此时尚未发送恢复请求 |

恢复 Run 为 `ea5dc2dd-227e-4160-8534-c03286784081`；真实 ReadSuccess 返回外部内容，随后 WriteSuccess。最终独立磁盘检查验证完整两行，避免仅依据模型完成文字判断成功。

证据来自 SQLite 保存的 `run_sse_chunk` 与 `bidi_request`：按 Connect/protobuf 解码服务端 Exec 和客户端实际 Read/Write 结果，不以脚本的完成标记代替协议证明。九条客户端结果、九次 Provider 调用、各阶段内容和响应流哈希见 [结构化证据](2026-12-05-issue244-real-write-guard-evidence.json)。

## 未覆盖与环境恢复

真实 LLM 自动恢复、真实多代理并发、Agent Store 挂载/冲突通知、Windows/Remote SSH、部分读取、StrReplace 及内部读取后再次发生修改的竞态仍待实机覆盖。当前测试不构成通用原子写入或所有竞态安全的证明；文件权限审批弹窗未出现，永久审批设置未改动。

专用验收窗口已关闭，runner 退出，61560/61561 端口关闭；整个 Cursor `settings.json` 已逐字节恢复，正式 49588/49642 端口可连接。没有修改正式安装或信任设置。

原始模型输入、数据库、日志和设置备份保留于本机私有 `/private/tmp/cursor-byok-issue244-write-20261205`，不提交完整输入或无关上下文。临时 runner 和只读解码脚本归档到忽略的 `.task/issue244-write-live-20261205/`，测试文件保留复核。提交仅包含验收文档与状态更新，没有生产代码、新版本或新的全量测试声明；#155 的 20 分钟任务仍排除。
