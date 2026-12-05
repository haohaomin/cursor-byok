# 历史发布与资产核验

记录按原始发布日期保存；保留提交、测试、资产摘要及“未监视”的限制。当前可用范围见 [维护状态](../maintenance-status.md)。

<a id="v104"></a>

## v1.0.4 发布验证记录

来源日期：2026-09-29。以下为该次发布记录，不代表当前 Latest 状态。

- 仓库：haohaomin/cursor-byok（原 renhao12356578/cursor-byok 重定向至相同仓库 ID 1384772977）。
- 修复提交：51ee8e7；主分支发布提交：ec5a47af257e200c6c0149731d304ee292360111。
- 标签：v1.0.4，指向已通过 CI 的 origin/main 提交。
- Release：https://github.com/haohaomin/cursor-byok/releases/tag/v1.0.4
- CI：https://github.com/haohaomin/cursor-byok/actions/runs/36567521769（全部成功）。
- 发布：https://github.com/haohaomin/cursor-byok/actions/runs/36568086803（四个平台及 finalize 全部成功）。
- GitHub Latest=v1.0.4；draft=false；prerelease=false。
- npm check、workspace all-targets Clippy、Tauri debug no-bundle 构建、工作流 YAML 解析、portable 更新清单测试通过。
- latest.json、portable-latest.json、update.json 均为 1.0.4；下载 URL 指向当前 fork，资产存在。
- 原安装版本的更新地址经重定向最终返回 HTTP 200。
- 使用现有 updater 公钥，实际下载并验证下列 7 个包的完整 Minisign 签名，全部通过。
- 本次未安装新版本到本机，不把清单及签名校验描述为应用内自动安装验证。

| 产物 | SHA-256 | 签名 |
| --- | --- | --- |
| Cursor.BYOK_1.0.4_aarch64.app.tar.gz | `a4c2e0bfc85066d8db6e2e43abeffbd0a317263473786e99a4e60105ab8be790` | valid |
| Cursor.BYOK_1.0.4_amd64.AppImage | `748149fc77b5b857101b1f7f3d0042566dad4da980b441408e9e91d0005c38c9` | valid |
| Cursor.BYOK_1.0.4_amd64.deb | `ff9a1d2e5464d971e8f8150f4104c7a8d9879b40170ecd5b7dcc2a5b4eb9f8a5` | valid |
| Cursor.BYOK-1.0.4-1.x86_64.rpm | `400e907578f72df1ccc6c2d1de982936dca1a2c89f4b67a271e05e0d6a388da2` | valid |
| Cursor.BYOK_1.0.4_x64-setup.exe | `f090fb50fefc1e4c59146f2ffc39e5540bc5b3d465a56eeb4767c08fd5768f13` | valid |
| Cursor.BYOK_1.0.4_x64.app.tar.gz | `5d8b9d28faeaaf6185e746bf0bb232d4c16af7f220b370ff31273166c36e740d` | valid |
| cursor-byok-1.0.4-windows-amd64.zip | `94642d6f78b54fc302a686b1f6f8da7419454b811beafbbff5705fe6583c41d1` | valid |


<a id="v105"></a>

## v1.0.5 发布验证记录

来源日期：2026-09-30。以下为该次发布记录，不代表当前 Latest 状态。

- 仓库：haohaomin/cursor-byok（旧地址 renhao12356578/cursor-byok 重定向到同一仓库，ID 1384772977）。
- 发布账号：haohaomin，与当前仓库所有者一致，具有 ADMIN / push 权限。
- 修复提交：89d90c68e45fa2c04fa6812082139e8b47837e08。
- 发布提交：c46fb1e2ea70b47e66e2ffa5754ca7fe07c07b03。
- 标签：v1.0.5，指向已推送到 origin/main 的发布提交。
- 发布流水线：https://github.com/haohaomin/cursor-byok/actions/runs/36699430053
- Release：https://github.com/haohaomin/cursor-byok/releases/tag/v1.0.5
- 本地前端 check、Tauri debug no-bundle 构建、工作流 YAML 和 tag-only 触发检查通过。
- 五个版本清单/锁文件保持 1.0.5；cursor-server 版本未改。
- 沿用原 updater 公钥和 GitHub Actions 私钥 Secret，未改签名、证书或更新地址。
- #423 修复的 270 项服务端测试及工作区 Clippy 已通过，三个真实 Cursor UI 场景已通过（供应商端为本地模拟 SSE）。
- 状态：四个平台及 finalize 全部成功；GitHub Latest=v1.0.5，draft=false，prerelease=false。
- latest.json、portable-latest.json、update.json 均为 1.0.5，下载 URL 指向当前 fork，资产存在。
- 实际下载 10 个包：7 个 Minisign 签名通过，4 个旧版平台包的大小和 SHA-256 均与 update.json 一致（Windows 包同时属于两类）。
- 原安装版本的旧仓库更新地址可经重定向获取 v1.0.5 清单。

本次发布包含 #423 拒绝处理修复及已同步的上游本地应用外部 API；没有安装到本机，不把下载和签名校验描述为应用内自动安装验证。

| 产物 | SHA-256 | 签名 |
| --- | --- | --- |
| Cursor.BYOK-1.0.5-1.x86_64.rpm | `ce159372e39bdc08c7e361ea1a36ff1f6f98a45eaef9b1ff262483c7424c3bc1` | valid |
| Cursor.BYOK_1.0.5_aarch64.app.tar.gz | `6b58971e3d6b879bc3ab9a58a7b48746b331b6fcbe1f93ebc177682e82b80f79` | valid |
| Cursor.BYOK_1.0.5_amd64.AppImage | `d483bb45d9906f81955edc80567c2fe945aa5c694428a06763c4b73e625809c5` | valid |
| Cursor.BYOK_1.0.5_amd64.deb | `0450a789f735112c1db0f68a536cfda62a8a3d2e6c61db76f3454b2cd2146853` | valid |
| Cursor.BYOK_1.0.5_x64-setup.exe | `83a4fc7500095c67d66d9cf1b7c2ecb8b9bade41e13d5f795aa1897279c087b6` | valid |
| Cursor.BYOK_1.0.5_x64.app.tar.gz | `1a7fc8c327f699876b0e1097c5b6fae881b73704f194a749bd8eef5bbdc3f7b4` | valid |
| cursor-byok-1.0.5-linux-amd64.tar.gz | `5565c0c1f5f86959c7964c3cf9ffec634a26981671400e9a37ef2caf0ee8866e` | 旧版清单 SHA-256 校验通过 |
| cursor-byok-1.0.5-macos-amd64.tar.gz | `1a7fc8c327f699876b0e1097c5b6fae881b73704f194a749bd8eef5bbdc3f7b4` | 旧版清单 SHA-256 校验通过 |
| cursor-byok-1.0.5-macos-arm64.tar.gz | `6b58971e3d6b879bc3ab9a58a7b48746b331b6fcbe1f93ebc177682e82b80f79` | 旧版清单 SHA-256 校验通过 |
| cursor-byok-1.0.5-windows-amd64.zip | `615e472716cdb10323f9994ebd2f56233ab8b0c212e37510a8e0dd0954ac82dd` | valid |

结构化证据：[2026-09-30-v1.0.5-release-evidence.json](pull-requests/2026-09-30-v1.0.5-release-evidence.json)。


<a id="v106"></a>

## v1.0.6 发布记录

来源日期：2026-10-01。以下为该次发布记录，不代表当前 Latest 状态。

### 发布范围

- 发布仓库：`haohaomin/cursor-byok`；原 origin 地址重定向至该仓库。当前 GitHub 身份为仓库所有者，具有 ADMIN 权限。
- #421：Responses 按输出项保留累计文本，补齐缺失后缀，避免交错、迟到完成事件和首次编号出现时重复文字；合并提交 `e08cab5`。
- 工具卡片 Skipped：工具完成事件发送后再释放后续文字和思考，保持 checkpoint 展示顺序；独立修复 `2616014`。
- 两项修复均已完成真实 Cursor 验证，临时测试服务已关闭、正式配置已恢复。
- 桌面版本统一为 `1.0.6`，服务端独立版本保持 `0.1.0`。原 updater 公钥未改变，签名 Secret 已确认存在。

### 本地验证

- 服务端全量：287 项通过，无失败或忽略。
- `npm run check`：通过；现有前端大 chunk 提示不阻断构建。
- `npm run tauri:build -- --debug --no-bundle`：通过。
- `cargo fmt --all -- --check`：通过。
- `cargo clippy --workspace --all-targets -- -D warnings`：通过。
- GitHub 工作流 YAML 解析：通过。
- Windows portable 更新清单测试：2 项通过。
- 本机使用 MacOSX26.5 SDK 与 Rust 自带 ld64.lld。

### 发布状态

已发布，四个平台和 finalize 全部成功。

