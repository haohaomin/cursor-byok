# PR #497 续修：插件快照返回顺序

日期：2026-12-02。关联上游 [PR #497](https://github.com/leookun/cursor-byok/pull/497)，来源固定 head `a4199525ab82802d4ed2ac47c2e655bfed04b765`；本次独立复现基线为本 fork `16e6ada5d773237c04fa8730d2a6312b19f21074`。

## 问题与修复

两个插件刷新请求先后发出、倒序返回时，旧请求会覆盖已经显示的新数据。原有 `pluginRevision` 只隔离重置生命周期，不能区分同一生命周期内的刷新顺序。全局刷新、运行时就绪和删除配置也能直接写入插件列表，必须使用相同的顺序规则。

新增独立的快照请求序号，只允许最近发出的请求更新插件列表或报告插件读取错误。全局刷新也调用同一个插件读取方法，插件列表独立发布，不受模型列表等其他 API 成败影响；过时插件失败只在读取方法内检查并丢弃，不再经过全局错误回传的第二个异步阶段。模型列表等无关错误仍正常报告。运行时就绪和删除配置统一调用现有 `refreshPlugins`，保留重置生命周期的保护。

```text
apps/desktop/
├── src/shared/store/appStore.ts    # 插件快照的请求顺序与重置生命周期
├── tests/plugin-snapshots.test.mjs # 加载真实状态模块，控制合成响应的返回顺序
└── package.json                   # 将状态回归纳入 npm run check / CI

发出旧读取 → 发出新读取 → 新数据返回 / 显示 → 旧数据或旧错误返回 / 忽略
重置开始 → 旧生命周期失效 → 重置完成 → 新读取仍可正常更新
```

## 验证

- Chromium 加载真实前端状态模块，使用合成 API：修复前新值 `fresh-snapshot` 被 `stale-snapshot` 覆盖；修复后保持新值。
- 首批七项回归在基线全部失败，均为旧快照或旧错误覆盖断言。新增全局其他请求较慢、插件旧失败与无关模型错误的边界后，初版九项通过，审查补充下述边界后最终十三项通过。
- 测试由现有 Vite 加载真实 `appStore.ts` 和 `api.ts`，只替换 API 返回值；使用 Node 内置测试运行器，无新增依赖。
- `npm run check`（状态回归、两组类型检查和生产构建）通过；同步已合入 PR #91/#92 的主线 `2bb2aed` 后复测仍通过。
- macOS debug/no-bundle 构建通过，使用既有 SQLx 宏配置 `profile.dev.package.sqlx-macros.strip="none"`。
- 首次修复后浏览器探针在 fixture 加载完成前运行，未取得账号列表；增加 fixture 就绪前提后复测通过。没有把该测试准备错误作为产品回归结论。
- [结构化证据](2026-12-02-pr497-snapshot-ordering-evidence.json)。

## 范围

本轮只修复快照返回顺序，不代表已实现账号偏好、自动切换、打开管理页刷新或最近重置卡到期时间。没有接入真实 OAuth 账号，也没有修改正式 Cursor 或插件数据。请求序号保护当前页面会话，不能代替未来账号选择接口的服务端并发校验。

[PR #93](https://github.com/haohaomin/cursor-byok/pull/93) 已提交推送，最终 CI、合并和发布状态待完成后补齐。

## 审查补修

审查指出全局异常回传的微任务间隙仍可能发布过时插件错误、其他 API 失败时丢弃成功插件读取，以及重置后返回旧的运行时就绪状态。独立新增四项回归（含初始化同类边界）在首版上为 9 passed / 4 failed；修复后 13 passed / 0 failed。全局刷新将插件读取交给既有统一入口独立发布，运行时刷新与初始化在插件读取完成后再检查生命周期。

最终前端检查、macOS debug/no-bundle 构建通过。Chromium 合成接口复测同时制造倒序插件响应和模型接口失败，确认仍显示新插件数据，并正常保留无关模型错误。没有接入真实服务。

## 合并与发布进度

[PR #93](https://github.com/haohaomin/cursor-byok/pull/93) 已合入 main，最终 head `ab573d076ae94b58ebdcca89999142571406d0fa`，合并提交 `e65feb733919ba7988804439c9fa71fd9efa586c`。最终分支 CI `46847703195` 与 PR CI `46847711595` 均通过。早期主线 `46849978437` 两次未获得 macOS 运行器，后被新主线取代。最终主线 `0cf2c392` 的 CI `46891858523` 跨平台全部通过，v1.2.37 已发布，20 项资产、7 份签名和 3 个更新清单核验通过。

合并后统一主线 Linux 日志：49 个工作区 suite，812 passed / 0 failed / 33 ignored；随后启用 Deno 的插件组为 82 passed / 0 failed / 0 ignored，属于重复覆盖，不与工作区计数相加。

最终统一主线 CI 为 815 passed / 0 failed / 33 ignored，另启用 Deno 的插件组 85 passed / 0 failed / 0 ignored；两组有重叠，不相加。
