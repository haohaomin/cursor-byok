# PR378 剩余输出预算检查（只读，未改代码）

当前 ordinary-run input_budget 仅返回 context_window - context_window/10，没有减去 ModelSpec.max_output_tokens；validate_compacted 也使用同一 input_budget。自动摘要 batch 则已经减去 output_tokens。configured model 的 max_output_tokens 在 Cursor compile/run.rs 中已 configure 进 ModelSpec，provider 最终作为 max_completion_tokens/max_output_tokens/max_tokens 发送。

候选最小回归：100k window，60k configured output，约45k input；当前90k input阈值会放行，输入+允许输出超过总窗口。需要独立决定总预算是否取 context_budget(window)-output，或max(proportional reserve, output+fixed safety)并覆盖零/溢出/未知上限。不要无依据继承上游固定10k。

官方资料：
- https://developers.openai.com/api/docs/guides/conversation-state?api-mode=responses — 上下文包括输入、输出、reasoning。
- https://platform.claude.com/docs/en/build-with-claude/context-windows — 现代Claude有些型号接受 input+max_tokens 超窗并限制实际输出，不能一概声称会400；历史型号行为不同。

下一步：独立分支先写失败行为测试；核对 max_output_tokens 的 extra_params override 与插件路由默认，避免引擎预算和实际发送参数不一致；不改PR72的请求用量修复范围。


2026-11-29 已在复用的 windows-ca-user-store 工作树建立 codex/compaction-output-budget，基于 origin/main 41a9518（v1.2.19），新增一个失败单测；未改生产代码。日志 /tmp/compaction-output-budget-baseline.log：input_budget 得到90k，预期30k，失败。当前只有 server/src/run/compaction.rs 未提交。

后续必须解决的实际cap来源：
- ProviderRouter 内置分支 configure 后才用 model.extra_params() 做模板render并覆写请求，PreparedRun 的 extra_params 仍为空。
- Anthropic Provider 在 max_output_tokens 全无时默认65_000（anthropic.rs:21,66-67），引擎当前不知道这个default。
- PluginRouter 在 plan_model 后 get_or_insert(plan.model.max_output_tokens)，当前compile准备阶段不知道plugin caps。
- OpenAI/Anthropic所有provider先apply_model后merge_extra_params，因此JSON可覆写max_tokens/max_output_tokens/max_completion_tokens；不能只看typed field。
- ModelConfig hash包含URL/modelID/APIkey/displayName/endpoint，不包含extra params；#72校验的是当前PreparedRun模型/提示词/历史。配置额外参数在路由后变化是另外的有效请求解析边界，后续改造不要宣称#72已覆盖它。

下一步应梳理统一effective ModelSpec的解析层（所有provider与auxiliary summary都适用），在预算计算前提供实际cap，保留已有override优先级，避免在compile、engine、router复制三套判断。没有开始实现。

已在保留单测补丁后集成 main `7290180`，随后恢复同一个失败单测。当前工作树另有发布和合并状态文档更新；生产实现仍未修改。30k 是保留既有10%估算余量再扣除60k输出的候选要求，不是所有供应商统一强制的API阈值。
