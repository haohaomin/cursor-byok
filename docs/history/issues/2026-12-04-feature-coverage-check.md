# Issue #311 / #191：已有功能与未覆盖需求

日期：2026-12-04。源码 `020e32351899d5c2b78f8e2b9d7dbc5a8599f067`，即 v1.2.54 标签提交；本报告只核对功能范围，安装包发布证据见发布记录。两条上游 Issue 仍为 OPEN，均无评论。本轮未修改生产代码、未新增或重跑测试、未调用真实账号。

| 原始需求 | 已有功能 | 未覆盖或待确认 |
| --- | --- | --- |
| [#311](https://github.com/leookun/cursor-byok/issues/311)：搜索文件时自动切换便宜模型 | Task 支持显式模型；未指定时采用 Cursor 子代理设置，再继承父模型。禁用设置仍优先阻止启动 | 不按价格自动排序或替换模型，也不保证模型会把每次搜索委托给子代理。原帖未定义价格来源、候选模型和质量要求 |
| [#191](https://github.com/leookun/cursor-byok/issues/191)：类似 CC Switch 的额度显示 | 插件账号列表渲染插件提供的额度指标、重置时间与冷却时间；已有 Google 5 小时/每周窗口和 Codex 账号额度相关交付 | 原帖未说明供应商/账号类型。并非每个 API Key 都有可查询余额接口，也未验证真实账号额度与官方客户端一致 |

#311 的现有规则由 `server/src/cursor/compile/model.rs` 向父模型说明，`server/src/cursor/tools/runtime.rs` 在 Task 执行前应用。普通 Grep/Read 不会因此创建新模型调用；需模型选择委托 Task，且使用客户端本次提供的真实模型 ID。此处的“较便宜”应由用户根据自己的供应商与计费判断，代码不把 `fast` 名称等同于低价。优先级修复及原用户验收范围见 [#449 历史记录](2026-10-08-issue449-fix.md)，混合名单限制见 [#478/#121 复核](2026-12-04-issue478-model-review-check.md)。自动价格策略仍未实现，不将配置选择能力算成整个需求完成。

#191 的 `apps/desktop/src/features/plugins/PluginResourcePanels.tsx` 直接展示公开资源视图中的 metrics，`ResourceTime.tsx` 展示时间；数值来自插件刷新，而非根据时钟自动恢复额度。已有交付包括 [Google 额度窗口](../pull-requests/2026-12-02-pr466-quota-buckets.md)、[额度重置与冷却时间](../pull-requests/2026-12-02-pr497-quota-times.md)、[账号选择与刷新边界](../pull-requests/2026-12-03-pr497-account-choice.md)。这些历史记录包含各自自动化、合成浏览器和发布证据，测试日期与数量不作为今天重新验收的结果。真实账号及原作者想替代 CC Switch 的具体范围仍待确认。

[结构化证据](2026-12-04-feature-coverage-evidence.json)。