- 发布提交及标签指向：`dcd765842e2df85a2b1713c69fc332c32c767303`，已存在于 `origin/main`。
- [CI](https://github.com/haohaomin/cursor-byok/actions/runs/36881249466)：四项检查全部成功。
- [发布工作流](https://github.com/haohaomin/cursor-byok/actions/runs/36881298760)：全部成功。
- [Release v1.0.6](https://github.com/haohaomin/cursor-byok/releases/tag/v1.0.6)：Latest，draft=false，prerelease=false。
- 20 个附件已实际下载，文件大小及 GitHub 提供的 SHA-256 摘要均匹配。
- 使用项目现有的 `minisign-verify 0.2.5` 和原 updater 公钥验证 7 个更新包的完整签名，全部成功；未接触私钥。
- `latest.json`、`portable-latest.json`、`update.json` 版本均为 1.0.6，URL 指向当前 fork 的实际附件；签名、大小及 SHA-256 均已核对。
- 旧 fork 地址的三个 Latest 更新入口经重定向均返回 HTTP 200、版本 1.0.6。
- 本次用户授权涵盖合并并发布，已在 Release 中补入两项修复的说明。

本次发布不代表已替换本机安装的应用，也不表示上游 PR #421 已合并。

### Signature verification

| Asset | SHA-256 | Signature |
| --- | --- | --- |
| cursor-byok-1.0.6-windows-amd64.zip | `eed520db2aa308bbadc59ab6af853c454147dd70f8b099a1e9a54721e40adcc2` | valid |
| Cursor.BYOK-1.0.6-1.x86_64.rpm | `7d915e96244c2e5e57954cd6644517214cff4eee2ecd6ef7d93f1fb8f6f82e7e` | valid |
| Cursor.BYOK_1.0.6_aarch64.app.tar.gz | `94e7943e2266435b45b9b0a3c7f3e4c04d41f164301b51e0a50db3081e315704` | valid |
| Cursor.BYOK_1.0.6_amd64.AppImage | `8a7db65a31907c523bf18e615ef40c0724db2f0e2a9898e5f29c37ddba379ea8` | valid |
| Cursor.BYOK_1.0.6_amd64.deb | `40219139dff2a45b58a580c97ad804117bad5b35e308ec546a1bb9fa68091ff9` | valid |
| Cursor.BYOK_1.0.6_x64-setup.exe | `6a167f7385a3abbabdd57d7e3cf6f94665b5c1603d12c146eca957b001a6ef8b` | valid |
| Cursor.BYOK_1.0.6_x64.app.tar.gz | `d2e258fb10ff33e2c8a457b8581b83db014edd1ee225b51ac10812c3e305e9d9` | valid |


<a id="v107"></a>

## v1.0.7 发布记录

来源日期：2026-10-02。以下为该次发布记录，不代表当前 Latest 状态。

### 内容与授权

用户明确要求发布新安装包。发布到个人 fork `haohaomin/cursor-byok`；当前 actor 为仓库所有者，具有 ADMIN 权限。

- 修复：`7037431`，补齐 `response.completed.response.output` 中尚未显示的文字，保持按输出项补全、防重复及工具调用行为。
- 桌面版本由 1.0.6 升至 1.0.7，独立 cursor-server 版本仍为 0.1.0。
- updater 公钥与本地公钥一致且未变；GitHub 签名 Secret 存在，未读取私钥。
- 原版本 v1.0.6 不包含此次修复。

### 已有修复验证

- 服务端全量测试：294 项通过。
- 服务端 all-targets Clippy（-D warnings）、格式检查及差异检查通过。
- [修复提交 CI](https://github.com/haohaomin/cursor-byok/actions/runs/36991008954)：成功。
- 真实 Cursor + 本地可控 Responses SSE：完整文字、后缀补全、防重复、工具审阅四项通过；工具卡片 Ran 且详情可展开；实际 Shell 只执行一次，标记文件一行。不是原作者的 sub2api 环境复现。
- 复测后已关闭隔离服务，恢复原代理、4 个模型及逐字节一致的 Cursor 设置。

### 发布验证

准备阶段：前端检查、桌面 debug 构建（不打包）、工作流 YAML 解析、portable 清单测试、Rust 格式检查及差异检查全部通过。桌面构建使用本机 macOS 26.5 SDK 与 Rust lld 链接器。

本次发布不自动替换本机已安装应用。

### 发布结果

- 发布提交：`7dfac4bfbaaa1fef973e3ef627ec2e4d1668f35a`，标签 `v1.0.7`。
- [发布流水线](https://github.com/haohaomin/cursor-byok/actions/runs/36992101997)：四个平台构建及最终发布全部成功。
- [发布提交 CI](https://github.com/haohaomin/cursor-byok/actions/runs/36992053137)：全部成功。
- [GitHub Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.0.7)：Latest，非草稿，非预发布。
- 发布后下载校验：20 个附件大小及 SHA-256 与 GitHub 元数据一致；7 个安装/更新包签名均通过现有更新公钥验证。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、产物地址及对应签名或校验和全部通过。
- 旧仓库地址的三个 `/releases/latest/download/` 更新入口均返回 HTTP 200，版本为 1.0.7。
- 校验只读取临时下载文件，未安装或替换本机应用。未执行所有平台安装后的运行测试。


<a id="v108"></a>

## v1.0.8 发布准备记录

来源日期：2026-10-03。以下为该次发布记录，不代表当前 Latest 状态。

用户明确授权合并 #477 修复并发布到个人 fork `haohaomin/cursor-byok`，要求推送发布命令后停止，不监视构建、不下载安装包。

- 修复提交 `b49ae95`：接受独立的父任务请求头，保留关联并拒绝空值/冲突；为缺省消息 ID 的子代理按输入检查点位置建立稳定身份。
- 新增 8 项协议回归，服务端全量 302 项测试、Clippy 和格式检查通过。
- Mac 真实 Cursor 单子代理流程通过：主子均走 BYOK、6 次模型调用 HTTP 200、12 个工具成功、父代理继续总结。Windows 缺省 ID 尚无现场 UI 复测，边界见 Issue #477 修复记录。
- 桌面版本升至 1.0.8；cursor-server 保持独立的 0.1.0 版本。
- 既有更新公钥保持不变并匹配本地公钥；GitHub 签名 Secret 存在，未读取私钥。
- 通过现有 v* 标签工作流发布普通稳定版，成功后自动设为 Latest。

发布前 `npm run check`、`npm run tauri:build -- --debug --no-bundle` 均通过（本机 macOS 26.5 SDK + Rust lld）；工作流 YAML 解析、格式及差异检查通过。本记录不将“已触发发布”记为“安装包已发布成功”；按用户要求，本轮不查询发布完成状态。


<a id="v109"></a>

## v1.0.9 发布准备记录

来源日期：2026-10-04。以下为该次发布记录，不代表当前 Latest 状态。

用户明确授权将 Issue #340 修复发布到个人仓库 `haohaomin/cursor-byok`，要求触发后不监视、不下载安装包。

- 修复提交 `80a4a74`：后台完成通知接受可选的工具调用 ID，事件身份包含任务 ID，避免同一子代理不同轮次结果被合并。
- 服务端 305 项测试通过，Clippy、格式检查通过。
- 普通和 Fast 模式真实 Cursor 测试通过；同一父会话连续两轮后台 Task 完成后自动继续，6 个 Run 和 10 次模型调用均成功。两次通知均携带工具 ID，缺省 ID 分支由自动化回归覆盖。
- 正式环境已恢复，测试后端已停止。详见 Issue #340 修复和 UI 证据记录。
- 桌面版本与锁文件统一为 1.0.9，服务端独立版本保持 0.1.0。
- 发布账号 `haohaomin` 与仓库所有者一致，仓库权限 ADMIN；签名 Secret 存在，未配置密码 Secret；既有更新公钥匹配且保持不变。
- `npm run check`、`npm run tauri:build -- --debug --no-bundle` 通过（macOS 26.5 SDK + Rust lld）。工作流 YAML 解析与仅标签触发策略检查通过。
- 通过 main 中的匹配版本提交创建 v1.0.9 标签，标签推送触发既有跨平台发布工作流。

本记录是发布准备和验证证据，不表示安装包已生成。按用户要求，标签推送后不查询工作流或 Release 完成状态。


<a id="v1010"></a>

## v1.0.10 发布记录

来源日期：2026-10-04。以下为该次发布记录，不代表当前 Latest 状态。

发布目标：`haohaomin/cursor-byok`（origin 旧地址 `renhao12356578/cursor-byok` 重定向至此仓库）。当前 GitHub 身份 `haohaomin` 与仓库 owner 一致，有 ADMIN/push 权限。用户授权：合并并发布，不监视。

相对 v1.0.9 的范围：

- #441：分离 Kimi Code 与 Moonshot API 预设。
- #482：补全 MCP 对象工具参数 schema。
- #310：模型级推理强度“不传入”。
- #294：模型级“移除图片输入”，默认关闭；保留原始会话数据。
- #318 与 #290：现有协议行为的回归验证；#290 没有新增生产代码修复。

验证：桌面版本与 Cargo/npm 锁文件均为 1.0.10；`npm run check`、Tauri debug no-bundle 构建通过（本机使用 macOS 26.5 SDK 与 LLVM linker）。发布 workflow YAML、仅 v* 标签触发、签名公钥匹配及 Actions signing secret 名称已核对。验证过程未读取或输出私钥。

发布方式：先推送 main，再推送其对应的 v1.0.10 标签，由 GitHub Actions 构建平台安装包。按照用户要求，不监视 Actions，不下载安装包，不确认远端构建或最终发布结果。

原供应商环境尚未完成现场复测的 issue 继续保持未勾选，不因本次发版标记为完全解决。


<a id="v1011"></a>

## v1.0.11 发布记录

来源日期：2026-10-08。以下为该次发布记录，不代表当前 Latest 状态。

用户授权：发布且不监视，并准备真实 Cursor 测试环境。

发布到个人 fork `haohaomin/cursor-byok`，origin 旧路径重定向至该仓库；已核实 actor 与 owner 均为 haohaomin，具有 ADMIN/push 权限。

相对 v1.0.10：
- #199：MCP 工具顶层 required:null 规范化为空数组。
- #88：连通性测试提供非空系统指令。
- #86：正文 think 标签回归验证，没有新增生产逻辑。
- #449：删除 Task 写死模型名单，投影客户端子模型信息；保留 Cursor 模型设置优先级。

验证：服务端全量 338 项与 Clippy 通过，桌面 npm run check 与 Tauri debug no-bundle 构建通过。版本文件统一 1.0.11，签名公钥匹配，Actions signing secret 存在；未读取私钥。版本标签及 Release 发布前不存在。

先推送 main 并确认远端提交，再推送 v1.0.11 标签触发工作流。按用户指示不监视 Actions、不下载安装包、不宣称远端构建已完成。#449 真实 UI 验证仍待用户操作。


<a id="v1012"></a>

## v1.0.12 发布记录

来源日期：2026-10-08。以下为该次发布记录，不代表当前 Latest 状态。

用户授权：“ok，你修改，修改后发布”。沿用不监视发布、不下载安装包的要求。

目标为个人 fork `haohaomin/cursor-byok`（origin 旧 URL 重定向至此）。发布前已核实 actor/owner 均为 haohaomin，ADMIN/push 权限，origin/main 基线 6c3feb0；v1.0.12 标签和 Release 均不存在。

### 内容

- 给 Cursor 仅提供哈希 ID 的自定义子代理模型补齐本地显示名称，避免按名称指定时误报不可用。
- 新建子代理的模型优先级改为本次明确指定 → Cursor 子代理默认设置 → 父模型。
- 省略模型或 inherit 仍采用默认值；禁用子代理仍阻止调用。没有静默替换用户明确指定的模型。
- 工具说明和每轮模型上下文同步更新，历史按追加方式保存。

### 验证

服务端全量 344 项通过，Clippy all-targets（-D warnings）、格式与 diff 检查通过。桌面 npm run check、Tauri debug no-bundle 构建通过。五个版本文件一致为 1.0.12；workflow YAML、tag-only 触发、协议源文件、公钥匹配与 signing secret 名称均已核实，未读取私钥。

名称识别已有真实 Cursor 验证。新增优先级由实际发给 Cursor 的 SubagentArgs 回归验证，新优先级的用户手动真实执行仍待复测。见 [修复记录](issues/2026-10-08-issue449-fix.md) 和 [最终证据](issues/2026-10-08-issue449-priority-evidence.json)。

### 发布方式

先合入并推送 main，确认远端提交匹配，再推送 v1.0.12 标签触发工作流。按用户要求不监视 Actions，不下载远端安装包，不宣称远端构建已经完成。隔离测试后端同步更新至最终实现，保留测试会话和数据。


<a id="v1017"></a>

## v1.0.17 发布记录：#155 完成一半

来源日期：2026-10-19。以下为该次发布记录，不代表当前 Latest 状态。

用户已授权提交并发布已修复部分，#155 按“完成一半”记录，不关闭上游 Issue。

发布目标为 `haohaomin/cursor-byok`，当前 `origin`、GitHub 登录账号与仓库所有者一致，权限为 ADMIN。原 `renhao12356578/cursor-byok` 地址仍解析到同一仓库，应用现有更新入口与签名公钥保持不变。本次使用稳定版本 `v1.0.17`，GitHub Release 必须为普通 Latest Release。

### 本次范围

- 修复后台任务开关与 Bootstrap 配置身份，确保 Cursor 能加载后台通知配置。
- 进度和重复通知以 TurnEnded → EOF 确认；按单个任务去重，避免拆批、合批或重发重复唤醒。
- 保存检查点的 Cursor 状态，迟到完成通知保留已压缩历史；首次导入与较新历史继续保留。
- 新增数据库迁移 11。已有迁移未改写，回归覆盖升级前历史保留、外键约束和关闭后重开。

真实 Cursor 25 秒普通后台任务自动续答通过；完成通知四种重放去重通过。真实审批等待、压缩期间完成、最终补丁的输出通知及官方→BYOK 转入尚无完整实机覆盖。20 分钟测试按用户要求跳过。详见 [验收记录](issues/2026-10-19-issue155-acceptance.md)。

### 发布前检查

从 `origin/main=8d74b25f3b09432d6d79736b2f6bcb0555f9229c` 建立隔离发布工作树，包含 #155 修复、关联测试/证据和五个版本文件；原工作区其他改动没有混入。版本文件统一为 1.0.17，独立服务端包版本未变。

`npm run check`、`npm run tauri:build -- --debug --no-bundle`、Clippy、格式与差异检查通过。隔离发布目录完整 Rust 回归 424 项通过、0 失败、0 忽略。测试数与原工作区 426 项不同，因为没有带入其他 Issue 的本地测试改动。

首轮默认环境及单独复核均触发既有 `request_transport_failure_is_one_failed_attempt` 断言；同一已编译测试程序为本地地址设置 NO_PROXY 后立即通过（0.03 秒）。因此完整回归只为测试进程设置 `NO_PROXY=127.0.0.1,localhost,::1`；系统代理和产品源码没有为此改动。

发布工作流验证为仅 `v*` 标签触发，使用 `tauri-action@v1` 的 `uploadUpdaterJson: true`，`prerelease: false`，最终设为 Latest。Proto 构建输入已跟踪。现有公钥与本地公钥匹配；Actions 存在签名密钥 Secret，无密码 Secret。没有读取或上传签名私钥。

本地构建没有替换已安装应用，也没有升级正式数据库。

### 发布执行

代码提交 `2df03e3108f4ca15b835a70ba04c03ca1cb2cdde` 已推送到 `main`，标签 `v1.0.17` 指向同一提交。[发布流水线](https://github.com/haohaomin/cursor-byok/actions/runs/39151624186) 已启动；主分支推送未触发发布，标签推送是唯一发布触发。四个平台构建和最终发布均已成功；北京时间 `2026-10-19T02:13:46+08:00` 发布为普通 Latest Release。

### 发布核验完成

[Cursor BYOK v1.0.17](https://github.com/haohaomin/cursor-byok/releases/tag/v1.0.17) 已公开发布，draft=false、prerelease=false，并且是仓库 Latest。共有 20 个资产；`latest.json`、`portable-latest.json`、`update.json` 的版本均为 1.0.17，所有下载地址指向当前仓库和标签。

已下载并核验三份清单引用的全部不同资产：Tauri 各平台及 Windows portable 的签名均使用现有应用公钥通过 Ed25519/Minisign 验证，legacy 四平台归档大小与 SHA256 全部符合清单。资产下载同时核对 GitHub 提供的摘要。发布说明已写明 #155“完成一半”及未验收边界。

没有关闭上游 Issue，没有自动安装新版本。完整摘要见 [发布证据](issues/2026-10-19-issue155-release-evidence.json)。


<a id="v110"></a>

## v1.1.0 发布记录

来源日期：2026-11-04。已发布为 Latest，非草稿、非预发布；以下结果属于本次发布核验。

本地验证：`npm run check`、`npm run tauri:build -- --debug --no-bundle`、Rust 格式与差异检查通过；portable 更新清单测试 2 项通过；工作流 YAML、仅标签触发、五处版本一致性及原签名公钥已核对。前端保留既有 chunk 大小和动态导入提示，构建成功。

本版本集中发布 v1.0.17 之后已合入主线的维护修复，继续处理原仓库遗留的 Issue 和社区 PR。

## 升级前请注意

- **插件协议升级到 API 2**：三个内置插件已适配。API 1 的外部插件需要适配新协议，旧插件会被明确拒绝加载。
- 更新前请完全退出应用并备份整个数据目录 `~/.cursor-byok-v3/`（Windows 为 `%USERPROFILE%\.cursor-byok-v3`），保留模型、凭据和数据库。
- 自动更新地址改为当前维护仓库 `haohaomin/cursor-byok`，沿用原有签名公钥。

## 主要更新

- **OAuth 续期**：Grok、ChatGPT/Codex、Google 账号由宿主准备并持久化轮换凭据；支持有限认证重试、并发保护、取消和重置处理，修复 Google 手动额度刷新及详细日志下认证重试失败。
- **Remote SSH 与搜索**：加入配置指南；WebFetch 按会话分页；远程 Semble 通过 Cursor 采集工作区，支持忽略规则、大目录分页、取消和 Python 导入隔离。相关审批限制见下文。
- **会话与工具**：修复重复用户消息打断工具、MCP schema 整数精度，并补齐 Responses 文字、Anthropic 拒绝处理及 Steer 后子代理结果交付的后续修复。
- **数据库与网络**：清理统计后回收 SQLite 文件空间；避免失败事务污染连接池；系统代理变化后重建客户端；按会话生成提示缓存键。
- **维护文档**：默认中文 README，可切换 English；新增个人持续维护说明、Issue/PR 处理清单、验证边界和免责声明。

## 已知限制

- OAuth 续期通过合成网络与真实 Deno 宿主测试，真实 Grok、ChatGPT、Google 账号尚未完成验收。
- 远程 Semble 采集实现已包含，但 Cursor 审批曾出现自动取消；独立终端审批卡片的 10 个本地候选文件没有进入本版本，真实批准/拒绝及 Windows Cursor UI 仍待验证。
- [上游 #155](https://github.com/leookun/cursor-byok/issues/155) 后台任务保持“完成一半”：已有普通短任务自动续答验证，审批、压缩等边界仍待验收；本轮不测试 20 分钟任务。
- [上游 #505](https://github.com/leookun/cursor-byok/issues/505) 多 reasoning signature 等仍在处理，不能将本次发版视为所有上游问题已解决。

安装包和更新清单以本 Release 的 Assets 为准。更详细的进度见 [工作状态](https://github.com/haohaomin/cursor-byok/blob/main/docs/work-status.md)及 [维护状态](https://github.com/haohaomin/cursor-byok/blob/main/docs/maintenance-status.md)。

### 发布与核验结果

- 发布提交：`d85d8ee0cac3ca73903edc7461320c2ad4c55886`，标签 `v1.1.0` 位于 `origin/main` 历史中。
- [四平台发布工作流](https://github.com/haohaomin/cursor-byok/actions/runs/41792371217)及[发布提交 CI](https://github.com/haohaomin/cursor-byok/actions/runs/41792325239)：全部成功。
- [v1.1.0 Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.1.0)：Latest，`draft=false`、`prerelease=false`。
- 实际下载全部附件，核对文件大小与 GitHub 提供的 SHA-256 摘要；七个安装/更新包通过原 updater 公钥的 Minisign 签名验证。
- `latest.json`、`portable-latest.json`、`update.json` 均为 1.1.0；平台覆盖、下载 URL、签名以及旧版更新包的大小与 SHA-256 全部匹配。
- 新旧仓库用户名的三个 Latest 更新入口均能获取 1.1.0 清单；没有更换签名身份。
- 本次没有安装或替换本机应用，不把产物下载和签名验证记为应用内自动安装验收。
- [结构化证据](2026-11-04-v1.1.0-release-evidence.json)。

| 签名产物 | SHA-256 | 结果 |
| --- | --- | --- |
| Cursor.BYOK-1.1.0-1.x86_64.rpm | `4f37a76a2ec711b6fabfd6ed88f2ef7adaf29e5e5428aa2028202427c88f26d9` | 通过 |
| Cursor.BYOK_1.1.0_aarch64.app.tar.gz | `4dad48d94aec3ee7fe3c3f07e3d21289b41dcece4eb0524b5f98891523a04741` | 通过 |
| Cursor.BYOK_1.1.0_amd64.AppImage | `c6a38adfa27f4ba8188610e8fba9a054c5d837da76edca2aa2c1e7b154493d9d` | 通过 |
| Cursor.BYOK_1.1.0_amd64.deb | `4b26cb947fce8eb47ac615334eda222beeac61bf77412be47664dff72c6691a3` | 通过 |
| Cursor.BYOK_1.1.0_x64-setup.exe | `64b67236db116a45c5296c62e6b6ca2e358aa180fc821e7ccdf054cd603d7c92` | 通过 |
| Cursor.BYOK_1.1.0_x64.app.tar.gz | `bf500d027ce9c16fe464b53124de31d96d0fe1828ffe04b72315ac6db4213977` | 通过 |
| cursor-byok-1.1.0-windows-amd64.zip | `cb40821f94c5879f24744ff1142ef6df66ed053ff30ba9864c8476498780d348` | 通过 |


<a id="v120"></a>

## v1.2.0 发布中止记录

2026-11-23，版本提交与标签已推送，标签提交为 `f3a0ecd4cb6e80a1f9fe59d8527c8443554b5b1b`。并行 CI 的 Linux Clippy 检出 `server/src/local_app/ca/mod.rs` 测试模块后仍有生产函数，报 `items_after_test_module`；工作区测试因该步骤失败而未运行。维护者已在安装包公开前取消 [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/45151870532)，保留标签，不改写或复用版本。对应 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/45151861993) 不算通过。修复仅移动测试模块，不改变证书逻辑，后续版本使用 v1.2.1。

<a id="v121"></a>

## v1.2.1 发布记录

本版本集中发布 v1.1.0 之后已合入主线的功能和修复，由 haohaomin 继续维护。感谢原项目作者及上游 Issue/PR 贡献者。

### 新增与改善

- **模型配置备份与批量添加**：支持内置模型 JSON 导出/导入，导入跳过已有模型；补齐导入顺序、大文件和异步刷新处理。供应商模型列表支持多选后批量添加。（上游 [#471](https://github.com/leookun/cursor-byok/issues/471)、[#99](https://github.com/leookun/cursor-byok/issues/99)；本仓库 PR #44、#45）
- **按模型查看用量和费用**：首页提供各模型的 Token 用量与费用明细；可分别配置输入、输出、缓存读取和缓存写入单价，未设置时使用全局价格。（上游 [#150](https://github.com/leookun/cursor-byok/issues/150)、[#417](https://github.com/leookun/cursor-byok/issues/417)；本仓库 PR #34、#39）
- **桌面体验**：默认跟随系统主题，新增俄语；模型设置页可以打开 Cursor；改进更新通知、批量模型测试操作、导入弹窗滚动与焦点，修复截断文字按钮的点击响应。（上游 [#371](https://github.com/leookun/cursor-byok/issues/371)、[#134](https://github.com/leookun/cursor-byok/issues/134)、[#119](https://github.com/leookun/cursor-byok/issues/119)、[#339](https://github.com/leookun/cursor-byok/issues/339)、[#370](https://github.com/leookun/cursor-byok/issues/370)）
- **Gemini 预设**：新增 Google Gemini 的 OpenAI 兼容接口配置；不等于支持原生 generateContent 协议。（上游 [#463](https://github.com/leookun/cursor-byok/issues/463)、[#184](https://github.com/leookun/cursor-byok/issues/184)；本仓库 PR #36）

- **自动发布**：应用或构建代码合入 main 后，在 CI 通过后生成稳定版本、构建四个平台安装包并发布；纯文档修改跳过发版。

### 修复的问题

- **Windows 证书与终端**：本地 CA 改为安装、检测当前用户的 Root 存储，减少机器级权限需求；终端命令直接传入 cmd，避免 start 二次解析导致参数错位。（上游 [PR #458](https://github.com/leookun/cursor-byok/pull/458)；本仓库 PR #14、#43）
- **Remote SSH 审批卡片**：Semble 内部采集使用独立终端卡片，补齐完成和取消时的卡片关闭，避免与搜索卡片共用执行标识。（上游 [#469](https://github.com/leookun/cursor-byok/issues/469)；本仓库 PR #13）
- **长对话与继续执行**：优先采用用户设置的上下文窗口，向 Cursor 返回配置的上下文上限；在缺少 usage 数据时估算占用；支持运行时压缩提示、限制自动压缩等待时间，并补充恢复时的上下文与进度信息。（上游 [#350](https://github.com/leookun/cursor-byok/issues/350)、[#460](https://github.com/leookun/cursor-byok/issues/460)、[#343](https://github.com/leookun/cursor-byok/issues/343)、[#378](https://github.com/leookun/cursor-byok/issues/378)、[#375](https://github.com/leookun/cursor-byok/issues/375)；上游 [PR #427](https://github.com/leookun/cursor-byok/pull/427)）
- **模型与工具协议**：保留一轮内的多个 reasoning signature；减少工具调用 ID 截断碰撞；保留 Grep 分页和工作区上下文；补充本地会话标题与相关知识接口。（上游 [#505](https://github.com/leookun/cursor-byok/issues/505)、[#364](https://github.com/leookun/cursor-byok/issues/364)、[#237](https://github.com/leookun/cursor-byok/issues/237)；上游 [PR #211](https://github.com/leookun/cursor-byok/pull/211)、[PR #345](https://github.com/leookun/cursor-byok/pull/345)）
- **终端输出读取**：六个内置模式明确终端输出文件使用 `<shell_id>.txt`，减少漏写后缀导致的文件读取失败。（上游 [#302](https://github.com/leookun/cursor-byok/issues/302)；本仓库 PR #49）
- **路由与提示安全**：补齐非 Tab 的 Cursor 请求本地代理路由，保留 CONNECT 原始目标；处理可能破坏提示结构的标签，并收紧 Agent 路由与诊断日志脱敏。（上游 [PR #433](https://github.com/leookun/cursor-byok/pull/433)、[#229](https://github.com/leookun/cursor-byok/issues/229)）
- **使用文档**：补充 Linux 安装依赖、发行版兼容边界，以及 CA 必要性和外部 API 的使用方式。（上游 [#486](https://github.com/leookun/cursor-byok/issues/486)、[#352](https://github.com/leookun/cursor-byok/issues/352)）
- **构建检查**：将 CA 测试模块移至文件末尾，修复 Linux Clippy 的 `items_after_test_module` 错误。
- **依赖安全更新**：更新兼容范围内的前端与开发工具依赖，并将 DOMPurify 固定到 3.4.17；本次 npm audit 检查为 0 项告警。

### 升级与验证边界

- Windows 已有机器级 CA 不会自动迁移；更新后按应用提示在当前用户范围安装并刷新状态。企业设备的证书策略仍由管理员控制。
- JSON 备份含模型 API Key，请妥善保管；插件模型及其授权由插件独立管理，不包含在该备份中。
- 发布前的 Windows 验证使用已过期的隔离证书，仅覆盖存储安装、检测和移除。2026-11-23 发布后已[补验有效 CA](issues/2026-11-23-windows-ca-valid-check.md)：普通用户安装后 Ready、Windows 默认 TLS 客户端 HTTPS、错误主机名拒绝及移除后拒绝连接均通过；完整应用界面与 Cursor 接管仍未验收。
- 上游 [#155](https://github.com/leookun/cursor-byok/issues/155) 后台任务仍保留“部分完成”：普通短任务自动续答已有证据，真实审批等待、压缩期间完成等边界未完整覆盖；本次未做 20 分钟测试。
- 真实 OAuth 账号、原作者网关、Remote SSH 批准/拒绝、部分 Linux 发行版及完整安装包 UI 仍有待验收场景，不能把本次发版理解为所有上游问题均已解决。

完整变化：[v1.1.0 → v1.2.1](https://github.com/haohaomin/cursor-byok/compare/v1.1.0...v1.2.1)。本项目为独立维护的社区项目，与 Cursor 官方无隶属或授权关系。

### 发布与核验结果

- 发布提交：`ada1ccee540887d625f12be2f3cee531a31e8460`；版本由成功 CI 后的自动发布流程递增到 v1.2.1，v1.2.0 标签保留且未公开发布。
- [源码 CI](https://github.com/haohaomin/cursor-byok/actions/runs/45153701626)与[四平台发布工作流](https://github.com/haohaomin/cursor-byok/actions/runs/45155404433)全部成功。
- [v1.2.1 Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.1) 为 Latest，`draft=false`、`prerelease=false`。
- 实际下载全部 20 个附件，文件大小和 GitHub SHA-256 摘要均匹配；七个安装/更新包通过原 updater 公钥的 Minisign 签名验证。
- `latest.json`、`portable-latest.json`、`update.json` 均为 1.2.1；平台覆盖、下载 URL、签名及旧版包校验和全部匹配，新旧仓库用户名的 Latest 更新入口均通过。
- 本地桌面检查、Tauri debug/no-bundle 构建、301 项服务端单测（14 忽略）、18 项控制 API 测试、12 项发布脚本测试、CA 定向回归、Clippy 与 actionlint 均通过；npm audit 为 0 项告警。本地 SQLx 工具链沿用已有构建参数，没有修改项目构建配置。
- 本轮没有安装或替换本机应用；产物下载和签名核验不等于应用内安装验收。
- [结构化证据](2026-11-23-v1.2.1-release-evidence.json)。

<a id="v123"></a>

## v1.2.3 发布验证记录

来源日期：2026-11-24。包含 fork PR #50 对上游 PR #493 的选择性实现：Cursor 出站代理启用 HTTP/2 ALPN，响应结束或取消时释放仍打开的上传流；普通模型网关保持 HTTP/1.1。

- 源码合并：`be3fd7d295df0a9d756336c41a82742081b5369a`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45348989897) 全部成功。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45350075141) 四平台及最终发布成功；[v1.2.3](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.3) 为 Latest，draft=false，prerelease=false。
- 实际下载全部 20 项资产，大小与 GitHub SHA-256 全部匹配；沿用现有 updater 公钥，7 份 Minisign 签名全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、URL、签名与旧版包校验和均匹配。新旧仓库用户名的 Latest 更新入口均返回相同清单。
- 先前 v1.2.2 由 #102 回放测试与证据修订自动发布；未改生产代码。该版本仅核对发布状态和资产目录，没有另做完整下载签名验收。

完整摘要见 [结构化证据](2026-11-24-v1.2.3-release-evidence.json)。本次没有安装到用户机器；真实 Cursor Agent/语音与上游新增 Run listener 未验收。#444 压缩历史修复尚未包含在 v1.2.3。

<a id="v124"></a>

## v1.2.4 发布验证记录

来源日期：2026-11-24。包含 fork PR #51：自动压缩按时间分批覆盖早期目标和已完成任务；遇到窗口拒绝会缩小批次重试，失败/超时/取消不提交替代摘要。排除私有 thinking/replay 内容，避免预算检查重复复制图片，支持纯文本模型预先剥离图片。

- 源码合并：`70c3cd3df7d7b81719e713db41a8d456d5e03296`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45363121769) 全部成功。发布提交：`b4a7de97a30bbf0e4bcc87d46b79eb7d0df312ad`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45364165486) 四平台及最终发布成功；[v1.2.4](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.4) 为 Latest，draft=false，prerelease=false。
- 实际下载全部 20 项资产，大小与 GitHub SHA-256 全部匹配；现有 updater 公钥验证 7 份 Minisign 签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、URL、签名和旧版包校验和均匹配；新旧仓库用户名的 Latest 更新入口一致。

[结构化证据](2026-11-24-v1.2.4-release-evidence.json)。未安装到用户机器；未使用真实 Grok/grok2api 或原作者的 Cursor 会话，模型摘要质量不能由模拟测试保证。本版不包含正在评估的 PR #485 Todo 显示修复。


<a id="v125"></a>

## v1.2.5 发布验证记录

来源日期：2026-11-24。包含 fork PR #52：Todo 完成卡片保留前后完整列表；压缩后客户端省略检查点时恢复持久化 Todo，普通轮次不再清空待办。

- 源码合并：`900294e329b67c654bdec09f08eb16a2e3a1dfe0`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45406943034) 全部成功。发布提交：`9a70f31738b62ca50e79594c798618d086b3caba`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45408806274) 四平台及最终发布成功；[v1.2.5](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.5) 核验时为 Latest，draft=false，prerelease=false，已补充中文发布说明。
- 下载全部 20 项资产，大小和 GitHub SHA-256 全部匹配；现有 updater 公钥验证 7 份 Minisign 签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、URL、签名和旧版校验和匹配；新旧仓库用户名的 Latest 入口一致。

[结构化证据](2026-11-24-v1.2.5-release-evidence.json)。没有安装到用户机器；原生 Cursor Todo 卡片与真实客户端省略检查点的场景未手动验收。本版不包含后续 #53 团队配置路由。


<a id="v126"></a>

## v1.2.6 发布验证记录

来源日期：2026-11-24。包含 fork PR #53：内置本地 BYOK 身份的两个无团队配置 RPC 返回空 protobuf，普通账号继续读取官方团队策略；也包含 v1.2.5 的 Todo 修复。

- 源码合并：`02d17bd7a58bf40d1cdc627f8af66b21030acfe3`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45412371917) 全部成功。发布提交：`cd59ec38abb8fd90585f5fc4f1430cf77af49337`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45413918343) 四平台及最终发布成功；[v1.2.6](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.6) 核验时为 Latest，draft=false，prerelease=false，已补充中文发布说明。
- 首次 Apple Silicon 构建因 GitHub macOS arm64 容量不足被取消，未分配 runner、未执行步骤。仅重跑该任务及下游发布后成功（attempt 2），沿用原有标签与另外三个已完成的构建。
- 下载全部 20 项资产，大小和 GitHub SHA-256 全部匹配；现有 updater 公钥验证 7 份 Minisign 签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、URL、签名和旧版校验和匹配；新旧仓库用户名的 Latest 更新入口一致。

[结构化证据](2026-11-24-v1.2.6-release-evidence.json)。没有安装到用户机器；原生 Cursor Todo 卡片、真实团队账号策略和完整 Windows Agent 会话仍待验收。DeepSeek 跨协议续写仅做初审，未包含新的实现。

<a id="v127"></a>

## v1.2.7 发布验证记录

来源日期：2026-11-26。包含 fork PR #57：保留 Responses 原生明文 reasoning，支持 DeepSeek 跨 Responses/Chat 的工具续写；最终响应快照中的 reasoning 不再丢失；Chat 明确返回的空 reasoning 可以经过检查点和重启回放。

- 源码合并：`0338e3eb3286b594b6b6a0bc8b3994bfb9a7675b`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45801000047) 全部成功。发布提交：`f11ea59c4d8f3cf557029d46c05626ea0d0b3522`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45802312742) 四个平台、签名和最终发布全部成功；[v1.2.7](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.7) 为 Latest，draft=false，prerelease=false。
- 下载全部 20 项资产，大小与 GitHub SHA-256 全部匹配；使用未变更的 updater 公钥和仓库锁定的 `minisign-verify 0.2.5` 验证 7 个签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 均为 1.2.7；平台覆盖、下载 URL、签名、旧版包校验和与大小全部匹配。

[结构化证据](2026-11-26-v1.2.7-release-evidence.json)。没有安装到用户机器；真实 DeepSeek 账号和 Cursor 原生 Agent UI 仍待验收。本版发布核验只证明包、签名和更新清单正确。

<a id="v128"></a>

## v1.2.8 发布验证记录

来源日期：2026-11-26。包含本 fork PR #55 经 #59 整合的二进制 BidiAppend 修复，避免合法 Agent 消息在入口被返回 400；补齐唯一载荷选择、错误日志脱敏和完整 HTTP 回归。自动压缩超时设置不在本版范围。

- 源码合并：`438ec8ffee1ff4e43827e08486006748eb7d6333`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45814261356) 全部通过。发布提交：`f3bf5c355db94d185014e004e319aaa0fd407301`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45815403898) 四平台构建、签名和最终发布通过；[v1.2.8](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.8) 核验时为 Latest，draft=false，prerelease=false，已补充中文发布说明。
- 在 OCI 临时目录下载全部 20 项资产，大小与 GitHub SHA-256 全部匹配；未变更的 updater 公钥验证 7 个 Minisign 签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、下载 URL、签名与旧版校验和/大小匹配。

[结构化证据](2026-11-26-v1.2.8-release-evidence.json)；[复现、修复与合入](pull-requests/2026-11-26-pr55-binary-append.md)。本轮未安装到用户机器，未重复真实 Cursor UI/供应商验收；HTTP 共用入口的大请求上限仍是独立待办。

校验记录已取回仓库；OCI 下载/构建临时目录、本机未完成下载和 SSH 插件传输暂存目录均已清理。

<a id="v129"></a>

## v1.2.9 发布验证记录

来源日期：2026-11-27。包含本 fork PR #56 经 #60 补全的自动压缩时限设置：默认 180 秒、范围 30–3600 秒，下一次自动压缩生效；补齐数据库读写边界、演示接口、保存竞态和本地管理监听边界。

- 源码合并：`793817a90732808f0f7af97a8442aa7183bbe250`；[main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45944074385) 全部通过。发布提交：`c4c5e76af7f2e6d0da117804c8453fc00f82a754`。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45944843713) 四平台及最终发布全部成功；[v1.2.9](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.9) 核验时为 Latest、draft=false、prerelease=false，已补充中文发布说明。
- 在 OCI 隔离临时目录下载全部 20 项资产，大小和 GitHub SHA-256 全部匹配；未变更的 updater 公钥验证 7 份 Minisign 签名，全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台集合、URL、签名、旧版校验和与大小匹配；源码五处版本均为 1.2.9。

[结构化证据](2026-11-27-v1.2.9-release-evidence.json)；[采用与验证](pull-requests/2026-11-27-pr56-compaction-timeout.md)。未安装到用户机器，真实 Cursor 长会话和真实慢供应商仍待验收，没有执行 20 分钟任务。自动压缩设置不改变后台 Shell/普通 Agent/手动压缩时限。

核验证据已取回仓库；OCI 下载/构建临时目录和本机 SSH 传输暂存目录已清理。

<a id="v1210"></a>

## v1.2.10 发布验证记录

来源日期：2026-11-27。该版本新增摘要输出上限与每批有限重试，经 [PR #62](https://github.com/haohaomin/cursor-byok/pull/62) 集成原 PR #61，保留来源提交和作者。

- 合并提交：`f5d373eccb7f0af992e24748e7ec5c2b785b8bea`；发布提交：`5c1f8e9b8e46378815ee12c975e2306bf8b8f5dc`，五处版本均为 1.2.10。
- [main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45966122044) 全部通过；[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45967213472) 四个平台及最终发布成功。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.10)：Latest，draft=false，prerelease=false；20 项资产全部下载并匹配大小和 SHA-256，7 份 Minisign 签名有效。
- 三个更新清单均为 1.2.10，平台集合、标签 URL、签名及旧清单大小/哈希匹配，updater 公钥未变。
- 本地工作区 635 项通过、0 失败、14 忽略；Clippy、前端构建、Tauri debug/no-bundle 与演示 UI 检查通过。审查发现的跨批次重试额度问题已先复现后修复，并以最终提交完成跨平台 CI。
- 未安装新包；真实 Cursor/原 GLM 网关仍待验收，#155 状态未扩大，不做 20 分钟验收。

[修复记录](pull-requests/2026-11-27-pr61-compaction-output-cap.md)；[结构化资产、签名与清单证据](2026-11-27-v1.2.10-release-evidence.json)。

<a id="v1211"></a>

## v1.2.11 发布验证记录

来源日期：2026-11-27。经 [PR #63](https://github.com/haohaomin/cursor-byok/pull/63) 限制 Cursor 请求体及 HTTP 解压膨胀，压缩前后各限 64 MiB；保留健康探针立即响应和 Tab/文件上传流式转发。

- 最终测试 head：`60dbe97756cf7a3ca8ae71c7bee3de84e7f4fbe2`；合并：`845a3ac18be7a27e4a67b815c7d8d10a89dce50d`，树内容一致。
- [main CI](https://github.com/haohaomin/cursor-byok/actions/runs/45976277134) 全部成功；[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45977506023) 四平台及最终发布成功。
- 发布提交：`e43a39a6ae9fd61b001dc0e15ec42028dbd658e6`，仅更新五处版本号，均为 1.2.11；标签与 main 发布提交一致。
- [v1.2.11](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.11) 已公开为 Latest，draft=false、prerelease=false，中文发布说明已补齐。
- OCI 临时目录实际下载全部 20 项资产，大小与 GitHub SHA-256 一致；7 份 Minisign 签名使用未变更的 updater 公钥验证通过。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、标签 URL、签名与旧版大小/校验和一致。
- 本地工作区 645 通过、0 失败、14 忽略；Clippy、格式、最终跨平台 CI 通过。新增十项回归，包含大历史/PNG 到达模型和本地上游双向流式传输。
- 未安装到用户机器；真实 Cursor 超限 UI 尚未验收，#155 状态不变，不做 20 分钟验收。

[修复与审查记录](issues/2026-11-27-cursor-request-body-limit.md)；[结构化发布证据](2026-11-27-v1.2.11-release-evidence.json)。

核验证据已取回仓库；OCI 下载/构建目录和本机 SSH 传输暂存目录已清理，已合并的修复分支已删除。

<a id="v1212"></a>

## v1.2.12 发布验证记录

来源日期：2026-11-27。经 [PR #64](https://github.com/haohaomin/cursor-byok/pull/64) 修复选中自定义子代理的角色正文未传给模型；更新角色时追加上下文，清空提示、删除定义或取消选择时明确停用旧指令。

- 最终测试 head：`ce5d9e41701db6a51b0aac878c01e03a18cc2c68`；合并：`d84223518ffbbf49e7deeb55e22952bc8207e082`，树内容一致。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/45986011706) 与 [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/45987451810) 全部成功，包含四个平台和最终发布。
- 发布提交：`3972b49b1431293f075030c0e787239be3f50d89`，仅更新五处版本文件，均为 1.2.12；标签指向该主线提交。
- [v1.2.12](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.12) 已公开为 Latest，draft=false、prerelease=false；中文发布说明已补齐并读回核对，原作者和自动变更列表保留。
- OCI 临时目录实际下载全部 20 项资产，大小及 GitHub SHA-256 一致；7 份 Minisign 签名使用未变更的 updater 公钥验证通过。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、标签 URL、签名及旧版大小/校验和一致。
- 最终工作区 650 通过、0 失败、14 忽略；Clippy、格式及跨平台 CI 通过。五项新增行为测试覆盖角色隔离、更新、重试、清除、blob、检查点恢复和自动压缩。
- Codex 初审的清空角色意见已补齐；Sourcery 额度耗尽而跳过。真实 Cursor/模型角色执行仍待验收，#251 的提示词编辑面板未实现，整个 Issue 保持部分完成。
- 未安装到用户机器；验收证据已取回，OCI 下载/构建目录、本机传输暂存目录和已合并分支均已清理。

[修复与审查记录](issues/2026-11-27-issue251-custom-subagent-role.md)；[结构化发布证据](2026-11-27-v1.2.12-release-evidence.json)。

<a id="v1213"></a>

## v1.2.13 发布验证记录

来源日期：2026-11-27。经 [PR #65](https://github.com/haohaomin/cursor-byok/pull/65) 补齐 CreateGoal/UpdateGoal、目标检查点保存与客户端续跑动作，支持暂停/恢复/清除、压缩恢复及并发和延迟通知保护。

- 最终测试 head：`2229484a0ec9b9d43b8c6b72ecc3fd14b726ce30`；合并：`c7e532ef5e80d33949c91be4f8b13c25fa09a9b9`，树内容一致。
- [最终 PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/45999094853)、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46000533768) 全部通过；[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/46001660185) 四个平台及最终发布全部成功。
- 发布提交：`0bfa0ba602c149c5329db8ee6d1b4096d3bac844`，仅更新五处版本文件，均为 1.2.13；标签指向该主线提交。
- [v1.2.13](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.13) 已公开为 Latest，draft=false、prerelease=false；中文发布说明已补齐并读回核对，原始自动变更列表保留。
- OCI 临时目录实际下载全部 20 项资产，大小及 GitHub SHA-256 一致；7 份 Minisign 签名使用未变更的 updater 公钥验证通过。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、标签 URL、签名及旧版大小/校验和一致。
- 最终工作区 664 通过、0 失败、14 忽略；13 项目标协议测试及独立子代理续跑回归通过，Clippy、格式及跨平台 CI 通过。
- Codex 初审指出的延迟通知覆盖新空转计数已先复现后修复；Sourcery 因额度跳过，未宣称补丁版已独立复审。
- 未安装新包到用户机器。真实 Cursor 自动通知、原生目标界面与真实供应商仍待验收，Issue #327 保持部分完成；#155 范围不变，不做 20 分钟验收。

[修复与审查记录](issues/2026-11-27-issue327-goal-mode.md)；[结构化发布证据](2026-11-27-v1.2.13-release-evidence.json)。


<a id="v1214"></a>

## v1.2.14 发布验证记录

来源日期：2026-11-27。[PR #66](https://github.com/haohaomin/cursor-byok/pull/66) 修复新版 Cursor 的子代理消息、等待用户、转交及项目消息通知接收，区分完成与消息，保留用户操作所有权，并补齐去重、批次顺序及 record-only 不唤醒。

- 最终测试 head：`8d9cec7a0e873256cec478ae2af18daef07a34c0`；合并：`568999bd2c6c6512e52b41d10da26ae2609d9441`，文件树一致。
- [最终 PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/46011504848)、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46013181417) 全部通过。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/46014606958) 首次 Intel Mac 在 npm 依赖下载遇到 ETIMEDOUT，未进入应用编译；其他三个平台成功。仅重跑失败任务后第二次全部成功，没有移动标签或更改源码。
- 发布提交 `c3c3cd2a5eaabcfbe150fb00783a3a513ad38fa7` 仅更新五处版本文件为 1.2.14，标签指向该主线提交。
- [v1.2.14](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.14) 已公开为 Latest，draft=false、prerelease=false；中文修复说明已写入并读回确认，保留自动变更列表。
- OCI 临时环境实际下载 20 项资产，GitHub 大小及 SHA-256 一致；沿用现有 updater 公钥，7 份 Minisign 签名全部有效。
- `latest.json`、`portable-latest.json`、`update.json` 的版本、平台、标签 URL、签名及旧版校验和/大小一致。
- 25 项通知回归、671 项工作区测试通过，0 失败、14 忽略；Clippy 与格式通过。Codex 首版无 findings；最终两行源码/回归调整经独立静态复核；Sourcery 周额度跳过。
- 未安装新包到用户机器；真实 Cursor 自动通知、原生卡片和真实供应商仍待验收。现代 Await、完整 Projects 与 Agent Store/原生通知状态同步未完成，#244 保持部分完成；#155 范围不变，不做 20 分钟验收。

[修复与边界](issues/2026-11-27-issue244-notifications-fix.md)；[结构化发布证据](2026-11-27-v1.2.14-release-evidence.json)。


<a id="v1215"></a>

## v1.2.15 发布验证记录

来源日期：2026-11-28。

- PR #67 修复子代理完成/待操作状态保存、旧检查点覆盖、并发通知和父任务结束补发；跨项目聊天消息不会完成本地子任务。
- 最终源码 `dbbede7`，合并 `a8037b0`（文件树一致）；版本提交 `17afcdf` 仅变更五个版本文件。
- 34 项通知、688 项工作区回归、Clippy 及最终分支、PR、主线跨平台 CI 全部通过。
- 主线 CI：[46113402036](https://github.com/haohaomin/cursor-byok/actions/runs/46113402036)；发布：[46114368764](https://github.com/haohaomin/cursor-byok/actions/runs/46114368764)。
- [v1.2.15](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.15) 为公开 Latest，draft=false，prerelease=false；20 项资产实际下载核对大小和 SHA-256，7 份签名以既有公钥验证通过，三个更新清单的平台、版本、URL、签名及旧包校验一致。
- 未在本机安装；真实 Cursor 自动通知、卡片和供应商仍待验收，完整 #244 尚未解决。

[状态修复报告](issues/2026-11-27-issue244-subagent-state-fix.md)；[资产证据](2026-11-28-v1.2.15-release-evidence.json)。

<a id="v1216"></a>

## v1.2.16：现代 Await 等待工具

2026-11-28 发布；[Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.16) 在核验时为 Latest，非草稿、非预发布。

- PR #68 合并 `46affbc`，与最终已测 head `84e9b5d` 文件树一致；版本提交 `e1bab1f` 仅修改五个版本文件。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46122566920)、[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46123259857) 全部成功。
- 新增等待已有 Shell、子代理和纯计时三个分支，修正终端解析、取消和校验失败卡片；707 项工作区回归、Clippy 和格式检查通过。
- 实际下载 20 项资产，全部大小及 SHA-256 与 GitHub 一致；7 份签名通过原公钥验证；三个更新清单的版本、平台、URL、签名和旧版校验值通过。[结构化证据](2026-11-28-v1.2.16-release-evidence.json)。
- 中文说明已发布并逐字回读；未安装此版本。真实 Cursor、云子代理、真实供应商及自动通知竞争待验；完整 #244 未完成，#155 保持部分完成，未测 20 分钟任务。[范围](issues/2026-11-28-issue244-await-fix.md)。

<a id="v1217"></a>

## v1.2.17：根项目用户消息

2026-11-28 发布；[Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.17) 在核验时为 Latest，非草稿、非预发布。

- PR #69 合并 `c512727` 与最终已测 head `78d3d5e` 文件树一致；版本提交 `9e61016` 仅修改五个版本文件。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46127349275)、[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46128113631) 全部成功；最终提交 Codex 审查无发现，Sourcery 配额跳过。
- 新增 SendMessage 用户文本卡片，保存根身份和消息索引，修复重启丢失呈现并验证压缩/续跑；718 项工作区回归、Clippy 和格式检查通过。
- 实际下载 20 项资产，全部大小及 SHA-256 与 GitHub 一致；7 份签名通过原公钥验证；三个更新清单的版本、平台、URL、签名和旧版校验值通过。[结构化证据](2026-11-28-v1.2.17-release-evidence.json)。
- 中文说明已发布并逐字回读；未安装此版本。真实项目 UI/路由、云投递、线程、附件与 Agent Store 未完成或未验收；完整 #244 与 #155 不标为已解决，未测 20 分钟任务。[范围](issues/2026-11-28-issue244-project-messages-check.md)。

## v1.2.18：自动压缩检查点发布

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.18)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- 包含 PR #71：自动压缩成功后先发布摘要检查点，再解除模型继续屏障；后续模型立即失败时，Cursor 能收到恢复所需状态。真实 Cursor UI/供应商仍未验收。
- 来源 `ec4520f9b9e633a33e376161a715491f189b3fb3`；主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46255805932) 和四平台 [发布流水线](https://github.com/haohaomin/cursor-byok/actions/runs/46256649227) 全部成功。
- 实际下载 20 个资产，全部大小和 GitHub SHA-256 匹配；7 份 Minisign 签名通过；三个更新清单的版本、平台、URL、签名及旧版校验和匹配。
- 标签对应提交包含于 main，五个版本文件均为 1.2.18。没有安装下载包。
- [结构化证据](2026-11-29-v1.2.18-release-evidence.json)。PR #70 后于本标签合入，不属于此版本；用量依据修复也未包含。

## v1.2.19：Plan 编辑已有计划

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.19)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- 包含 PR #70：Plan 已有计划编辑、写入模式标记、客户端路径限制和恢复模式保持；补齐大小写 file URI 绕过校验的问题。真实文件写入/审批/模型验收仍待完成。
- 主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46257576890) 与四平台 [发布](https://github.com/haohaomin/cursor-byok/actions/runs/46258355812) 成功；本地 740 项工作区测试与 Clippy 通过。
- 实际下载全部 20 项资产，大小及 SHA-256 全通过；7 份签名和三个更新清单通过，标签包含于 main，五个版本文件均为 1.2.19。AppImage 首次下载 EOF，单独补下后通过核验。
- 中文说明已发布并回读，没有安装此版本。[结构化证据](2026-11-29-v1.2.19-release-evidence.json)。稍后合入的 PR #72 不属于本版本。


## v1.2.20：恢复对话时避免重复压缩

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.20)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- 包含 PR #72：将普通对话用量绑定到模型、提示词和历史前缀并独立持久化；摘要调用及统计清理不再影响恢复时的用量依据。真实 Cursor UI/供应商仍未验收。
- 来源 `72901805137e737cc751c610fff90f90bd048879`；发布提交 `08e3b16986f0111e5f72a90d084e08fce1f2347a`。主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46259955715) 与四平台 [发布](https://github.com/haohaomin/cursor-byok/actions/runs/46260852156) 成功。
- 下载全部 20 项资产并核对大小和 SHA-256；7 份签名、三个更新清单的版本、平台、标签 URL、签名及旧版包校验和均匹配。
- 标签包含于 main，五个版本文件均为 1.2.20，没有安装下载包。普通调用输出预算的后续修复不在本版本中。
- [结构化证据](2026-11-29-v1.2.20-release-evidence.json)。


## v1.2.21：普通调用输出预算与摘要上限一致

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.21)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- PR #73 统一调用前配置、JSON、默认值和插件元数据解析；输入预算保留 10% 估算余量并扣除输出上限，摘要上限不会再被普通对话参数覆盖。配置失败/取消时保留用户输入。
- 最终 head `98ef985` 的分支/PR CI 全部通过；主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46265005341) 与四平台 [发布](https://github.com/haohaomin/cursor-byok/actions/runs/46265943420) 成功。Codex 对代码提交 `7deb627` 审查无发现，其后仅补文档；Sourcery 配额跳过。
- 来源 `c581c5e7b2644443e1c6cfb0b4059856825f913c`，发布提交 `5462bd42136c91a59382e26d0c04f70592fc4b90`；标签包含于 main，五个版本文件均为 1.2.21。
- 20 项资产大小/SHA-256、7 份签名、三个更新清单的版本/平台/标签 URL/签名/旧版校验和全部通过。中文说明已发布；没有安装下载包。
- [结构化证据](2026-11-29-v1.2.21-release-evidence.json)。760 项本地工作区测试和 Clippy 通过；真实 Cursor/供应商/插件账号未验收，不标记 #373/#378 全部完成。


<a id="v1222"></a>

## v1.2.22：插件账号启停与可用性保护

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.22)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- PR #75 增加持久化账号开关，无可用账号时明确拒绝；停用不清除健康状态或丢失刷新中的新凭据，全部停用后仍可进入账号管理。
- 最终分支/PR CI 通过，主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46271561040) 与四平台 [发布](https://github.com/haohaomin/cursor-byok/actions/runs/46272547056) 成功。
- 来源 `efa6ce2425c08ce465b7011ae3f21802c0e4933e`，发布提交 `ff36059464200eb8b7ad2489027a798c78ebf5f1`；标签包含于 main，五个版本文件均为 1.2.22。
- 20 项资产大小/SHA-256、7 份签名、三个更新清单全部核验通过；中文发布说明已回读。没有安装下载包。
- [结构化证据](2026-11-29-v1.2.22-release-evidence.json)。768 项工作区、52 项插件测试、Clippy、前端和桌面构建通过；合成账号浏览器流程通过，真实 OAuth/Cursor 仍待验收。Google 限流续修 PR #76 和配额桶不属于此版本。


<a id="v1223"></a>

## v1.2.23：Google 限流冷却与插件打包

- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.23)，2026-11-29 发布，核验时为 Latest，非草稿、非 prerelease。
- PR #76 修复 RetryInfo/复合时长冷却和终止性 HTTP 错误端点重试；Google 插件升级 0.1.11，新模块纳入内置安装包并验证新装与升级加载。五小时/每周配额桶未实现，真实 OAuth/Cursor 未验收。
- 最终 head `bff92ac8fff70728781125b9eb86ec9d7e80ac0e` 的分支/PR CI 全通过、Codex 复审无发现。主线 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/46275414705) 和四平台 [发布](https://github.com/haohaomin/cursor-byok/actions/runs/46276387239) 成功。
- 来源 `5458edddb73d22720450b11b1b367a8965d61840`，发布提交 `0eb2fb0a35ca3b9d71185cf08a280fd2d93f30e1`；标签包含修复且在 main 中，五个版本文件均为 1.2.23。
- 全部 20 项资产的大小/SHA-256、7 份签名、三个更新清单的版本/平台/标签 URL/签名/旧版校验和通过。发布前预下载遇到一次 404，正式发布后补下并重新下载 JSON 后核验通过。中文说明已发布并回读，没有安装下载包。
- [结构化证据](2026-11-29-v1.2.23-release-evidence.json)。本地 26 项 Google Deno 和 53 项宿主测试通过；主线 Linux 工作区 CI 766 passed / 0 failed / 17 ignored，独立插件组 Linux/macOS 各 53、Windows 54 项通过。

<a id="v1224"></a>

## v1.2.24：通知测试同步与维护记录

2026-11-30（UTC 发布时间保留在证据中）。[PR #78](https://github.com/haohaomin/cursor-byok/pull/78) 已合入 `ecb6f8e`，修复固定 50 ms 等待导致的并发通知测试误判，新增无正文的入队调试事件；业务投递行为未变。最终提交 `14970ce` 的两组 CI 全部通过，Codex 审查无发现；main CI `46281833943` 及自动发布 `46282843780` 成功。

[Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.24) 的 20 项资产摘要、7 份签名、三个更新清单均已下载验证。五处版本为 1.2.24，标签在 main，公开普通 Release；中文说明已回读，未安装到本机。此版不包含 PR #79 的自定义插件目录安装功能（该功能从 v1.2.25 起提供）。[结构化证据](releases/2026-11-30-v1.2.24-evidence.json)。

<a id="v1225"></a>

## v1.2.25：自定义插件目录安装与安全替换

2026-11-30。[PR #79](https://github.com/haohaomin/cursor-byok/pull/79) 已合入 `b5408cb8`，独立实现上游 #495 的功能目标。桌面支持选目录安装、同 ID 确认替换及账号保留；独占暂存、活跃流保护和原生目录票据分别处理并发覆盖、中途替换和网页绕过选择器的问题。

- 最终 head `7c17856` 的分支/PR CI、Codex 复审及合并后的 [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46349225629) 通过；Sourcery 因配额跳过。本地 68 项插件专项、771 项工作区回归、Clippy、前端检查和 macOS debug 构建通过。
- 四平台 [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/46350312022) 成功，发布提交 `6a1af83ddcb775a5bbe72380ec7a0da794125e71`。五处版本均为 1.2.25，标签在 main 中。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.25) 为公开普通 Latest；20 项资产大小/SHA-256、7 份签名及三个更新清单的平台/版本/URL/签名/校验和全部实际下载核验，更新公钥未变。中文说明已发布并回读，未在本机安装下载包。
- 原生选目录、第三方真实插件/账号、进程崩溃恢复及恶意进程并发改写来源未验收。[实现与边界](pull-requests/2026-11-29-pr495-custom-plugin-install.md) · [结构化证据](releases/2026-11-30-v1.2.25-evidence.json)。


<a id="v1226"></a>

## v1.2.26：无账号插件的模型管理入口

2026-11-30。[PR #80](https://github.com/haohaomin/cursor-byok/pull/80) 已合入 `7fafffe`，独立解决上游 #479 的通用插件界面问题。无账号插件在空目录或同步失败时仍可进入模型管理；保留原账号插件和混合插件入口。没有加入 OpenCode 免费服务或客户端伪装。

- 最终 head `53beb3e` 的分支/PR 跨平台 CI 和 Codex 复审通过；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46357372463) 与[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46358563299) 成功。前端检查、macOS debug 构建与 820×558 中英文合成交互通过。
- 发布提交 `ca6c31152417dc83f1ffb47f5d3178756af07600`，五个版本文件为 1.2.26；标签包含修复并位于 main。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.26) 为公开普通 Latest。20 项资产大小/SHA-256、7 份签名、三个更新清单的平台/版本/URL/签名/校验和全部通过，公钥未变。下载曾断流和超时，补下载及断点续传后对完整文件重新核验；中文说明已发布并回读。没有安装下载包。
- 原生桌面、真实第三方插件和 OAuth 账号未验收。后续 Bidi 乱序修复 PR #81 不包含于此版本。[实现与边界](pull-requests/2026-11-30-pr479-resource-free-plugins.md) · [结构化证据](releases/2026-11-30-v1.2.26-evidence.json)。


<a id="v1227"></a>

## v1.2.27：首次 Agent 上传与后续消息乱序

2026-11-30。[PR #81](https://github.com/haohaomin/cursor-byok/pull/81) 已合入 `7dcbf338`。首次 RunRequest 仍上传时，先到的后续心跳等待首次路由选择，避免误报 HTTP 400；最多等待 30 秒，不创建额外模型 Run 或重放工具。

- 最终 head `8e769f1` 的分支/PR CI 与 Codex 复审通过；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46362997116) 和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46364267152) 成功。五项专项、776 项工作区与 Clippy 通过。
- 发布提交 `7314a97c1cdbb1d58e3a86162563b74f1d888878`，五个版本文件均为 1.2.27；标签包含修复并位于 main。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.27) 发布时为公开普通 Latest。已实际下载全部 20 项资产并核对大小/SHA-256，验证 7 份签名和三个更新清单的版本、平台、URL、签名与旧版校验和。公钥未变，中文说明已发布并回读。未安装下载包。
- 真实 Cursor 并发上传、真实供应商和 CLI 未验收，未测 #155 的 20 分钟任务。上游 #483 审查不包含于本版本。[实现记录](pull-requests/2026-11-30-pr447-bidi-startup.md) · [结构化发布证据](releases/2026-11-30-v1.2.27-evidence.json)。


<a id="v1228"></a>

## v1.2.28：结构标签空白变体处理

2026-11-30。[PR #82](https://github.com/haohaomin/cursor-byok/pull/82) 已合入 `a8138ddb`。规则或选中文件正文中的空白闭合标签交给现有转换规则处理，修复连续 `</` 前置判断漏过 `< /file>`、制表符、换行和 Unicode 空白的情况。

- 三项基线失败转绿，779 项本地工作区回归、Clippy、最终分支/PR CI 和 Codex 审查通过；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46398817980) 与[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46400325130) 成功。主线 Linux 工作区 777 项，三个系统的插件专项各 68 项；不累加重叠结果。
- 发布提交 `7fa85d08f748afb8b84018d4ede35d79dd063d2d`，五个版本文件均为 1.2.28；标签包含修复并位于 main。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.28) 核验时为公开普通 Latest。已下载全部 20 项资产并核对大小/SHA-256，验证 7 份签名和三个更新清单的版本、平台、URL、签名与旧版校验和。公钥未变，中文说明已发布并回读。下载较慢后使用本机已有系统代理完成下载；未安装下载包。
- 真实 Cursor UI、供应商未验收；标签转换不代表完整提示词注入防护。PR #83 Google 模型目录修复不在本版本内。[实现记录](pull-requests/2026-11-30-pr229-whitespace-tags.md) · [结构化发布证据](releases/2026-11-30-v1.2.28-evidence.json)。


<a id="v1229"></a>

## v1.2.29：按账号实际结果同步 Google 模型目录

2026-11-30。[PR #83](https://github.com/haohaomin/cursor-byok/pull/83) 已合入 `1fea22b`。Google/Antigravity 模型目录不再从固定静态列表补录，只使用当前选中账号的发现接口实际返回值；失败、取消或空目录时保留已有目录和启停状态。

- 38 项 Google Deno 测试、Linux/macOS/Windows 宿主插件专项各 70 项通过；主线 Linux 工作区 777 项通过、31 项忽略，Clippy、前端和桌面跨平台检查通过。
- 发布提交 `6d6809f608533c5fd63eae9f36609e3231b0303f`，五个版本文件均为 1.2.29；标签位于 `origin/main`。
- [Release v1.2.29](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.29) 为公开普通 Latest。已下载全部 20 项资产并核对大小/SHA-256，验证 7 份签名和三个更新清单的版本、平台、URL、签名与旧版校验和；中文发布说明已发布并回读。
- 真实 Google OAuth、模型生成、原生桌面 UI 和 Gemini 3.8 账号可用性未验收；模型目录以账号实际接口结果为准。未测试 Issue #155 的 20 分钟任务。[实现记录](pull-requests/2026-11-30-pr437-account-regressions.md) · [结构化发布证据](releases/2026-11-30-v1.2.29-evidence.json)。


<a id="v1230"></a>

## v1.2.30：插件 HTTP 连接复用与代理更新

2026-11-30。[PR #84](https://github.com/haohaomin/cursor-byok/pull/84) 已合入 `aa1b6ea`。插件复用统一客户端缓存，代理设置保存后立即失效，环境代理变化按既有检查间隔刷新；旧响应继续完成，逐请求凭据、域名权限、HTTPS、禁止重定向和超时保持有效。原候选漏掉环境代理变化的缓存方案未采用。

- 最终 head `9386d92` 的分支/PR CI、Codex 审查、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46441079238) 和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46444071072) 通过。Linux 工作区 779 passed / 31 ignored，三平台插件专项各 72 passed；本地另有两项代理集成和九项网络专项，不累加重叠结果。
- 发布提交 `c0c44f2b8e1c83ccc50cdce8f3aa85466136026b`，五个版本文件为 1.2.30，位于 main；标签不变，原公钥不变。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.30) 核验时为公开普通 Latest。全部 20 项资产实际下载并验证大小/SHA-256、7 份签名及三个更新清单的版本/平台/URL/签名/旧版校验和。没有安装下载包。
- 真实 OAuth、原生 Cursor UI、实际系统代理设置切换和性能基准未验收。后续 PR #85 的 OAuth 轮询修复不包含于此版本。[实现记录](pull-requests/2026-11-30-pr360-plugin-pooling.md) · [结构化证据](releases/2026-11-30-v1.2.30-evidence.json)。


<a id="v1231"></a>

## v1.2.31：Codex OAuth 轮询错误与取消边界

2026-12-01（UTC 发布日期见证据）。[PR #85](https://github.com/haohaomin/cursor-byok/pull/85) 已合入 `6ab8fd3`。明确拒绝、过期及 slow_down 优先于裸 403/404 等待；设备令牌与授权码交换只接受成功 HTTP 响应；开始、轮询与交换检查取消，未采用上游无条件重试。内置 Codex 插件版本升至 0.1.10。

- 最终 head `8fa37ba` 的完整 PR CI 与 Codex 审查通过；Sourcery 额度跳过。重复分支 macOS 两次未获运行器，不算通过。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46453118860) 首轮同样只因 macOS 运行器分配失败，仅重跑该任务后四项检查全部成功；Linux 工作区 779 passed / 31 ignored，三平台插件专项各 72 passed。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46460122454) 成功；发布提交 `2dd023e90569bb56d3c02f205641e851eab4524f` 的五个版本文件为 1.2.31，位于 main，沿用原 updater 公钥。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.31) 核验时为公开普通 Latest。全部 20 项资产已下载，大小与 GitHub SHA-256 一致，7 份 Minisign 签名及三个更新清单的版本、平台、URL、签名或旧版校验和全部通过。未安装下载包。
- 真实 OpenAI 账号、原生 Cursor UI、取消后的实际宿主网络请求数量及错误草稿持久化尚未验收；Shell 审批测试 PR #86 不在此包中。[实现记录](pull-requests/2026-11-30-pr360-oauth-boundaries.md) · [结构化证据](releases/2026-12-01-v1.2.31-evidence.json)。


<a id="v1232"></a>

## v1.2.32：Shell 审批与终态回归

2026-12-01（UTC 发布日期见证据）。[PR #86](https://github.com/haohaomin/cursor-byok/pull/86) 新增六项审批等待、拒绝、取消、断流与后台确认回归；生产运行逻辑与 v1.2.31 相同。

- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46464790792) 四项全部成功；Linux 工作区 48 个 suite、785 passed / 31 ignored / 0 failed，分支与 PR CI 也已通过。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46467081780) 全部成功；五个版本文件一致，发布提交位于 main，沿用原 updater 公钥。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.32) 核验时为公开普通 Latest。20 项资产实际下载并核对大小与 SHA-256，7 份 Minisign 签名、三个更新清单全部通过。未安装下载包。
- 测试为合成客户端与 FakeProvider，真实 Cursor 审批未验收，#155 保持完成一半，未测试 20 分钟任务。正在开发的 Agent Store 上下文不包含在此包中。

