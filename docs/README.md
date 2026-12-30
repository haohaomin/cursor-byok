# 文档导航

12 月 30 日以 v1.2.71 为基线，合并了 [160 个本仓库 PR 和 85 个本地提交](pull-requests.md#2026-12-30-本仓库合并)。原帖的验收范围见 [Issue 清单](issues.md#本轮修复与验证)。已发布的版本和安装包以 [GitHub Releases](https://github.com/haohaomin/cursor-byok/releases) 为准。

| 你要找什么 | 入口 |
| --- | --- |
| 之前的修复合到了哪里、还缺哪些验收 | [工作状态](work-status.md#两批修复) |
| main 提交后如何自动生成新版安装包 | [自动发布](automatic-releases.md) |
| 安装包已经包含哪些修复 | [维护状态](maintenance-status.md) |
| 所有 Issue 的进度与下一步 | [Issue 清单](issues.md) |
| 上游 PR 能否采用、风险是什么 | [PR 审查清单](pull-requests.md) |
| Linux 安装包依赖和发行版边界 | [Linux 安装指南](linux.md) |
| Docker 构建、管理入口和持久化 | [Docker 独立服务](docker.md) |
| CA、证书和无证书使用方式 | [CA 与证书说明](certificates.md) |
| Remote SSH 如何配置 | [远程连接指南](remote-ssh.md) |
| 如何让本机 Agent 管理模型、插件和设置 | [应用 API](app-api.md) |
| 多个 MCP 后端聚合为一个入口 | [MCP 网关](mcp-gateway.md) |
| CodeBuddy CN 与自定义插件安装 | [插件管理](plugins.md) |
| 获取模型目录的地址与错误处理 | [模型发现](model-discovery.md) |
| 配置原生 Responses WebSocket | [连接配置与边界](responses-websocket.md) |
| 聚合多个 MCP 后端并导出连接配置 | [MCP 网关](mcp-gateway.md) |
| 按优先级配置备用模型 | [模型组](model-groups.md) |
| 编辑 Cursor 各模式的完整系统提示词 | [模式提示词编辑](cursor-prompts.md) |
| 为不同模型添加系统提示词 | [模型系统提示词](model-system-prompts.md) |
| BYOK 对话按需使用 Cursor 官方生图 | [官方生图说明](official-images.md) |
| 自定义手动和自动压缩的摘要要求 | [压缩提示词](compaction-prompts.md) |
| 复现、失败基线、验收、截图与旧发布 | [历史资料](history/README.md) |
| 安装、功能和使用说明 | [中文 README](../README.md) / [English README](../README-EN.md) |
| Semble 来源与基准测试 | [来源](../UPSTREAM.md) / [基准说明](../support/benchmarks/semble/README.md) |

```text
docs/
├── README.md              # 文档导航
├── work-status.md         # 开发交付状态
├── automatic-releases.md # 自动版本递增与发布流程
├── maintenance-status.md  # 用户可用范围
├── issues.md              # Issue 清单
├── pull-requests.md       # PR 审查清单
├── linux.md               # Linux 安装依赖与兼容边界
├── docker.md              # 独立服务容器的构建、网络和持久化
├── certificates.md        # Cursor 接管的 CA 要求与外部 API 替代路径
├── remote-ssh.md          # 当前使用指南
├── app-api.md             # 本机 Agent 管理接口与验证边界
├── mcp-gateway.md         # 独立 MCP 网关配置与限制
├── plugins.md             # CodeBuddy CN 与自定义插件安装和替换
├── model-discovery.md     # 模型目录发现、限制及错误处理
├── responses-websocket.md # 原生 Responses WebSocket 配置和边界
├── mcp-gateway.md         # 独立 MCP 聚合、后端管理与连接配置
├── model-groups.md        # 模型组、故障切换与统计口径
├── cursor-prompts.md       # 模式完整覆盖、公共前缀及生效时间
├── model-system-prompts.md # 逐模型附加指令与生效时间
├── official-images.md    # 官方生图开关、文件保存与真实验收边界
├── compaction-prompts.md  # 可选压缩提示词文件和读取错误处理
└── history/               # 按日期保留的证据
```

维护时更新稳定入口，新的复现材料放入 history 的对应分类。发布、合入、自动化通过、真实 UI 验收分别记录。保留失败证据和来源署名；已完成计划、重复全文及旧版架构草稿不继续作为当前文档保留。

本轮清理：10 份发布笔记合为一份历史记录；删除已被最终结果替代的 PR424 计划、冗余模型回答全文及根目录旧架构草稿 `cursor.md`；去除主清单内重复的滚动进度叙述。旧内容可从 Git 历史找回。
