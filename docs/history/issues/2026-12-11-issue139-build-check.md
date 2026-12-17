# #139：Build 提交与批准计划恢复核查

基线 `19943c5c` 下，已安装 Cursor **3.34.8** 的 `acceptPlan` 方法在四项隔离调用中正确提交计划字段；服务端批准后重开 SQLite 的四种组合也通过。没有复现需要修改生产逻辑的缺口。#139 保持部分完成，原生 Build UI、实际审批和真实模型仍待验收。

## 证据来源

上游 #139 本轮读取仍为 OPEN、无评论，正文只有截图，最后更新于 2026-06-17。此前 [3.33.23 实机记录](2026-12-05-issue139-real-plan.md)证明创建、同文件修改、Plan 拒绝源码、手动切 Agent 后写入，但未覆盖 Build。此次客户端版本已是 3.34.8，不将旧版本方法或 UI 结果当作现版结论。

读取已安装 `workbench.desktop.main.js`，SHA-256 为 `73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9`。方法、模式转换函数及枚举均从该文件提取；没有加载应用引导代码或启动 Cursor 会话。[探针](2026-12-11-issue139-build-probe.cjs)在执行前核对该摘要，不适用于任意后续版本。

REA CLI 对指定文件进行了静态分析，但解析后的静态分析阶段达到 2048 MiB worker 内存上限，图不完整；其他 4261 个清单文件也未分析。保留的父证据 ID 是 `ev_3453382abf3355cad838a5b339839be159b00efa7ac9e29eed69af865c23f446`，完整本地文件为 `/tmp/issue139-rea-current-evidence.json`。下述精确字段及方法调用结论来自普通文件读取和隔离探针，不声称由完整 REA 图证明。使用本机已有 Node 24.22.3 运行 CLI，未更改 MCP 配置或安装分析引擎。

## 客户端局部契约

静态定义与当前服务端 proto 的执行字段 1–8 一致；客户端另有 9/10 两个语音布尔字段，本轮未验证语音功能。Build 使用完整计划文件内容（包括 YAML）及 URI，执行模式为 Agent 或 Multitask，并保留已有 kickoff ID。

| 隔离调用场景 | 方法实际选择的提交入口 | 结果 |
| --- | --- | --- |
| 现有 NAL 会话，Agent | conversationActionManager | 通过 |
| 现有 NAL 会话，Multitask | conversationActionManager | 通过 |
| 普通本地会话，Agent | submitChatMaybeAbortCurrent | 通过 |
| NAL 会话有阻塞中的 AskQuestion | submitChatMaybeAbortCurrent | 通过 |

四项均断言恰提交一个 ExecutePlanAction，完整正文逐字节一致，URI、模式及 kickoff ID 正确。测试直接执行提取的方法和模式转换，存储、UI、提交服务及 protobuf 构造器由替身提供；这是方法分支验证，不能证明真实点击、审批、请求上下文采集或网络发包成功。结构化输入、输出和方法摘要见证据（原始材料仅本地保留）。

## 服务端恢复

```text
Plan 轮次与已有历史
  → ExecutePlanAction：批准正文 + 文件 URI + 模式 + 当前规则
  → compile/run.rs：追加批准上下文，切换本轮执行模式
  → Provider 请求 → Write → 合成客户端成功结果 → SQLite / checkpoint
  → 关闭该测试 TransportRegistry，重新打开同一临时 SQLite
  → 新 Run Resume（有 / 无客户端 checkpoint）
  → 原批准内容与规则保留，继续源码 Write
```

新增 `approved_plan_content_and_execution_mode_survive_database_reopen` 覆盖 Agent / Multitask × 有 / 无客户端检查点，共四种组合。断言批准计划、YAML todo、URI 和规则只出现一次；批准时已有历史不被重写，恢复后的角色与完整消息内容保持前缀，恢复后的下一次模型请求还检查完整结构前缀。批准及恢复的 Write 均不带 Plan 限制，持久化模式与选择一致。

`plan_editing` 的往返夹具现在在每次结束后显式关闭自己的 TransportRegistry，避免重开数据库测试继续依赖旧的运行时。测试使用 FakeProvider 和合成客户端读写，不证明真实模型会自主沿用计划，也没有修改实际源码文件。

## 验证与剩余边界

服务端 lib 535、checkpoint_recovery 4、compaction 51、plan_editing 12、prefix_stability 13，共 **615 通过、0 失败、51 既有忽略**。随后补充批准正文整体匹配断言并单独复跑新增用例；最终定向用例通过（含四种组合），服务端 lib 与 plan_editing 的 Clippy `-D warnings`、格式、差异、JSON 和文档链接检查通过。没有重跑全工作区，不将这些 615 项表述为全量验收。技能中的旧 `runtime_modes` 集成目标在当前仓库不存在；模式相关单测由服务端 lib、Plan 和前缀套件覆盖，不报告未执行的目标为通过。

未覆盖真实 Build/ExecutePlan 点击、文件审批、云端/远程执行和语音字段；本轮没有改变这些边界。仅新增测试与证据，不修改生产实现，不推送、触发 Actions 或发布。主表仍为 13 已完成、49 部分完成、38 未完成，另有 6 项补充。