[测试记录](pull-requests/2026-12-01-pr293-shell-approval.md) · [结构化发布证据](releases/2026-12-01-v1.2.32-evidence.json)。


<a id="v1233"></a>

## v1.2.33：Agent Store 挂载上下文

2026-12-01（UTC 发布日期见证据）。[PR #87](https://github.com/haohaomin/cursor-byok/pull/87) 修复 Cursor 已报告的 Agent Store 挂载信息在 BYOK 上下文编译中丢失的问题。路径、类别、别名和只读标记现在进入 append-only request-context；挂载变化、卸载、重启恢复和自动压缩都有回归覆盖。

- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46559468742) 四项全部成功：1068 passed / 31 ignored / 0 failed。PR #87 的分支 CI、PR CI、Codex 审查也已通过。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46560883156) 全部成功；合并提交 `f5718e5`，发布提交 `f33f09e`，五个版本文件一致，沿用原 updater 公钥。
- [Release v1.2.33](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.33) 为公开普通 Latest。20 项资产实际下载并核对大小/SHA-256，7 份 Minisign 签名和 3 个更新清单全部通过。未安装下载包。
- 范围边界：实现只投影客户端已报告的挂载元数据；真实挂载、权限强制、冲突通知、动态/继承挂载和云端 SendToAgent 仍未完成。

