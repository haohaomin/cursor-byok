# Issue #480 / #122：官方生图执行器实现与交付

日期：2026-12-04。分支：`codex/official-image-executor`；基于 PR #116 的失败隔离修复。

**已实现默认关闭的官方混合生图流程，本地验证完成，[PR #117](https://github.com/haohaomin/cursor-byok/pull/117) 已合入并随 v1.2.54 发布、完成资产核验。真实官方账号、客户端文件权限与图片卡片未验收，不能将 #480 标为彻底解决。** PR #116 仅修复无执行器时整轮对话失败，和本功能分别交付。

## 行为与边界

- 设置页提供「Cursor 官方生图」开关，默认关闭；中文、英文、葡萄牙文和俄文文案齐全。保存影响下一条新 Agent 请求，已开始的传输保留原快照。
- 使用初始 Run 请求携带的 Cursor 官方身份；拒绝本地模拟身份、缺失或空 Bearer。身份只保存在传输对象中，不进入数据库、模型历史或新的日志字段。同一传输的重复 Run 请求拒绝切换身份，其他追加消息沿用现有传输协议。
- 直接向官方 `GetDefaultModel` 查询账号默认模型，使用其模型 ID 与 max mode 调用 `RunGenerateImage`；不把 BYOK 模型 ID 或供应商密钥发送给官方服务。账号权限和默认模型可能限制生图，此时返回工具错误，不自动换账号或模型。
- 批准内容采用客户端回复中的描述；先通过客户端 Read 读取全部参考图片，成功后才发出云端请求。读失败、被拒绝、截断或非图片数据均不继续。
- 文件写入客户端项目、artifacts 或首个工作区的 `assets` 目录，不使用服务端 HOME/cwd。文件名只能是名称，扩展名来自真实图片格式，增加独立 UUID 避免同名并发覆盖。
- 通过原生 `WriteArgs.file_bytes` 保存，保留客户端的权限处理；收到写入成功才返回 GenerateImage 成功卡片。拒绝、无权限、空间不足及其他写入失败仍是工具错误。
- 图片限制为单张及参考图片总计 16 MiB、至多八张参考图片；解码限制为 8192×8192 和 128 MiB 分配预算。预览最长边 1024，编码上限 5 MiB。官方模型查询限时 30 秒，生图请求限时 180 秒；文件审批等待不套用云端超时。
- 原生成功卡片中的预览是纯 base64，模型历史使用存储中的图片引用。修复了旧结果截断逻辑将实时图片预览替换为占位文字的问题。
- Ask、Plan、Debug 和缺少客户端目录的上下文不执行生图。新用户注入改变模式或上下文时重新检查目标目录。取消状态在发布审批前建立，防止审批已取走、随后中断、再启动新的云端任务。

## 目录与执行路径

```text
apps/desktop/src/features/settings/
├── ImageGenerationSettingsCard.tsx       # 开关、说明和保存操作
└── useImageGenerationSettings.ts         # 设置读取、草稿和保存状态
server/src/
├── store/settings/image_generation.rs    # 既有设置表中的 opt-in；不保存凭据
├── control/{settings,service}.rs         # 同源管理 HTTP 读写
├── api/cursor/{handlers,bidi}.rs         # 读取开关并绑定请求身份
└── cursor/
    ├── transport/handle.rs              # 当前传输的不可变身份/开关快照
    ├── compile/run.rs                   # 工具能力和客户端目标目录
    ├── services/image_generation.rs     # 官方模型查询及有界生图 RPC
    ├── protocol/proto/image_rpc.rs      # 官方 protobuf 字段定义
    ├── tools/image_generation/mod.rs    # 单次审批、Read/RPC/Write 和取消归属
    ├── tools/image_generation/files.rs  # 跨平台路径、格式与预览大小校验
    └── tools/tool_call_result/           # 原生卡片与规范图片结果
```

```text
保存开关 → 新 Bidi Run 绑定官方身份 → 编译 BYOK 工具目录
  → GenerateImage 审批
  → 客户端 Read 参考图 → 官方 GetDefaultModel / RunGenerateImage
  → 校验图片 → 客户端 Write 二进制文件
  → 成功卡片 + 图片 blob → 检查点 → 同一 Run 的模型续答

取消 → 终止当前工具 worker / 未完成客户端操作；迟到审批或响应不重启
失败 → 原生图片工具错误 → 模型正常处理结果；其他工具不受牵连
```

## 当前验证

- 旧预览逻辑的回归断言先失败：实时卡片收到的是占位文字。修正后预览可解码，规范结果文本不包含 base64。
- 24 项图片相关测试通过：设置持久化、身份与开关快照、审批去重、拒绝、并发独立文件、中断、只读模式、路径/MIME、HTTP 状态、重定向、内容限制、坏响应和超时。
- 完整 HTTP Bidi → 两次模拟模型调用 → 模拟官方 HTTP → 原生协议写入确认 → 检查点的回归通过；同一 Run 的提示词不变，第一轮历史是第二轮的精确前缀，凭据和官方模型 ID 未进入 BYOK 模型历史。
- 最终 59 个工作区 suite：968 passed、0 failed、50 ignored；包含原生纯 base64 修正及完整 HTTP 回归。初轮 967 项结果不再作为最终验收依据。
- 前端 `npm run check`、Clippy workspace/all-targets `-D warnings` 和 `cargo fmt --all -- --check` 通过。浏览器演示环境已检查中英文、默认关闭、开启/关闭、保存提示与排版；1280×720 及桌面最小尺寸 820×558 均可读，无控制台错误。演示环境不连接正式设置或账号。
- Tauri debug `--no-bundle` 构建通过；没有安装或运行构建产物。PR #117 首轮 Linux CI 因超时测试的错误时序断言失败，Windows/macOS/前端通过；修正后完整工作区 968 项及最终分支/PR/主线 CI 均通过。Codex 对初始 head `d2ba9e3d` 审查无发现。精简验证证据见[结构化记录](2026-12-04-issue480-official-images-evidence.json)。

这些测试使用隔离 SQLite、本地模拟 HTTP、模拟模型和合成客户端响应，没有调用付费模型、读取正式账号令牌、安装应用或让真实 Cursor 写入图片。#122 的原生轮播、批量下载和用户选择保存目录仍未实现。

## 首轮 CI 的测试修正

分支 `47269209420` 与 PR `47269275370` 均在 `image_rpc_has_a_bounded_deadline` 失败：RPC 已正确返回超时，但服务端请求数为 0，测试错误地要求为 1。50 毫秒总超时覆盖客户端初始化及连接建立，在 Linux CI 下可能在 HTTP 请求到达前结束。

修正测试，允许超时前到达 0 或 1 个请求，仍禁止重试；额外以 5 秒外层等待保证 RPC 不会跟随模拟服务的 60 秒阻塞。没有增加被测 50 毫秒期限、跳过测试或修改生产超时逻辑。其他 HTTP 测试保留真实请求送达一次的断言。

## 交付记录

最终 head `1854100a2c8df948d56a3b7888367a06ec2fffb7`，合并 `4900a768829dcd409c7091505176f3556a03911b` 与该 head 文件树相同。最终分支 `47270473074`、PR `47270478051` 及[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47272448872) 全部通过；Codex 审查的 `d2ba9e3d` 至最终 head 仅修改测试与文档，生产代码相同，差异已复核。Sourcery 因额度跳过。

[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47276318145) 成功，v1.2.54 的发布提交仅更新五个版本文件；20 项资产、7 份签名和三个更新清单实际下载核验通过，正常 Latest，中文说明已回读。主线 CI 首次 Linux 依赖安装因 Ubuntu 镜像下载过慢，在超过 15 分钟后主动取消；日志显示仍在下载，未发生代码错误。同一提交仅重试 Linux 后通过，其余平台结果保留。没有安装或运行发布包。真实官方账号、云端和客户端文件审批/图片卡片继续待验，#480/#122 不标为彻底完成。

[发布证据](../releases/2026-12-04-v1.2.54-evidence.json) · [使用说明](../../official-images.md)。
