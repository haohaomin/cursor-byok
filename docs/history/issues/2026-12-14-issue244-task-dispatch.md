# #244、#477 和 #36 的 Task 占位卡片与本轮选区

2026-12-14，开发分支 `codex/issue318-status`，基线 `111231ca`。三条服务端回归均先失败，修改后通过。#244、#477 保持部分完成，#36 保持未完成。

```text
protocols/cursor/agent_v1.proto              # 声明 Turn 的子代理步骤索引
server/src/cursor/
├── compile/context.rs                      # 把本轮选区和所选子代理放入用户消息
└── checkpoint/
    ├── builder.rs                          # 已有逻辑，按父调用 ID 保存后台运行状态
    └── turns.rs                            # 每次追加 Task 时记录在整个 Turn 中的位置
server/tests/
├── interrupt/task_dispatch.rs              # 独立解码重开 SQLite 后的原始 Turn
└── user_hook_context/selections.rs         # 用两轮请求检查附件范围和历史前缀
```

## Task 占位卡片

Cursor 3.34.8 Glass 在步骤内容加载前，按 Turn 第 8 号字段关联步骤与后台状态。只在占位阶段使用该路径。原实现保存了后台状态和步骤内容，缺少用于关联的索引。

```text
模型连续发出 3 次 Task，每次之前有文字，结束后再输出一段文字
  → 本地模拟执行依次返回前台成功、后台成功、后台启动失败
  → 服务端发送检查点，关闭并重开 SQLite
  → 从 Turn 原始字节独立解码 7 个步骤
      修复前   0 个索引，1 条后台状态
      修复后   3 个索引，位置 1、3、5，后台标志依次为 false、true、false
  → 对照每个步骤的真实工具调用 ID，只有第 3 号步骤关联后台运行状态
```

索引以整轮已有的步骤数为基准。每次只记录本次新增的、有调用 ID 的 Task。后台标志来自成功结果。没有改动 SendMessage 记录、后台通知或工具执行逻辑，也没有给过去缺少该字段的历史步骤补写索引。协议枚举保留原生取值，当前只生成 Task 条目。[SendToAgent 的实际投递](2026-12-11-issue244-send-to-agent.md)仍待确认。

[本机只读脚本](reproductions/issue244_dispatch_steps.mjs)固定 Glass 文件哈希，执行原生索引映射和卡片状态函数。无索引时无法从占位条目找到调用，越界条目被忽略，前台条目只补充显示和调用信息。后台无状态、运行中和已转后台显示运行中，成功、错误和中止分别映射到成功、错误和取消。未打开 Cursor，不推断 #477 报告的 Planning next moves 卡住由此引起。

## 本轮附件

本机 Glass 的 SelectedCodeSelection 和 SelectedTerminalSelection 均有第 4 号 range 字段。终端选区构造器还提供可选路径。SelectedSubagent 在第 1 号字段携带名称。修复前模型只看到了代码路径、终端标题与两份相同正文，所选子代理没有进入本轮消息。

现在按客户端给出的起止行列输出范围，不推算偏移。代码保留相对路径，终端选区保留可选路径，缺省时不填充。仅非空子代理名称进入本轮附件，名称与路径转义后写入属性。选择本身不会启动子代理或赋予工具权限。

两轮模拟模型请求验证代码位置从第 12 行改到第 39 行、终端位置从第 27 行变为省略，覆盖 SQLite 重开、特殊字符与缺省值。子代理名称只出现于第一次选择的用户消息。两组测试均断言系统提示相同，前一轮完整历史仍是下一轮的精确前缀。[#36 的独立行内编辑与终端生成](../pull-requests/2026-12-04-pr196-current-cmdk.md)仍未实现。

## 复跑

```sh
cargo test --offline --locked -p cursor-server --test interrupt task_placeholders
cargo test --offline --locked -p cursor-server --test user_hook_context selections::
node docs/history/issues/reproductions/issue244_dispatch_steps.mjs
```