[Issue #244 记录](issues/2026-12-01-issue244-agent-stores.md) · [结构化发布证据](releases/2026-12-01-v1.2.33-evidence.json)。



<a id="v1236"></a>

## v1.2.36：取消请求时的插件写盘锁

- [Release v1.2.36](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.36) 已公开为 Latest；PR #90 合并提交 `a8c65407c5cbd591cd31638d1a3c352b4b39fa6f`，发布提交 `5c546f369a5ab024e6ca02fd90d6016ab8e4304f`。
- 取消插件数据更新后，实际写盘任务继续持锁，直到文件替换完成或失败。保留既有权限、原子替换和 Windows 短暂占用重试。
- 基线失败已复现；四项文件存储、77 项宿主插件、26 项 Codex 插件测试通过。主线 Linux 工作区 807 passed / 0 failed / 33 ignored，Deno 插件组及三平台生命周期检查另行通过。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46835574595) 与 [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46837210562) 全部成功。20 项资产已实际下载并核对大小和 SHA-256，7 份签名、`latest.json`、`portable-latest.json`、`update.json` 核验通过，更新源和公钥保持不变。
- 未安装到正式环境。该版本不包含后续 PR #91 时间展示或 PR #92 清理边界补修；当前账号选择、自动切换和真实 OAuth 验收仍未完成。

