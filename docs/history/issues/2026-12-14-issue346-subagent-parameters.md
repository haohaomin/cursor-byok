# #346 / #118 子任务派发时丢失模型参数

已在父任务派发阶段复现并本地修复模型参数丢失。此缺口影响 [#346](https://github.com/leookun/cursor-byok/issues/346) 的思考强度和 [#118](https://github.com/leookun/cursor-byok/issues/118) 的 Fast 选择。原帖未提供实际请求，仍无法断定用户看到的 Fast 是模型名称还是加速参数。两项均保持待实机验收。

## 定位

[上一轮验证](2026-12-11-issue118-346-options.md)分别检查了 Cursor 设置的提交和子请求发往 HTTP 的参数。两者之间还需要服务端把模型选项传回 Cursor。3.34.8 的 SubagentArgs 第 21 号字段是重复的 RequestedModel.ModelParameterValue。此前本地协议没有该字段，服务端也只保留了角色设置的模型 ID。

```text
Cursor 父请求
  → cursor/compile/model.rs         按子代理类型读取指定模型及参数
  → cursor/compile/run.rs           按模型 ID 保存候选及父模型参数
  → cursor/tools/runtime.rs         先确定本次模型，再选择匹配参数
  → cursor/tools/codec/request.rs   将模型和参数写入 SubagentArgs
  → Cursor                         仅给匹配且无已有参数的选择填值
  → 子请求                          沿用已有的模型配置与供应商转换
```

- 角色设置只在类型和模型 ID 同时匹配时生效。手动指定不同模型或自动选中 Explore 模型时，取其自身候选参数。父模型与候选 ID 相同则父模型参数优先。
- 未知模型和恢复已有子任务均不写入新的参数。模型参数保留在执行上下文，工具参数、模型提示词及历史中无需增添这些字段。未复制模型凭据。
- maxMode 与带 ID 的参数是独立字段。此改动只传递原有参数，没有把 maxMode 推断成某个 effort。

## 验证

1. 新增独立 Protobuf 解码回归。修复前 Explore 的模型 ID 正确，实际参数为空，预期为 reasoning=xhigh 和 fast=false。修复后验证指定模型、父模型继承、切换候选、不同角色、未知模型、恢复等路径。
2. [隔离验证脚本](reproductions/issue346_subagent_spawn.mjs)核对已安装 Cursor 3.34.8 的工作台文件哈希及协议字段，仅运行派发转换和参数合并函数。5 个场景通过。空参数保持空，匹配且无参数时填入，已有选项、不同模型和空模型列表保持不变。
3. [HTTP 测试](../../../server/tests/subagent_reasoning.rs)通过本地 Chat 和 Responses 端点观察子 Run 的最终请求。该测试直接构造子请求，原生客户端运行和真实供应商还需独立验收。

服务端库、子代理准入、模型上下文、出站和工具派发合计 679 项通过。扩展 HTTP 测试后两个端点共 18 次请求通过，覆盖父、子请求中显式 disabled 与本地保存 high 组合，出站均为 none。固定工具说明一度变更导致前缀摘要不匹配，已恢复固定工具资产，按类型选择规则随当轮上下文提供。前缀稳定性 13 项复跑通过。

## 目录默认档位覆盖已保存的配置

2026-12-14，工作树基于 `111231ca`。上游 [#346](https://github.com/leookun/cursor-byok/issues/346) 和 [#118](https://github.com/leookun/cursor-byok/issues/118) 仍开放且没有正文或评论。[#337](https://github.com/leookun/cursor-byok/issues/337) 同时报告队列阻塞和子代理档位显示差异。本次在开发版复现了缺少偏好时默认强度选错的问题，尚未取得原帖同次请求。

```text
server/src/
├── model/configuration.rs             # 读取当前模型类型的已保存强度，合并请求参数
└── cursor/services/model_catalog.rs    # 发布可选档位与两种 Max Mode 下的默认值
    ↓ AvailableModels
Cursor 新建子任务 → 解析本次参数、偏好和目录默认值 → 构造子请求
    ↓ RequestedModel
cursor/compile/model.rs → ModelConfig::configure → 出站请求
```

旧目录把全部内置模型的默认值固定为 High。客户端选择默认值后会将其作为明确参数提交，服务端正常保留这个请求值，导致模型上保存的其他档位没有生效。两个新增回归在修复前均失败。设置 Low 时得到 High，设置“不传入”时目录仍显示推理选项。

| BYOK 模型配置 | 现在的目录行为 |
| --- | --- |
| OpenAI 或 Anthropic 保存具体档位 | 普通模式与 Max Mode 均默认使用该档位，Fast 默认关闭，保留其余可选档位 |
| OpenAI 未设置 | 沿用 High |
| OpenAI 选择“不传入” | 不发布无效的推理档位，保留 Context 和 Fast，GetUsableModels 同步移除思考标记 |
| 插件模型 | 沿用原有 High 默认值 |

已有对话、存储的偏好和历史不被重写。Cursor 3.34.8 的提交函数仅在当次参数列表为空时读取偏好。例如已保存 Max 偏好，派发消息仅含 Fast 时，缺失的 reasoning 取目录默认值。已有明确 reasoning 时遵循请求值。BYOK 中的“不传入”继续在出站时抑制该字段。

### 对照验证

[隔离运行脚本](reproductions/issue346_catalog.py)创建临时 HOME 和 SQLite，在回环端口启动开发版服务。写入 12 个合成模型，获取实际 AvailableModels 响应及两个 GetUsableModels 入口的响应后关闭服务。两条可用模型路由返回内容一致，12 个模型的 ID 和思考标记均与主目录一致。[解析脚本](reproductions/issue337_effort.mjs)先校验安装包哈希，用检索扩展的 protobuf 编解码器解析响应，再在隔离环境运行两种工作台的模型选择与参数提交函数。两种工作台共用原生变体匹配函数。偏好和派发参数由脚本提供。

| 3.34.8 工作台 | 修复前不符 | 修复后不符 |
| --- | ---: | ---: |
| Desktop | 104 / 288 | 0 / 288 |
| Glass | 104 / 288 | 0 / 288 |

每组包含 12 个模型、两种 Max Mode、三种 Fast 输入（缺省、false、true）及四种推理参数与偏好组合。每次同时检查 272,000 的上下文和 Fast。前后响应分别保存在本地 `target/issue346-hyg58k2b/catalog.pb` 与 `target/issue346-olsjy6sd/catalog.pb`。原有十组简化目录测试也通过。

```sh
cargo build --locked --offline -p cursor-server --bin cursor-server
python3 docs/history/issues/reproductions/issue346_catalog.py
node docs/history/issues/reproductions/issue337_effort.mjs
```

这次对照覆盖目录到子请求提交前的解析。没有启动 Cursor 窗口、访问正式账号或向供应商提交内容。卡片显示、旧偏好刷新、真实模型请求和 #337 的排队问题仍待现场验证。

模型目录专项 11 项通过。新增两项的修复前后结果分别见 `target/issue346-catalog-red.log` 与 `target/issue346-catalog-green.log`。服务端构建、全工作区 Clippy、格式及差异检查通过。

全量分组首轮 1,342 项通过，1 项失败。Anthropic 拒绝执行回归 `refused_tools_never_reach_cursor_exec_messages` 等待结束帧超过 3 秒。单独三次均通过，保持原超时和四线程复跑该组，14 个目标共 180 项通过。超时原因未确认，未修改该测试和拒绝执行逻辑。首轮日志为 `target/issue346-catalog-group*.log`，单项日志为 `target/issue346-refusal-{1,2,3}.log`，整组复跑为 `target/issue346-repeat-group3.log`。

用复跑结果替换首轮的第 3 组，按目标和测试名核对，最终 **64 个目标，1,343 项通过、0 失败、0 忽略、0 过滤**。上轮 1,341 项均保留，新增两项为模型目录回归。包含 13 项前缀稳定性及两种 OpenAI 协议的子任务参数测试。
