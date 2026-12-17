# Issue #192：模型绕行补丁脚本的证据复核

日期：2026-12-04。源码 `1854100a2c8df948d56a3b7888367a06ec2fffb7`，对应已合入 main 的 `4900a768829dcd409c7091505176f3556a03911b`。

**原始材料未包含模型、渠道、工具目录或失败调用，不能确认是工具协议故障还是模型选择了补丁脚本。本轮没有修改生产代码，也未将现有编辑工具存在当作原环境验收。**

[#192](https://github.com/leookun/cursor-byok/issues/192) 仍为 OPEN。作者要求修改 Vue 表格，反馈模型生成补丁文件再通过命令覆盖，耗时很长。截图显示 `patch.mjs +30` 文件卡片，其内容使用 Node.js 的 `readFileSync`、`writeFileSync` 和字符串替换。图中没有编辑工具错误、原始工具名或参数、终端执行结果与耗时。唯一评论询问渠道及模型，未获得补充；顶部显示的 Codex 标签不足以确定实际 provider/model ID 或服务版本。

## 当前路径与已有验证

```text
server/prompt/cursor/
├── modes/agent.json                    # Agent 工具目录包含 Write、StrReplace、Shell
└── tools.json                          # 编辑工具参数及使用说明
server/src/cursor/tools/
├── tool_call_dispatch/edit.rs          # 编辑前校验并发出原生 Read
└── edit.rs                             # 从读回内容生成写入结果；拒绝截断、二进制和不唯一替换
```

```text
模型自行选择 Write / StrReplace
  → BYOK 编辑分发 → Cursor Read 返回文件
  → BYOK 生成新内容 → 原生写入与结果
模型自行选择创建 patch.mjs + Shell
  → 依各工具执行；不能仅凭脚本卡片倒推出原生编辑工具不可用
```

复用同一生产源码最终工作区日志中已通过的 `agent_mode_still_edits_source_without_plan_mode` 和 `edit_read_context_survives_write_and_read_failure`。它们覆盖合成客户端的编辑及结果路径，不测试真实模型是否愿意选择这些工具。本轮未重复执行全套回归，未添加脚本重写或强制工具替换，也未调用付费供应商。

复现仍需：Cursor/BYOK 版本、供应商与实际模型 ID、当前模式及自定义提示、传给模型的 tools 名单、首次编辑工具调用/错误、后续脚本与 Shell 调用顺序和分段耗时。只有确定模型没有收到工具、工具执行失败，或收到工具仍主动绕行，才能分别处理目录编译、执行协议或模型行为。状态保持待复现，不标为已修复。

[结构化证据](2026-12-04-issue192-tool-choice-evidence.json)。

## 2026-12-14 编辑前的局部读取

受控测试让 StrReplace 的隐藏读取只返回目标所在一行，客户端标记 range_applied=true、truncated=false。旧逻辑把这一行当作文件全文并发出整文件写请求，存在删除其他行的风险。合成测试拦截了请求，未落盘。现对部分内容直接返回编辑错误，不派发写入。正常全文件编辑的原生并发保护继续通过。[回归](../../../server/tests/write_guard.rs)及[读取范围验证](2026-12-04-issue473-read-check.md)均在隔离环境运行。原报告中模型选择补丁脚本的原因仍未确认。