[实现与边界](pull-requests/2026-12-02-pr497-current-audit.md) · [结构化发布证据](releases/2026-12-02-v1.2.36-evidence.json)

<a id="v1235"></a>

## v1.2.35：Google 额度窗口与冷却保护

- [Release v1.2.35](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.35) 已公开为 Latest；PR #89 合并提交 `c8891e07a428911d6c3f2648fb881f535efd2d82`，发布提交 `d35028bdf6e6f0276c2b7ec2de4d48f8e56f90c3`。
- Google 账号分别显示 Gemini/Claude 的 5 小时与每周窗口，保留 0%、重置时间、未知窗口；部分摘要继续查询其他端点，禁用窗口标明不可用。
- 手动额度刷新和令牌轮换保留仍有效的推理冷却；取消登录/凭据导入不再生成账号草稿；额度暂不可用时显示刷新提示。
- Google 插件 53 项、宿主插件 75 项、主线 Linux 805 项工作区测试及三平台生命周期测试通过；Clippy、类型检查和格式检查通过。
- 自动发布运行：[CI](https://github.com/haohaomin/cursor-byok/actions/runs/46815409277)，[Release](https://github.com/haohaomin/cursor-byok/actions/runs/46816800060)。四平台 20 个资产已下载并核对 SHA-256，7 个签名和 `latest.json`、`portable-latest.json`、`update.json` 全部通过。
- 额度响应为合成 fixture；未做真实 Google OAuth 账号或桌面 UI 验收，不宣称实时值已与官方 IDE 一致。

[实现与边界](pull-requests/2026-12-02-pr466-quota-buckets.md) · [结构化发布证据](releases/2026-12-02-v1.2.35-evidence.json)

<a id="v1234"></a>

## v1.2.34：Hook 附加上下文交付

2026-12-01（UTC 发布日期见证据）。[PR #88](https://github.com/haohaomin/cursor-byok/pull/88) 修复工具回包、Shell 流事件和独立 Exec 消息中的 Hook 附加上下文丢失；Shell 终态保留到 StreamClose，确保退出之后到达的尾部通知也进入模型结果、工具卡片和检查点。

- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46572579923) 全部成功：1080 passed / 31 ignored / 0 failed；PR #88 的 Linux、Windows、macOS、前端 CI 和 Codex 审查通过。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46573944532) 全部成功；合并提交 `5066957`，发布提交 `f00c100`，五个版本文件一致，沿用原 updater 公钥。
- [Release v1.2.34](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.34) 为公开普通 Latest。20 项资产已实际断点续传并核对 GitHub 大小/SHA-256，7 份 Minisign 签名和 3 个更新清单的版本、平台、URL、签名/校验和全部通过。中文发布说明已回读。
- 范围边界：这是 Issue #244 的通知交付部分；真实 Cursor Hook、Agent Store 冲突生成、挂载权限、跨代理编排和 UI 仍未验收。Issue #155 保持完成一半，未运行 20 分钟任务。

[实现与边界](issues/2026-12-01-issue244-hook-context.md) · [结构化发布证据](releases/2026-12-02-v1.2.34-evidence.json)。


<a id="v1237"></a>

## v1.2.37：插件刷新、时间展示与取消保护

- [Release v1.2.37](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.37) 已公开发布；核验时为普通 Latest，发布提交 `1f4f9259`，来源提交 `0cf2c392`。
- 包含 #91 额度/冷却时间、#92 清理与重置保护、#93 快照顺序、#94 读取取消锁，以及 #95 重置后的迟到错误保护。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46891858523) 与 [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46894448991) 全部成功。主线 815 项工作区测试、单独运行的 85 项宿主插件测试通过；两组有重叠，不累加。
- 20 项资产通过 GitHub HTTPS 在 Windows 临时目录下载，核对大小/SHA-256 后经 SFTP 传回本机；本机再次验证大小、GitHub 摘要、7 份 Minisign 签名和三个更新清单，全部通过。
- 五个版本文件一致，公钥及更新源不变，未安装下载包。#96 重置卡消费补修不在此版本；真实账号和原生 Cursor 验收边界不变。

[结构化发布证据](releases/2026-12-02-v1.2.37-evidence.json)


<a id="v1238"></a>

## v1.2.38：重置卡到期与消费结果确认

- [Release v1.2.38](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.38) 已公开发布；核验时为普通 Latest，发布提交 `d71cbb4a`，来源提交 `6dc41d59`。
- [PR #96](https://github.com/haohaomin/cursor-byok/pull/96) 阻止已过期、恰好到期和格式无效的卡片提交，并要求消费接口明确返回 `code=reset` 才报告成功；内置 Codex 插件升级到 0.1.11。HTTP Date 仅用于预检，不能消除远端处理前到期的时间差。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46911017406) 与 [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/46918352321) 成功。主线 macOS 首次未获运行器，重跑通过；40 项 Codex、815 项工作区与另行执行的 85 项宿主插件测试通过，重叠组不累加。
- 2026-12-03（本地日期）完成实际下载验证：20 项资产大小/GitHub SHA-256、7 份 Minisign 签名、3 个更新清单全部通过。五个版本文件一致，公钥及更新源不变，中文发布说明已回读。
- 未安装下载包、连接真实账号或消费真实卡片。最近到期展示、账号偏好和自动切换不在此版本范围。

[实现与边界](pull-requests/2026-12-02-pr497-reset-card-expiry.md) · [结构化发布证据](releases/2026-12-03-v1.2.38-evidence.json)


<a id="v1239"></a>

## v1.2.39：构建成功，发布未完成

[发布工作流](https://github.com/haohaomin/cursor-byok/actions/runs/46921971707) 的四个平台构建全部成功，最终汇总步骤失败。REST 发布列表未返回草稿，各平台依次新建同名草稿；GraphQL 与按 ID 查询确认共有四份草稿，资产分散。v1.2.39 未公开，当时 Latest 保持 v1.2.38。保留 tag `43702eba`，不移动已预留版本；修复后由新的补丁版本交付 PR #97 功能。

[失败证据](releases/2026-12-03-v1.2.39-failure.json) · [流程修复](releases/2026-12-03-single-draft.md)


<a id="v1240"></a>

## v1.2.40：账号管理刷新、重置卡日期与发布汇总

- [Release v1.2.40](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.40) 已公开，核验时为普通 Latest；来源提交 `d1be108e`，发布提交 `3d11adb3`，五个版本文件一致，公钥与更新源不变。
- 交付 #97 管理页打开自动刷新、#99 可用重置卡的已知最近到期时间，以及 #98 单一草稿和按平台汇总更新清单修复。内置 Codex 插件为 0.1.12；不包含 #100 账号选择。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46934260764) 通过；[发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46938015164) 第一次因 macOS ARM 运行器未分配而未完成，失败作业重跑后四平台与发布汇总全部成功。沿用同一运行、同一版本提交和草稿 `466702158`；未移动标签，也未公开 v1.2.39 的旧草稿。
- 20 项资产经 Windows 下载并核对大小/SHA-256，再经 SFTP 传回本机独立核对；7 份 Minisign 签名、三个更新清单及全部平台 URL/签名/校验和通过。中文发布说明已更新并回读。
- 未安装下载包、连接真实账号、消费重置卡或进行 Cursor 原生 UI 验收；这些边界没有因发版而转为已通过。

[结构化发布证据](releases/2026-12-03-v1.2.40-evidence.json) · [首次失败及修复记录](releases/2026-12-03-single-draft.md)


<a id="v1241"></a>

## v1.2.41：持久化账号选择与输出前自动切换

- [Release v1.2.41](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.41) 已公开，核验时为普通 Latest。来源提交 `295f5d12`，发布提交 `2b75804e`，五个版本文件、公钥与更新源核验通过。
- 交付 [PR #100](https://github.com/haohaomin/cursor-byok/pull/100)：保存当前插件账号，默认关闭自动切换；开启后仅在任何 provider 输出之前尝试其他账号，外层重试共享绑定，迟到错误和目录结果不能覆盖手动选择。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46951837081) 四项成功；工作区 824 passed / 0 failed / 40 ignored，单独运行的 100 项宿主测试通过且与工作区重叠。本地含文档测试的计数为 826 passed。
- [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46954210592) 首次运行全部成功；四个平台共用草稿 `466790863`，公开时间为 2026-12-02 19:56:28 UTC。
- 20 项资产已实际下载并核对大小/GitHub SHA-256；7 份 Minisign 更新签名、三个更新清单的版本/平台/URL/签名/校验和全部通过。中文发布说明已更新并回读。
- 未安装下载包、连接真实账号或执行真实额度/重置卡请求；#497 保持部分完成。#512 自动审批仍处于独立实现前的审查阶段，不包含在此版本。

[账号选择实现与边界](pull-requests/2026-12-03-pr497-account-choice.md) · [结构化发布证据](releases/2026-12-03-v1.2.41-evidence.json)


<a id="v1242"></a>

## v1.2.42：工具执行前的独立自动审查

- [Release v1.2.42](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.42) 已公开，核验时为普通 Latest。来源提交 `b4076482`，发布提交 `d960ed7f`；五个版本文件、公钥及更新源均核验通过。
- 交付 [PR #103](https://github.com/haohaomin/cursor-byok/pull/103)：明确开启 Auto-review 的 Agent 请求先审查完整 Shell、WebFetch 和 MCP 动作，只接受完整正常结束的有效允许结果；取消、超时、截断、原始流未结束及结束后追加内容均不会自动放行。审查增加所选 BYOK 模型请求与费用。
- 最终分支、PR 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46976059229) 全部通过；本地 849 passed / 0 failed / 40 ignored（含文档测试），主线 Linux 为 847 passed。15 项 Transport、8 项生命周期/原始 HTTP 流及 34 项通知测试属于工作区覆盖，不重复累加。
- [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46979129204) 第一次运行六项作业全部成功；公开时间为 2026-12-02 22:08:24 UTC（本地 2026-12-03）。
- 20 项资产已实际下载并验证大小/GitHub SHA-256；7 份 Minisign 签名、三个更新清单的平台/版本/URL/签名/校验和全部通过。中文发布说明已更新并回读。
- 支持配置的 OpenAI Chat、OpenAI Responses 和 Anthropic 模型；插件模型保持原生审批。未安装下载包或执行真实 Cursor Auto-review、Hook、人工审批及真实模型判断质量验收；Issue #389 保持部分完成。

[实现与验证边界](issues/2026-12-03-issue389-auto-review.md) · [结构化发布证据](releases/2026-12-03-v1.2.42-evidence.json)


<a id="v1243"></a>

## v1.2.43：本机管理 API 与设置页布局修复

- [Release v1.2.43](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.43) 已公开，核验时为普通 Latest。来源提交 `20a9bba6`，发布提交 `a2048f85`；五个版本文件、原 updater 公钥及更新源均核验通过。
- 交付 [PR #104](https://github.com/haohaomin/cursor-byok/pull/104)：默认关闭的 `/byok/app/v1` 复用管理处理器，仅在回环监听可用；可选 Bearer/X-Api-Key，密钥脱敏、原子轮换与清除，保留原生插件安装授权。设置页同时修复虚拟行测量触发的 ResizeObserver 循环告警。
- 完整分支与[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46993883908) 四项全部通过；本地工作区 858 passed / 0 failed / 40 ignored（含文档测试），主线 Linux 为 856 passed。23 项前端状态测试、22 项合成浏览器检查、类型检查、生产与桌面 debug 构建通过。PR 重复 macOS 作业因托管运行器容量不足在执行前取消；不记作该次 PR CI 全绿，同 head 分支 macOS 与合入后主线均成功。
- [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46995923601) 第一次六项作业全部成功；公开时间为 2026-12-02 23:55:56 UTC（本地 2026-12-03）。
- 20 项资产已实际下载并验证大小/GitHub SHA-256；7 份 Minisign 签名、三个更新清单的平台/版本/URL/签名/校验和全部通过。中文发布说明已更新并回读。
- 未安装下载包，未执行原生 Tauri 窗口、剪贴板/目录选择或真实 Agent/模型验收。应用 API 密钥不构成本机进程之间的隔离。上游 #496 模型分组仅有初审，不包含在此版本。

[应用 API 使用说明](../app-api.md) · [实现与验证边界](pull-requests/2026-12-03-pr491-app-api.md) · [结构化发布证据](releases/2026-12-03-v1.2.43-evidence.json)


<a id="v1244"></a>

## v1.2.44：GitHub Copilot 内置插件

- [Release v1.2.44](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.44) 已公开，核验时为普通 Latest，`draft=false`、`prerelease=false`；来源提交 `0c579db9`、发布提交 `4ee5edec`，五个版本文件及原 updater 公钥均已核对；自动发布运行 [47039108292](https://github.com/haohaomin/cursor-byok/actions/runs/47039108292) 全部成功。
- 交付 [PR #105](https://github.com/haohaomin/cursor-byok/pull/105)，合并提交 `0c579db928b83c893f379f5451ee218cc8dbab7f`：按当前 API 2 独立接入 GitHub Copilot 内置插件，包含设备码授权、模型发现、Responses/Chat 路由、token 续期、重试和额度冷却；补充 `model_max_prompt_tokens_exceeded` 到现有自动压缩识别。
- 主线 CI [47037592765](https://github.com/haohaomin/cursor-byok/actions/runs/47037592765) 四项检查全部成功；24 项 Deno、无源码内置插件加载、18 项压缩回归和完整 Cargo workspace 回归通过。
- 20 项发布资产、7 份 Minisign 签名和 `latest.json`、`portable-latest.json`、`update.json` 三个更新清单已实际下载核验；结构化证据见 [2026-12-03-v1.2.44-evidence.json](releases/2026-12-03-v1.2.44-evidence.json)。
- 中文发布说明已更新并回读；公开时间为 2026-12-03 05:10:13 UTC。
- 未使用真实 GitHub/Copilot 账号、付费模型或真实 Cursor UI/安装包验收；插件 README 已说明 VS Code Copilot OAuth Client ID 和请求头的非官方使用风险。


<a id="v1245"></a>

## v1.2.45 模型组与输出前故障切换

来源日期：2026-12-03。

- [PR #106](https://github.com/haohaomin/cursor-byok/pull/106) 按当前架构独立实现上游 #496：模型组管理、优先级、输出前切换、Run 绑定、预算与实际来源用量、插件账号隔离和调用统计；补齐并发取消/冷却与单选 Tab 回归。
- 合并提交 `203aba45d1e7c62203e4c2849137be8fc3be272f`；发布提交 `1b7dbb5ab537f37a0c21062a7caf9b5d92f19dea`。五个版本文件一致；tag 位于 main，并包含已测试合并提交。
- [最终 PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47101115778)、[分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47101108633)、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47103420405) 与 [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47105532961) 全部通过。最终 PR Linux 工作区 892 passed / 0 failed / 43 ignored；插件专项 Linux/macOS 104、Windows 103，通过数有重叠。
- [Release](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.45) 为正常 Latest，draft=false、prerelease=false。实际下载 20 项资产，校验 GitHub SHA-256；沿用原 updater 公钥验证 7 份 Minisign 签名；三个更新清单的版本、仓库 URL、签名/校验和一致，中文发布说明已回读。[结构化证据](releases/2026-12-03-v1.2.45-evidence.json)。
- 未安装这些资产；真实 Cursor、供应商账号和原生桌面交互未验收，不运行 #155 的 20 分钟任务。

<a id="v1246"></a>

## v1.2.46：可配置自动压缩预留空间

日期：2026-12-03。按当前架构独立实现上游 PR #353 的配置目标，保留 10% 自动默认，支持固定 token 预留、清空恢复、每 Run 冻结和超限历史保护；补齐设置页、四种语言和最小窗口输入布局。

- [PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 实现 `f86320b9`，合并 `ae3ac60ada138e4b794b33c335f1a33be097003d`；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47129071257) 全部通过。
- 本地工作区 904 passed / 0 failed / 43 ignored；22 项定向和浏览器十组通过，Clippy、前端及 macOS debug/no-bundle 构建通过。PR Linux 工作区 902 passed / 43 ignored，平台/专项统计有重叠，不相加。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47131722422) 四平台及最终发布全部成功；发布提交 `74f684d165da04fef20097e4607db1dd45fe6241` 仅更新五个版本文件，包含已测试合并提交且位于 main。
- [v1.2.46](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.46) 为正常 Latest，draft=false、prerelease=false。20 项资产哈希、7 份签名与 latest.json / portable-latest.json / update.json 实际下载核验通过，所有 URL 指向本 fork 对应版本；中文说明已回读。
- 没有安装运行发布包、真实供应商/账号或原生 Cursor/Tauri 交互验收；#155 仍保持原有边界，不测 20 分钟。

[实现记录](pull-requests/2026-12-03-pr353-compaction-reserve.md) · [发布证据](releases/2026-12-03-v1.2.46-evidence.json)。


<a id="v1247"></a>

## v1.2.47：压缩提示词一致性与错误恢复

日期：2026-12-04。

- [PR #108](https://github.com/haohaomin/cursor-byok/pull/108) 补齐手动/自动压缩同源读取、模型名替换、文件重载及读取错误时的队列消息保存；审查缺口有失败基线，修复后本地 908 passed、0 failed、43 ignored，Clippy 和格式检查通过。真实 Cursor/供应商未验收。
- [PR #109](https://github.com/haohaomin/cursor-byok/pull/109) 把 CI 的 macOS ARM 镜像固定为发布已使用的 macOS 15。原主线的 macOS 作业三次因容量问题取消，均未执行任何步骤；两组新分支/PR CI 与[新主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47159566255) 全部通过，发布条件未削弱。[故障与验证](releases/2026-12-04-macos-ci-image.md)。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47162222581) 四平台及最终发布成功；来源 `71fb1a36d4b64296bd112c1e2b7b2dc27ecc07b4`，发布提交 `f487be477a1911cef8619ecc92fac83a95d79fac` 仅更新五个版本文件，包含 #108/#109 合并且位于 main。
- [v1.2.47](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.47) 为正常 Latest，draft=false、prerelease=false。20 项资产 SHA-256、7 份 Minisign 签名和 latest.json / portable-latest.json / update.json 三个清单实际下载核验通过；原公钥与更新源保持不变，中文发布说明已回读。
- 没有安装或运行发布包，不将合成供应商、服务器回归及构建通过描述成真实客户端验收；#155 不测试 20 分钟任务。

[使用说明](../compaction-prompts.md) · [修复记录](pull-requests/2026-12-03-pr343-compaction-runtime.md) · [结构化发布证据](releases/2026-12-04-v1.2.47-evidence.json)。

<a id="v1248"></a>

## v1.2.48：逐模型系统提示词

日期：2026-12-04。

- [PR #110](https://github.com/haohaomin/cursor-byok/pull/110) 独立实现上游 #208：逐模型开关、前后位置、32 KiB UTF-8 校验、持久化与备份；接通三种供应商协议、模型组来源、Run 快照、摘要预算与检查点，保留自动审批独立指令，补修 Select 的 Esc 冒泡。
- 本地全工作区 924 passed / 0 failed / 43 ignored；Clippy、格式、前端 25 项测试与构建、桌面 debug no-bundle、11 组 React 合成浏览器流程通过。最终分支/PR CI 通过，Codex 在最终 head 未报告问题；Sourcery 因额度跳过。
- 合并提交 `b81b778eda646dac5161f2edf8ed2fd4b26dcf41` 与最终测试 head 文件树一致。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47184258075) 第 2 次通过；首次依赖下载缓慢、人工取消时已进入缓存恢复阶段，随后仅重跑 Linux，没有代码检查失败。
- [四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47191928697) 成功，发布提交 `b3a772cdf5ea311008679aeb983bd381c23ca3bc` 仅更新五个版本文件且位于 main。[v1.2.48](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.48) 为正常 Latest；20 项资产 SHA-256、7 份 Minisign 签名及三个更新清单实际下载核验通过，中文说明已回读。
- 未安装或运行发布包，未验收真实 Cursor、供应商或原生桌面。#251 的内置提示词文件编辑与完整覆盖仍待处理；#155 不测试 20 分钟任务。

[实现记录](pull-requests/2026-12-04-pr208-model-system-prompts.md) · [发布证据](releases/2026-12-04-v1.2.48-evidence.json)。

<a id="v1249"></a>

## v1.2.49：CodeBuddy CN 与按账号每日签到

日期：2026-12-04。

- [PR #111](https://github.com/haohaomin/cursor-byok/pull/111) 将上游 #483 适配到 API 2，新增 CodeBuddy CN、持久化每日动作和批量 UI；修复轮换凭据丢失、系统指令/输出预算丢失及 OAuth HTTP 错误误等待。
- 本地 33 项 CodeBuddy Deno（全部五个内置插件共 180 项）、113 项宿主、25 项前端和八组浏览器回归通过，最终主线 Linux 工作区 924 passed / 0 failed / 50 ignored，Clippy、格式及桌面构建通过；最终分支/PR CI 与[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47221511967) 通过。
- PR #111 合并 `c8a50c1734199cbf85782c9df54973bce491fd60`，PR #112 宿主能力与缓存升级补修合并 `69fb534daa6ca4025ea27a553ed82eaf10373204`，均与对应测试 head 文件树一致。首次主线因发现宿主版本缺口主动取消，发布回调跳过；补修后重新完成主线检查与发布。[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47223691510) 成功，v1.2.49 为正常 Latest；20 项资产 SHA-256、7 份签名及三个更新清单实际下载核验通过，中文说明已回读。
- PR #111 的自动代码审查在主要实现 `d2d1fc45` 未报告问题，后续 OAuth 补修另有回归及最终 CI；该 PR 的 Sourcery 因补丁字符上限跳过。PR #112 初稿的能力与缓存意见已修复并通过回归、最终 CI 和 Sourcery 检查，未声称 Codex 重新审查最终补修。
- 未安装或运行发布包，未完成真实 CodeBuddy 账号登录、签到、供应商交互及原生 Cursor/Tauri 验收；#155 不测试 20 分钟任务。

[实现记录](pull-requests/2026-12-04-pr483-codebuddy.md) · [发布证据](releases/2026-12-04-v1.2.49-evidence.json)。

<a id="v1250"></a>

## v1.2.50：Cursor 模式提示词编辑

日期：2026-12-04。

- [PR #113](https://github.com/haohaomin/cursor-byok/pull/113) 补齐上游 #251 的模式提示词面板：公共前缀、七种模式完整覆盖、默认关闭、逐文档恢复和每 Run 快照；保留工具、runtime 与审批规则。
- 本地 936 项工作区、67 项定向、25 项前端状态和 11 组浏览器流程通过，Clippy、格式及桌面 debug 构建通过；最终分支/PR/[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47234688930) 全部通过。
- 合并 `69aa9082068e57f2cc0585b9a888149d3e0f8793` 与测试 head 文件树一致；Codex 审查无发现，Sourcery 因额度跳过。[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47236569918) 成功，发布提交 `be2cbb8679d34a3052f3e978f31904c55b2bafee` 只更新五个版本文件。
- 正常 Latest，20 项资产 SHA-256、7 份签名及三个更新清单已实际下载核验；中文发布说明已回读。
- 未安装或执行发布包；真实 Cursor、供应商与原生 Tauri 交互仍待验收。未测试 #155 的 20 分钟任务。

[实现记录](issues/2026-12-04-issue251-prompt-editor.md) · [发布证据](releases/2026-12-04-v1.2.50-evidence.json)。

<a id="v1251"></a>

## v1.2.51：Debug 日志配置恢复与压缩

日期：2026-12-04。

- [PR #114](https://github.com/haohaomin/cursor-byok/pull/114) 修复恢复和自动压缩时日志地址、路径与会话 ID 丢失；补齐本地会话 head 去重、缺省快照保留和显式清空的撤销语义。
- 最终提交 `08a643d6` 的本地工作区 943 passed / 0 failed / 50 ignored；Clippy、格式、54 项定向检查及 Windows Cursor 原生日志服务十项隔离验证通过。最终分支、PR 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47248743944) 全部通过，最终 Codex 审查无发现，Sourcery 因额度跳过。
- 合并 `d3866e9b5af4172fc9deb089fc69a64e4555af79` 与测试 head 文件树一致。[四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47250470285) 成功，发布提交 `1e189d7ac4215ed3521ced64d18588d98463ff7e` 只更新五个版本文件。
- 正常 Latest，20 项资产 SHA-256、7 份 Minisign 签名及三个更新清单实际下载核验通过；中文说明已回读。
- 未安装或运行发布包；真实模型驱动 Debug UI 和远程工作区未验收。原 #123 截图启动失败在当前原生日志服务未复现，不声称全部解决；未测试 #155 的 20 分钟任务。

[实现记录](issues/2026-12-04-issue123-debug.md) · [发布证据](releases/2026-12-04-v1.2.51-evidence.json)。

<a id="v1252"></a>

## v1.2.52：多项目工作区上下文

日期：2026-12-04。

- [PR #115](https://github.com/haohaomin/cursor-byok/pull/115) 保留 Cursor 提供的所有根目录及独立客户端 cwd；后续根或 cwd 改变时追加上下文，检查点恢复去重，保留 Windows/远程路径原文。
- 四项失败基线转绿；53 项编译、99 项关联和 948 项完整工作区回归、Clippy 与格式通过。最终分支、PR 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47257075300) 全部通过。
- Codex 审查 `0924c17b` 无发现，最终 CI head `fbd24b7d` 仅多文档同步；Sourcery 最终检查成功且无行内发现。合并 `ec19eeaedfbadec5172534a43c9daea2f5627d3e` 与最终 CI head 文件树一致。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47258884220) 成功，发布提交 `8b583821d3a1039a5e0d82615d23cfcfbf131002` 仅更新五个版本文件。正常 Latest，20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单实际下载核验通过；中文说明已回读。
- 未安装或运行发布包；原始 Set up workspace UI、真实模型驱动及远程文件访问未验收，#104 保持部分处理。未测试 #155 的 20 分钟任务。

[实现记录](issues/2026-12-04-issue104-workspace.md) · [发布证据](releases/2026-12-04-v1.2.52-evidence.json)。

<a id="v1253"></a>

## v1.2.53：生图不可用时的工具错误隔离

日期：2026-12-04。

- [PR #116](https://github.com/haohaomin/cursor-byok/pull/116) 将不可用生图的批准结果转为原生工具错误，保留同批工具、拒绝原因、取消、去重和续答。没有新增官方生图能力。
- 四项定向、69 项关联、952 项工作区回归、Clippy 与格式通过；最终分支、PR 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47265275886) 全部通过。Codex 审查最终 head 无发现，Sourcery 因额度跳过。
- 合并 `b84a7eac9a79bc0ecbed056e20dfe3c8283a2b83` 与测试 head 文件树相同。[四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47266928662) 成功，发布提交 `c5d7c5b66bf7db45f8fc724bc6726c59e9282853` 只更新五个版本文件。
- 正常 Latest，20 项资产 SHA-256、7 份 Minisign 签名及三个更新清单实际下载核验通过，中文发布说明已回读。
- 未安装或运行发布包；官方执行器候选在 PR #117 中，真实云端、客户端保存及图片卡片未验收，#480/#122 保持部分处理。未测试 #155 的 20 分钟任务。

[实现记录](issues/2026-12-04-issue480-image-executor.md) · [发布证据](releases/2026-12-04-v1.2.53-evidence.json)。

<a id="v1254"></a>

## v1.2.54：默认关闭的 Cursor 官方生图

日期：2026-12-04。

- [PR #117](https://github.com/haohaomin/cursor-byok/pull/117) 允许 BYOK Agent 经批准调用 Cursor 官方生图，并通过原生客户端读写保存图片；默认关闭，官方账号/模型/计费规则保持独立。
- 本地 968 项工作区、24 项定向、Clippy、格式、前端/桌面构建及中英文演示 UI 通过；Linux 首轮 CI 的超时测试时序断言已修正，最终分支、PR、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47272448872) 全部通过。
- 合并 `4900a768829dcd409c7091505176f3556a03911b` 与最终 CI head 文件树一致；Codex 审查无发现，后续仅修改测试与文档，生产代码相同。Sourcery 因额度跳过。
- [四平台自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47276318145) 成功，发布提交 `020e32351899d5c2b78f8e2b9d7dbc5a8599f067` 仅更新五个版本文件。正常 Latest；20 项资产、7 份 Minisign 签名、三个更新清单全部下载核验通过，中文说明已回读。
- 未安装或运行发布包；真实官方账号、云端、客户端文件审批和图片卡片未验。多图批量下载、选择目录与轮播仍未实现，#480/#122 保持部分处理。

[实现记录](issues/2026-12-04-issue480-official-images.md) · [发布证据](releases/2026-12-04-v1.2.54-evidence.json)。

<a id="v1255"></a>

## v1.2.55：插件辅助请求日志隔离

日期：2026-12-04。

- [PR #118](https://github.com/haohaomin/cursor-byok/pull/118) 修复普通插件 fetch 抢占模型调用日志和保存辅助正文的问题，模型流记录保持生效；不接入 Claude 订阅 OAuth 插件。
- 970 项工作区、49 项额外插件生命周期、Clippy 和格式通过。Windows 分支首轮夹具超时，同 head PR 检查及失败 job 重跑通过；最终分支、PR、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47286319434)均成功。
- 合并 `b11f98ea06a79a57f7adf037c5e4c099fdfcae7c` 与最终 CI head 文件树一致。[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47288180642)成功，版本提交 `4ae5bdab1fd8dab34450a298d1b8126ce88b6367` 只更新五个版本文件。
- 正常发布，核验时为 Latest；20 项资产、7 份 Minisign 签名、三个更新清单已实际下载核验，中文说明已回读。未运行安装包或检查/清理既有日志，真实账号和 UI 未验收。

[实现记录](pull-requests/2026-12-04-pr492-auxiliary-recording.md) · [发布证据](releases/2026-12-04-v1.2.55-evidence.json)。

<a id="v1256"></a>

## v1.2.56：模型发现边界

日期：2026-12-04。

- [PR #119](https://github.com/haohaomin/cursor-byok/pull/119) 修复目录循环分页、超大响应和重定向；超限返回错误，保留本机/局域网、路径前缀和自定义头。完整渠道管理仍未交付。
- 982 项工作区回归、Clippy、格式和最终分支/PR/主线 CI 通过；Codex 审查无发现，Sourcery 因额度跳过。
- 合并 `080292b9be82aad8bdbf3ea40a7667ad22ec809a` 与最终测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47290942533)、[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47292828527)成功。版本提交 `b1d3d1fd2be4a4fa2fd044b5ec9fee071cdcfc35` 只更新五个版本文件。
- 正常发布，核验时为 Latest；20 项资产哈希、7 份更新签名和三个清单全部下载核验通过，中文发布说明已回读。未运行或安装下载包，真实供应商和 Cursor UI 未验收。

[实现记录](pull-requests/2026-12-04-pr194-discovery-bounds.md) · [发布证据](releases/2026-12-04-v1.2.56-evidence.json)。

<a id="v1257"></a>

## v1.2.57：独立模型渠道与发布选择

日期：2026-12-04。

- [PR #120](https://github.com/haohaomin/cursor-byok/pull/120)补齐独立渠道、空渠道、成员管理与排序、批量推理、目录测速和版本 2 备份；补修缺字段备份意外切为全部模型及缓存子代理选择绕过发布范围校验。
- 初版本地 996 项工作区、审查补修后四项专项与 100 项关联回归通过；前端/桌面构建、中英文渠道 16 组和模型编辑 11 组浏览器回归通过。最终分支/PR CI、Linux 995 项工作区及主线 CI 全部通过。主线 macOS 首次因 GitHub ARM 容量排队失败，原代码仅重跑该 job 后通过。
- 合并 `aba9c4ff7dd745006c3b0fe15eca9fa30c8ba905`；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47313192887)、[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47316791963)成功。版本提交 `53925a90c06b3e1b4dcc315bcdc4d82e849d6080` 只更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产、7 份更新签名和三个更新清单下载核验通过，中文说明已回读。版本 1 备份停止支持，已存数据库模型升级保留。未运行或安装下载包，真实 Cursor/供应商及原生交互未验收。

[使用说明](../model-channels.md) · [实现记录](pull-requests/2026-12-04-pr194-channel-management.md) · [发布证据](releases/2026-12-04-v1.2.57-evidence.json)。

<a id="v1258"></a>

## v1.2.58：原生已读版本写入保护

日期：2026-12-04。

- [PR #121](https://github.com/haohaomin/cursor-byok/pull/121) 补齐原生 Exec 字段 58/59：模型 Read 委托客户端记录版本，隐藏读取保留模型已读记录，整份 Write 交由客户端拒绝覆盖未读到的变化；局部编辑保留原有竞态检查。
- 两项失败基线转绿，五项专项、十二项原生代码/临时文件对照、本地 1002 项工作区回归、Clippy 和格式通过；最终分支/PR/主线 CI 全部通过，主线 Linux 工作区 1000 passed / 0 failed / 50 ignored。Codex 最终提交审查无发现，Sourcery 完成且无行内发现。
- 合并 `2a709006547a48c3783f8919022c957a8fc7b0d3` 与测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47327949333)、[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47329944821)成功。版本提交 `1680a1355945c72f7e244e732b0afcfe8214d69a` 只更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份更新签名和三个更新清单已下载核验通过，中文发布说明已同步。未运行或安装下载包。
- 真实 Cursor UI、文件审批和 Agent Store 云同步未验收，#244 保持部分完成；未测试 #155 的 20 分钟任务。

[实现与边界](issues/2026-12-04-issue244-unread-write.md) · [发布证据](releases/2026-12-04-v1.2.58-evidence.json)。

<a id="v1259"></a>

## v1.2.59：原生 Responses WebSocket 连接复用

日期：2026-12-04。

- [PR #122](https://github.com/haohaomin/cursor-byok/pull/122) 新增原生 Responses 模型的 ws/wss 地址、Run 内连接复用与增量输入，保留代理/TLS、规范历史和模型参数；补齐外部 HTTP API 对此类模型的路由及状态参数验证。
- 原始 WS 和外部 API 失败均已复现；最终分支/PR/主线 CI 全通过，主线 Linux 59 个 suite、1023 passed、0 failed、50 ignored，另外 115 项插件检查通过。前端、桌面构建、六组浏览器检查及代理/TLS 回归通过；Codex 对最终功能提交审查无发现，Sourcery 因额度跳过。
- 合并 `6fa39569b04c9315dfe3f26746181fc9f2678efb` 与测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47345122994)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47347770884)成功。发布提交 `3dd745df1a121d98de132779127f2ccae5742c6a` 仅更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份更新签名及三个更新清单已实际下载核验通过，中文说明已回读。未运行或安装下载包。
- Codex/ChatGPT 插件 WebSocket、MCP hub、真实供应商/原生 Cursor 验收及性能收益仍未完成；不将整个上游 #193 标为已解决。

[使用说明](../responses-websocket.md) · [实现与边界](pull-requests/2026-12-04-pr193-responses-websocket.md) · [发布证据](releases/2026-12-04-v1.2.59-evidence.json)。

<a id="v1260"></a>

## v1.2.60：修复 Docker 构建与数据持久化

日期：2026-12-04。

- [PR #123](https://github.com/haohaomin/cursor-byok/pull/123) 补齐 Docker 的 Semble 工作区输入与前端图标，删除过时目录复制，将非 root 运行用户的主目录设为持久化的 `/data`；新增完整镜像 CI、容器验收和部署说明。
- 原构建缺失和运行目录 PermissionDenied 均已复现。Linux ARM64 与 x86_64 完整构建及真实容器验收通过，覆盖健康检查、管理接口隔离、静态页面、配置写入、重建后数据库及文件保留和正常退出；测试容器、数据卷、临时镜像与源码已清理，日志保留。
- 最终分支/PR/主线 CI 全部通过，主线 Linux 59 个 suite、1023 passed、0 failed、50 ignored。Sourcery 的环境变量依赖意见已修复并复测；Codex 对前一提交无发现，未将其视为最终脚本提交的重新审查。
- 合并 `cfcb0fbd9c8358193749248a360d111142aa687a` 的生产内容与已测试 head 一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47352786234)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47355431017)成功。发布提交 `a95f1afe6bed87444995e59001c74c06e2a5b9c8` 仅更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份更新签名及三个更新清单已实际下载核验通过，中文说明已回读。未运行或安装下载包。
- Docker 使用者需从本版源码重新构建，未向镜像仓库发布预构建镜像。Docker Desktop、真实供应商/插件账号及宿主机 Cursor 接管未验收；不将整个 #146 标为彻底完成。

[部署说明](../docker.md) · [复现与验证](issues/2026-12-04-issue146-docker.md) · [发布证据](releases/2026-12-04-v1.2.60-evidence.json)。

<a id="v1261"></a>

## v1.2.61：Codex 插件 WebSocket 连接复用

日期：2026-12-05。

- [PR #124](https://github.com/haohaomin/cursor-byok/pull/124) 新增明确可选的 OpenAI Codex (WebSocket)，模型名带传输后缀，共用已有 ChatGPT 账号、刷新和额度处理；同一 Run 内复用连接并续传新增输入。
- 宿主按插件、Provider、账号、凭据及 Run 隔离连接；SDK 确认终态后才允许复用，取消、解析失败和调用丢弃关闭连接。明确未完整响应清空续传状态，下一次发送完整历史；结构化 401/429 继续进入现有授权和限流处理。
- 最终分支/PR/主线/Docker CI 全部通过；主线 Linux 工作区 59 个 suite、1027 passed、0 failed、51 ignored，插件专项 Linux/macOS 120 项、Windows 119 项通过。本地 187 项内置插件 Deno、Clippy、格式和链接检查通过。
- 首轮分支 Windows 遇到插件定义加载超时，相关断言未执行；同一提交的 PR Windows 通过，失败项原样复跑通过。Codex 的未完整响应续传意见已用失败回归补修；最终提交未另触发 bot 审查，Sourcery 额度不足。
- 合并 `3dfaf9fedc412c30f14fbd182fa184c8a67b0159` 与测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47371911771)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47374625461)成功。发布提交 `4100069fc39f92f12af72d1a6ec883908eac68d3` 仅更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份更新签名和三个更新清单已实际下载核验，中文说明已回读。未安装或运行下载包。
- 真实 ChatGPT 账号、原生 Cursor 和性能仍待验收；MCP 网关仍未实现，不将整个上游 #193 标为完成。

[使用说明](../responses-websocket.md) · [实现与边界](pull-requests/2026-12-04-pr193-plugin-websocket.md) · [发布证据](releases/2026-12-05-v1.2.61-evidence.json)。

<a id="v1262"></a>

## v1.2.62：独立 MCP 网关与管理页

日期：2026-12-05。

- [PR #125](https://github.com/haohaomin/cursor-byok/pull/125) 按当前 Rust/React 架构独立实现上游 #193 的 MCP 聚合目标，支持多后端目录、唯一名称路由、连接测试、独立凭据和配置导出；不会覆盖 Cursor 配置。
- 网关仅在实际回环监听时挂载，校验来源和密钥；远程后端要求 HTTPS。SQLite revision 防止旧配置覆盖和重复密钥轮换；取消通知先于会话清理，调用方退出也会取消，不自动重跑工具。故障诊断丢弃后端正文、地址和凭据。
- 15 项 MCP 回归、本地 60 个 suite/1045 项工作区、Clippy、前端/桌面及十组合成浏览器流程通过；最终分支/PR/主线/Docker CI 全通过，Windows/macOS 各 15 项网关回归通过。Linux 工作区 1043 passed、0 failed、51 ignored，插件专项 Linux/macOS 120 项、Windows 119 项通过。
- 初版 PR Windows 的两项既有插件加载超时没有在最终修订中重现；最终两组跨平台 CI 均直接通过。Sourcery 最终检查成功，13 个讨论已处理，未发布公开评论。
- 合并 `99e4d7d911acc591791a416bdd56115bd70852c2` 与测试 head 文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47492662051)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47494463102)成功。版本提交 `386da66b712f5e2a62d7844ad41aa5351c9cc5c8` 仅更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份更新签名和三个更新清单实际下载核验通过，中文说明已回读。未安装或运行下载包。
- 真实 Cursor、用户实际 MCP 后端和远程端口转发未验收；不将整个上游 #193 的全部使用场景标为完成。

[使用说明](../mcp-gateway.md) · [实现与验证](pull-requests/2026-12-05-pr193-mcp-gateway.md) · [发布证据](releases/2026-12-05-v1.2.62-evidence.json)。

<a id="v1263"></a>

## v1.2.63：用户 Hook 与手动摘要恢复

日期：2026-12-05。

- [PR #126](https://github.com/haohaomin/cursor-byok/pull/126) 修复用户消息、前置消息和运行中插入丢失 Hook 上下文的问题，包括 Agent Store 冲突提示；空正文的前置 Hook 也能传到模型。
- 手动 `/summarize` 请求中的 Hook 先保存再送入摘要，失败后仍可恢复；相同输入重试不重复，内容改变可区分新的语义事件。自动压缩保留当前回合 Hook，旧回合 Hook 随历史进入摘要。
- 四项输入失败基线、一项手动摘要失败基线已复现并修复。六项输入专项、48 项压缩回归、66 个 Cursor 3.33.23 原生纯函数对照通过；最终本地 64 个 suite / 1054 passed / 0 failed / 51 ignored，Clippy 与格式检查通过。
- 最终分支/PR/主线 CI 和 Docker 检查全部通过；主线 Linux 工作区 1052 passed / 0 failed / 51 ignored，插件生命周期 Linux/macOS 120 项、Windows 119 项通过。Sourcery 两项意见已处理，最终检查成功且无新增行内意见；未发布公开评论。
- 合并 `8e34c51bea157afad7d8fe7e5dc507a2dd40713d` 与最终测试提交 `1d336234a3cfa7851320dde93601eeb7f0df2730` 的文件树一致；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47509600675)和[四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47510745407)成功。版本提交 `e15f5e27be6bc6d3436852d10f47d80feb4579af` 仅更新五个版本文件。
- 正常发布、核验时为 Latest；20 项资产 SHA-256、7 份 Minisign 签名和三个更新清单已实际下载核验。中文发布说明已回读，未安装或运行下载包。
- 真实 Cursor Hook 和共享存储待验收，完整跨代理编排尚未完成；上游 #244 保持部分完成，不执行 #155 的二十分钟测试。

[实现与验证](issues/2026-12-05-issue244-user-hooks.md) · [发布证据](releases/2026-12-05-v1.2.63-evidence.json)。

<a id="v1264"></a>

## v1.2.64：会话 Hook 与手动摘要上下文保留

日期：2026-12-05。

- [PR #127](https://github.com/haohaomin/cursor-byok/pull/127) 修复客户端已发送的 sessionStart 上下文被忽略，并补齐手动摘要前保存、失败重试和成功后保留最新上下文。
- 八项新增回归、本地工作区 1062 项、最终身份定向复测和 Clippy 通过；最终分支、PR、Docker、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47525826853) 通过。Windows PR 首轮插件超时，单独重跑成功；未调整测试时限。
- [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47527254185) 四平台完成，正常 Latest；20 项资产、7 份签名、三个更新清单实际下载核验通过，中文说明已回读。发布提交 `adacf54e227fd316ab6aa0aed1922514c7c0a481` 仅更新五个版本文件。
- 真实客户端 Hook 对照使用本地脚本 Provider；手动摘要续修、真实模型、Agent Store 和运行中上下文更新边界按报告保留。未安装或运行发布包，#244 保持部分完成。

[实现与验收](issues/2026-12-05-issue244-session-hooks.md) · [发布证据](releases/2026-12-05-v1.2.64-evidence.json)。

<a id="v1265"></a>

## v1.2.65：实时上下文与 Run 交付修复

日期：2026-12-06。

- [PR #128](https://github.com/haohaomin/cursor-byok/pull/128) 修复运行中普通用户消息及 InjectContextAction 只交付文字、遗漏规则/Hook 上下文的问题。上下文与用户消息原子保存，保持追加式历史与 A→B→A 的变化顺序。
- 上下文加载跨越原 Run 结束时自动续跑并确认，保留最新执行限制；取消/替换释放旧加载，迟到响应按编号隔离；已保存输入重放直接确认，避免重复调用模型，替代 Run 保留输入回执。
- 19 项新增回归，本地工作区 1081 项、最终 27 项定向复测及 Clippy 通过。最终分支、PR、Docker、[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47537622030) 均通过；Linux 工作区 1079 passed、0 failed、51 ignored，插件生命周期 Linux/macOS 120 项、Windows 119 项通过。
- 合并 `4ecee0fd3cb410029f3c28e3bd7fad8959399d01` 与已测提交 `c9dc2b6f2d932cd80a75b08f7994aea09a51c819` 文件树一致；[自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47539089862) 四平台完成。发布提交 `008e830a133d3388c919283e103fcc06b2738ee6` 只更新五个版本文件。
- 正常 Latest，20 项资产 SHA-256、7 份签名和三个更新清单实际下载核验，中文说明已回读；未安装或运行下载包。
- 本次实时上下文修复的真实 Cursor UI、外部模型、跨传输交接和完整 Agent Store 编排仍未验收，#244 保持部分完成；不测试 #155 的二十分钟任务。

[实现与验证](issues/2026-12-05-issue244-live-context.md) · [发布证据](releases/2026-12-06-v1.2.65-evidence.json)。
