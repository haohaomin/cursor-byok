# #478：官方与自定义子代理模型共同进入服务端上下文

2026-12-12，基线 `b9ebc765`。上游 Issue 仍 OPEN、无评论。原帖仅两张截图，没有模型 ID、客户端请求、错误响应或 Review 执行日志；无法确认截图对应当前协议拒绝、模型实际不可用还是客户端选择行为。

## 本地回归

扩展 `server/tests/subagent_model_context.rs` 的既有真实 Transport/FakeProvider 用例，使 Cursor 输入名单同时包含官方模型 `composer-2.5-fast` 和自定义模型 `my-custom-model`。第二项用例把自定义模型替换成服务端本地哈希，并仅保留官方模型的客户端显示详情，让服务端通过本地配置解析自定义名称。

- `client_subagent_models_reach_provider_context`：通过；Provider 可见上下文同时包含官方 ID/名称与自定义 ID/名称。
- `hash_only_client_models_get_local_names_without_exposing_other_config`：通过；本地哈希仅解析选中的配置，官方 ID/名称仍保留。
- 两个用例均断言未选模型、供应商 URL、API Key、私有 tooltip 和本地 slug 不泄漏，动态模型名单不写入稳定 Task 工具定义。
- `cargo test --locked -p cursor-server --test subagent_model_context`：**2 项通过、0 失败**；定向 Clippy、格式和差异检查通过。

这证明当前服务端在主动提供混合模型名单时，会把两种 ID/名称投影到模型上下文；不证明真实 Cursor Multi Model Review 界面接受该组合、客户端一定发送完整名单、模型会正确选择，或官方/BYOK 子代理执行成功。未运行 Cursor UI、未调用官方或付费模型，也没有生产代码改动。#478 保持部分完成；真实 Review/Task 路由仍待验。

## 2026-12-14 客户端筛选和服务端 Task 派发

[隔离选择探针](reproductions/issue478_model_selection.mjs)校验 Cursor 3.34.8 Glass 文件哈希，再运行客户端组装 selectedSubagentModels 的函数。输入模拟一条以 claude- 开头的官方候选、一条本地模型哈希、一个模型组和一个插件。四项均支持 Agent 且默认启用。消息构造器和参数解析结果使用桩，未注入管理策略或真实凭据。

| 单独改变的条件 | 进入名单的结果 |
| --- | --- |
| 无额外选项 | 四项都保留 |
| 本地模型被标记为用户手动添加，或被显式关闭 | 仅移除该模型 |
| 本地模型默认关闭但被用户明确打开 | 四项都保留 |
| 启用 Cursor 自带 OpenAI Key | 只剩以 claude- 开头的官方候选 |
| 启用 Cursor 自带 Claude Key | 仅移除该官方候选 |
| 启用 Cursor 自带 Google Key | 本例没有 gemini- 候选，四项都保留 |
| 父模型携带 API Key，或存储标记为 Azure、Bedrock | 无显式候选列表 |

十组通过。是否被归类到某个 Key 取决于候选名称和设置。BYOK 在本地目录条目中没有设置 is_user_added，不能把 Cursor 手动添加的同名项直接当作该条目。未传显式候选列表也不能推断所有子任务被禁用。

[服务端派发测试](../../../server/src/cursor/compile/channel_tests.rs)在同一个父请求中指定官方模型与本地模型哈希，给两者设置不同的 Fast 值，额外提供第三个角色默认模型。两次明确指定 Task 模型均按选中的 ID 和各自参数生成 SubagentArgs，回归通过。真实 Review 界面、实际父请求、模型选择和官方执行仍待验收。

排查时先看同一窗口是否启用了 Cursor 自带密钥、目标模型是否被关闭，以及父请求的 selectedSubagentModels 中有没有目标 ID。再对照 Task.model 与子任务的模型 ID。只需记录开关状态和脱敏标识，勿提供密钥值。
