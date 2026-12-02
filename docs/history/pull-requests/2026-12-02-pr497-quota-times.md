# PR #497 续修：额度重置和冷却时间

日期：2026-12-02。上游固定 head `a4199525ab82802d4ed2ac47c2e655bfed04b765`，复核仍 OPEN、无评论或 CI；来源 [PR #497](https://github.com/leookun/cursor-byok/pull/497)。本 fork 基线 `a8c65407c5cbd591cd31638d1a3c352b4b39fa6f`。

## 本轮结果

冷却状态公开 JSON 原先输出 `retry_at_ms`，桌面类型约定为 `retryAtMs`；新增真实 `PluginResourceView` 序列化回归在基线失败。修复仅在公开资源视图复用既有 camelCase 状态投影，保留磁盘序列化格式，并验证凭据不会进入视图。

桌面账号行现在显示已有额度指标的重置时间、冷却截止时间；未知或超出 JavaScript 日期范围的值显示“未知”。时间使用当前界面语言及用户本地时区；零额度和时间戳零都保留。到达截止时间不会凭空补满额度或改健康状态，数据仍由插件刷新和宿主决定。

```text
server/src/plugin/
├── state.rs           # 磁盘状态与插件状态投影
└── descriptor.rs      # 桌面公开状态序列化及边界回归
apps/desktop/src/features/plugins/
├── ResourceTime.tsx             # 有效日期、本地化及未知时间展示
└── PluginResourcePanels.tsx     # 将指标与冷却状态接入账号行
```

```text
插件额度 / 宿主冷却状态 → 公开资源描述 → HTTP 管理快照 → 账号管理行
                          retryAtMs       resetAtMs       本地化日期
```

## 验证

- 基线字段契约回归：0 passed / 1 failed，期望 `state.retryAtMs`，实际为 null。
- 修复后宿主插件组（含真实 Deno Worker 与临时数据目录）：78 passed / 0 failed / 0 ignored。
- 工作区 all-targets Clippy、格式、前端类型及生产构建通过。
- macOS debug/no-bundle 桌面构建通过；初次默认命令遇到本机既有 SQLx 宏 strip 问题，使用 `--config 'profile.dev.package.sqlx-macros.strip="none"'` 后通过。
- Playwright 浏览器在 900×700 中文、900×700/800×600 英文下检查真实管理组件：零值、已知/未知/越界时间、停用账号、数值保留、弹窗无横向溢出及页脚可见；最终页面控制台 0 errors。使用隔离合成账号快照，没有接入真实服务或消费重置卡。
- [结构化验证证据](2026-12-02-pr497-quota-times-evidence.json)。

## 保留范围

这不是整个 #497 完成：持久化当前账号、自动切换与首内容后的重试限制、打开页面刷新、重置卡最近到期时间仍待处理。没有真实账号或原生桌面 UI 验收；浏览器合成快照不替代这些场景。

## 合并与发布进度

[PR #91](https://github.com/haohaomin/cursor-byok/pull/91) 已合入 main，最终 head `fd4e1e6039e2a782c50a2310db418c1aeade3376`，合并提交 `daa5edf71ce09178eb9178b95d2ffcc6849ec0b7`。最终分支 CI `46838914050` 与 PR CI `46838988142` 均通过。早期主线 `46849978437` 两次未获得 macOS 运行器，后被新主线取代。最终主线 `0cf2c392` 的 CI `46891858523` 跨平台全部通过，v1.2.37 已发布，20 项资产、7 份签名和 3 个更新清单核验通过。

合并后统一主线 Linux 日志：49 个工作区 suite，812 passed / 0 failed / 33 ignored；随后启用 Deno 的插件组为 82 passed / 0 failed / 0 ignored，属于重复覆盖，不与工作区计数相加。

最终统一主线 CI 为 815 passed / 0 failed / 33 ignored，另启用 Deno 的插件组 85 passed / 0 failed / 0 ignored；两组有重叠，不相加。
