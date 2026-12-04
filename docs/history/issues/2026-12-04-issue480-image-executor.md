# Issue #480 / #122：生图执行边界与失败隔离

日期：2026-12-04。源码基线：`ec19eeaedfbadec5172534a43c9daea2f5627d3e`；实现分支基于仅更新版本文件的 `v1.2.52`。

**已复现并修复「生图执行器不可用导致整轮对话失败」的独立缺口。官方生图执行器仍未接入，本次不提供图片生成能力，也不代表 #480 或 #122 已解决。**

## 原始需求

- [#480](https://github.com/leookun/cursor-byok/issues/480)，OPEN：Windows 10 自定义 BYOK 模型调用 GenerateImage 报错，官方 Composer / Auto 可用。希望同一对话的文字与代码走 BYOK，生图走 Cursor 官方服务，或提供明确的混合模式。
- [#122](https://github.com/leookun/cursor-byok/issues/122)，OPEN：要求同时生成多图。正文截图包含生图取消卡片；评论截图和文字还要求批量下载、沿用目标目录及图片左右切换。没有原始工具调用、服务器响应或同版本请求追踪。

多图执行、文件保存与 Cursor 自身的图片查看界面是不同验收项。两个失败工具均返回结果，不等于成功生成两张图片；不能以隐藏 GenerateImage 或新增其他供应商生图 API 代替 #480 的官方混合路由要求。

## 当前实现与复现

```text
server/src/cursor/
├── compile/model.rs                    # BYOK 模型不声明生图能力
├── prompting/compiler.rs               # 未声明能力时从工具目录移除 GenerateImage
└── tools/
    ├── tool_call_dispatch/interaction.rs # 转发客户端交互、接收批准或拒绝
    └── tool_call_result/interaction.rs   # 将响应转换为工具结果
```

模型仍可能发送不在当前目录中的调用，例如旧历史中的工具调用；本次合成测试主动构造该输入，不声称真实模型一定会如此选择。

修复前的两项独立探针：拒绝生图正常返回带原因的 GenerateImage 错误；批准则返回 `Error::Provider("GenerateImage requires a configured server-side image executor")`，未形成工具完成结果。第二项预期「工具失败而非对话失败」的断言失败。运行时会把该错误交给整轮错误通道，导致其他工具和续答不能正常收尾。

本次仅修改终止结果转换：没有执行器时返回 `GenerateImageResult::Error` 和规范工具错误，明确没有生成图片。原始调用 ID 保持不变；工具能力、审批要求及客户端路径均不改变，不发网络、Read、Write 或 Shell 来伪造生图。

## 回归覆盖

`server/tests/generate_image.rs` 覆盖：

1. 批准后得到一次带原调用 ID 的图片工具错误，不含图片或成功结果；重复批准不重复完成。
2. 拒绝保留用户原因。
3. 中断后迟到批准不恢复执行。
4. 两个生图调用与 Read 同批执行，反序及重复响应不会串任务；两个独立图片错误和 Read 成功各完成一次，FakeProvider 收到三项结果并续答，流正常结束并发布 checkpoint。旧历史保持前缀，提示词不变，仍不声明生图能力。

最终四项定向、69 项关联以及 59 个工作区 suite（952 passed、0 failed、50 ignored）通过，Clippy workspace/all-targets `-D warnings` 与格式检查通过；最终分支/PR/主线 CI、四平台发布和 v1.2.53 的 20 项资产、7 份签名、三个更新清单核验通过，结果及交付状态见[结构化证据](2026-12-04-issue480-image-evidence.json)。这些是合成协议测试，未调用 Cursor 官方云端，也未生成或写入真实图片。

## 原生 Cursor 静态契约

检查本机 Cursor **3.31.15** 的两个已安装 Agent Host 文件，使用 REA 静态分析，不执行安装包代码，不修改 Cursor：

| 文件 | SHA-256 | REA Evidence |
| --- | --- | --- |
| `cursor-agent-host/dist/3891.js` | `328a1fcb75f9c36b40b156192bd0b5aad910fbf8f18a55df306f87daae63a60c` | `ev_1ebb7d1ea2d507e6d4e5c169a42484201249bcd8cc4a50de204eb62a5d4d9ec0` |
| `cursor-agent-host/dist/2567.js` | `91d91694a3e46833812abdc495b797cabea3a587b4e6f010945879c246c08bbd` | `ev_7c1f837fd5f3b4caa8ad760ae39b1d58b8b3e40e2bee1e187f024d7b3f18bf02` |

各选中一个文件且语法解析无失败；分别有 157 / 160 个文件未选中，语义保留及第二份文件的别名展开达到限制。结论来自可见函数数据流，不能扩展成完整应用或真实账号验收。

可见原生执行路径：

```text
客户端批准（仅含描述，没有图片）
  → 原生 Read 读取参考图，失败则不生成
  → RunGenerateImage(description, referenceImages, modelId, maxMode, aspectRatio)
  → 云端图片数据 / 明确错误
  → 原生 Write.fileBytes 写入客户端项目或 artifacts 的 assets 目录
  → 确认写入成功后生成预览与工具完成结果
```

目录来自客户端环境，缺少项目/工作区时报错；不得用 BYOK 服务器 HOME/cwd 替代。原生文件名按图片 MIME 类型确定扩展名；取消、模型受限、内容限制、读取失败和写入拒绝均有独立路径。

当前仓库 RPC 定义已有 RunGenerateImage，但尚缺安装版本中的 `aspect_ratio = 5` 以及两项错误字段。本次未修改协议，因为尚未接入服务。已存在的 Cursor 反向代理不等于 Agent 工具执行器；默认模型接口当前返回 BYOK 模型，也不能直接拿该模型 ID 请求官方生图。

## 后续完整接入要求（尚未实现）

```text
用户明确启用官方生图 + 当前 Cursor 官方登录
  → 仅在当前请求生命周期持有身份，不持久化到历史/日志
  → 确定官方可用模型及账号权限，拒绝本地模拟身份
  → 原生读取参考图 → 官方云端请求 → 原生二进制写入
  → 成功后返回真实路径与预览；失败返回工具错误
  → 多调用分别保存/完成；取消后不再发云端请求或写入
```

需要同时覆盖设置读写和 UI、当前请求身份绑定、官方模型选择、云端错误、实际文件权限、并发与取消；不得自动切换账号或把 BYOK 供应商密钥转发给 Cursor。真实账号的权限/计费与云端可用性、客户端保存与图片卡片均待验收。#122 的轮播和批量下载仍属于未完成的客户端界面需求。

本轮没有读取正式账号令牌、调用付费模型、安装发布包或测试 #155 的 20 分钟任务。

## 交付记录

[PR #116](https://github.com/haohaomin/cursor-byok/pull/116) 已合入，最终 head `8b8775810b78d49f13fe2299c1f6363fdd1c4e03`；合并 `b84a7eac9a79bc0ecbed056e20dfe3c8283a2b83` 文件树与其一致。Codex 对该 head 审查无发现，Sourcery 因额度跳过。分支 CI `47261733398`、PR CI `47261741064`、主线 CI `47265275886` 均成功。

自动发布 `47266928662` 成功，版本 `v1.2.53`，发布提交 `c5d7c5b66bf7db45f8fc724bc6726c59e9282853` 只更新五个版本文件。正常 Latest，20 项资产、7 份签名及三个清单全部核验，中文发布说明已回读；[发布证据](../releases/2026-12-04-v1.2.53-evidence.json)。

本报告描述 PR #116 的历史范围。后续默认关闭的官方执行器候选已在 [PR #117](https://github.com/haohaomin/cursor-byok/pull/117) 提交，尚待 CI/审查及真实验收，不属于 v1.2.53。
