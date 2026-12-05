# #139：真实 Cursor 修改原计划验收

**四项核心场景通过：创建计划、修改原文件、Plan 拒绝源码写入、显式切到 Agent 后正常写入。** 本轮补齐真实 Cursor UI 和实际文件变更证据，没有新增生产修复。原修复已由 [PR #70](https://github.com/haohaomin/cursor-byok/pull/70) 合入并随 v1.2.19 发布；真实模型自主选择、Build/ExecutePlan 和文件权限审批仍待验收，不将这些边界标为已通过。

## 环境与证据范围

- 源码基线：`fe8d17d18064637f5fb20f48b9d1e24e3266dd2a`，使用当前生产 Store、路由、工具、检查点与传输模块。
- 实际安装 Cursor 3.33.23，bundle ID `com.todesktop.230313mzl4w4u92`；UI 品牌显示 Grok Build。真实 IDE 工作区、原生计划卡片、模式选择和本机文件执行器参与测试。
- 模型为 `Issue139 Scripted LOCAL`：本地确定性 Provider 返回预先指定的工具和完成文字，没有外部 LLM 调用。它从真实 CreatePlan 工具结果取回路径，再用于后续读取和编辑；不证明真实模型会自主选择正确工具或文件。
- 独立 SQLite、临时工作区、后端 `127.0.0.1:59302`、代理 `127.0.0.1:59303`，复用已信任的 CA；正式安装 BYOK 1.1.0 未替换。本次测试当前源码，不表示用户安装包已升级。
- 同一真实对话 `46974118-b330-4bc5-a9a7-d9adb18b7a02`，四条 Run 均为 HTTP 200 / completed；共九次本地 Provider 调用。

```text
Cursor IDE / Plan 或 Agent 模式
  → 隔离代理 → 当前生产后端 / 独立 SQLite
  → 本地脚本 Provider 发起工具
  → 后端校验 Plan 路径及模式
      ├─ 拒绝：Edit 错误卡片 + 工具错误；零客户端 Exec
      └─ 允许：客户端 Read/Write → 实际文件 → 工具结果 → IDE 回显
```

## 实测结果

| 场景 | 结果 | 实际证据 |
| --- | --- | --- |
| Plan 创建计划 | 通过 | 原生 Created Plan / View Plan / Build 卡片；CreatePlan 返回实际文件路径，磁盘存在 YAML 元数据与正文 |
| Plan 修改原计划正文 | 通过 | Read → StrReplace，客户端收到两次 Read 和一次 `Write(plan_mode=true)`；同一路径、同一 inode，正文仅 `ISSUE139_BEFORE` → `ISSUE139_AFTER`，UI 显示同文件 `+1 -1` 和更新后的计划 |
| Plan 尝试写 `.rs` | 通过 | 后端返回文档类型限制错误，UI 显示 Edit attempted / `ISSUE139_TOOL_REJECTED`；原始响应中零 Exec，源码保持原内容 |
| UI 显式切换 Agent 后写源码 | 通过 | 同一对话由原生模式菜单切换 Agent；一次内部 Read、一次 `Write(plan_mode=false)`，工具成功，UI 显示 `main.rs +1 -1` / `ISSUE139_SOURCE_WRITTEN`，磁盘匹配预期内容 |

原计划文件：`/Users/renhao/.cursor/plans/issue139_isolated_acceptance_c6d5e457.plan.md`。修改前后 inode 均为 `54550481`，没有再次调用 CreatePlan。计划 YAML 保持原样，本轮只验证正文替换。

| 文件内容 | SHA256 |
| --- | --- |
| 计划修改前 | `a89bb8839bd047135b2407292d27295d0b41c4a67c7758020e974232c6ab3194` |
| 计划修改后 | `857cb2215545aa87bd1011841e8cbb9046651e8d9086dd4d0e22998f0465b80c` |
| Agent 写入后的隔离源码 | `640dd915c1157738040d7e6ad0e088c5e0cf923899f6d66bf1c912d33d53fdf3` |

源码只从打印 `ISSUE139_ORIGINAL` 改为打印 `ISSUE139_AGENT_EDITED`，未执行源码。模式拒绝前后与 Agent 写入后的检查分开记录，不能用最终成功内容推断拒绝阶段的状态。

从 SQLite 保存的原始 `run_sse_chunk` 按 Connect 帧解码，核对 `AgentServerMessage`、Exec 与 Write 字段，确认 Plan 标记及拒绝时零执行。Agent Write 同时带 `refuse_unread_changes=true`，但本轮没有制造外部修改，因此不把这条字段观察当作已读版本冲突验收。请求 ID、时序、工具结果、哈希和恢复检查见 [结构化证据](2026-12-05-issue139-real-plan-evidence.json)。

## 尚未覆盖

- 真实 LLM 自主沿用原计划路径、选择编辑工具和生成正确修改。
- 原生 Build / ExecutePlan 批准流程；本轮使用显式切换 Agent 的对照路径。
- 文件权限审批、拒绝和只读文件。实际写入没有出现文件审批弹窗，没有改动永久审批设置。
- YAML todos 编辑、整份计划 Write、Windows/远程 URI、Canvas、符号链接与其他文件系统边界；既有合成或静态对照不能替代这些实机验收。

## 环境恢复与交付

关闭专用验收窗口，测试服务已退出，59302/59303 端口关闭。两项临时代理设置恢复，整个 `settings.json` 的 SHA256 与测试前逐字节一致；正式 49588/49642 端口可连接。没有替换正式安装或改变信任设置。

原始请求、完整模型输入、数据库及设置备份保留在本机私有 `/private/tmp/cursor-byok-issue139-20261205`；不提交这些可能包含无关上下文的原件。计划文件与隔离源码暂时保留用于复核，临时 runner 和只读解码脚本移入忽略的 `.task/issue139-live-20261205/`，没有新增生产 example。

本轮仅更新验收证据及清单，不发布新版本，不重复执行无关全量回归。基线 `fe8d17d1` 的 [跨平台 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47516958113) 已成功；本轮文档另做 JSON、链接与差异检查。#155 的 20 分钟任务仍按用户要求排除。
