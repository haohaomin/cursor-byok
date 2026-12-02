# PR #466：Google 5 小时与每周额度

日期：2026-12-02。来源 [上游 PR #466](https://github.com/leookun/cursor-byok/pull/466)，head `1cfcf4a994f357f27426387344efc0c795dcc6dd`；核对时 OPEN，无 reviews、评论或 CI。基线 `f7c075b1b8695de255535506248c0cc74996e8ae`，当前 API 2 独立实现，不整体导入 API 1 补丁。

## 实际问题与复现

账号额度原先从 `fetchAvailableModels` 的模型级数据推算，只显示 Claude/Gemini 两个合计百分比，不能表达 5 小时和每周两个窗口。手动额度刷新成功、访问令牌轮换成功还会把仍处于推理冷却的账号改为 Ready。

先恢复生产基线后执行七项新回归，结果 0 passed / 7 failed。它们证明旧实现没有新接口、窗口投影、窗口数据保留和刷新冷却保护；其中接口错误相关失败不代表旧实现曾调用新接口，而是新行为尚不存在。复查令牌轮换时新增独立用例，在修改 credentials.ts 前为 0 passed / 1 failed。

测试响应形状取自固定来源 SHA，网络与账号均为合成数据。上游作者声称做过真实桌面验证，本 fork 没有复用该声明作为验收证据。

## 当前实现

```text
server/plugins/build-in/antigravity-auth/
├── resources.ts         # 查询项目与额度摘要，生成账号刷新补丁和展示数据
├── quota.ts             # 校验与合并窗口、保留禁用属性、生成中英文指标
├── credentials.ts       # 令牌轮换保留尚未到期的推理冷却
├── oauth.ts             # 登录后的元数据查询传递取消信号
├── quota_test.ts        # 窗口、错误、取消、空结果和冷却回归
└── plugin.json          # 内置插件 0.1.13，触发安装目录升级
server/src/plugin/
├── builtin.rs           # 把新模块打包，验证新装和升级后的模块加载
├── worker/network_tests.rs # 真实本地挂起连接的取消和关闭
└── registry/
    ├── refresh_fixture.ts       # 合成 Google 响应，执行真实插件函数
    └── manual_refresh_tests.rs  # 轮换凭据、额度持久化和桌面数据投影
```

```text
手动刷新 / 登录 / 导入
  → loadCodeAssist 返回真实项目 ID
  → retrieveUserQuotaSummary({project})
  → 校验 groups/buckets → 生成 ResourcePatch
  → 宿主保存 privateData → resource.present → 桌面通用指标列表
401 → 宿主先保存轮换凭据 → 最多再查询一次
取消 / 无效响应 / 终止性 HTTP 错误 → 报错，保留原额度
```

- 显示 Gemini 5h/weekly、Claude 5h/weekly；0% 保留，未知桶保留名称和 ID，顺序稳定，保存重置时间。disabled 窗口保留原比例与禁用标记，展示为 0% 可用并标明“不可用”，不会把全部模型禁用。
- 部分或空窗口会继续查询其他已配置端点；按 ID 合并，重复窗口保留更低可用比例（禁用优先）及其对应重置时间，取得四个已知窗口后停止。全部有效摘要为空时不虚构窗口；缺失 groups、非法比例或重复 ID 报错。缺少项目 ID 时停止查询，不在此路径猜测项目。
- 登录与导入遇到取消时停止生成草稿；普通初始额度失败保留有效凭据，并显示“额度暂不可用，请刷新重试”。手动刷新失败保留原额度。
- 摘要接口为额度来源，删除模型级推算及静默 fallback。400/403/429 立即报错；401 交还现有 API 2 认证恢复。仅网络故障与 404/408/500/502/503/504 可尝试下一已配置端点。
- 手动刷新保留未到期的推理冷却；令牌轮换也保留冷却，宿主先保存新凭据，再按现有可用性检查停止后续调用。自然到期后仍恢复可用。
- 不改 SQLite schema 或桌面指标协议。旧模型合计额度不会伪装成时间窗口，升级后成功刷新才显示窗口。

## 验证

- Google Deno：53 passed / 0 failed；main.ts 类型检查通过。
- 宿主插件（含 Deno Worker）：75 passed / 0 failed / 0 ignored。涵盖三种认证恢复、失败保留全部旧额度、轮换凭据保存、重新打开存储、四个指标及零值/重置时间/中文标签、内置新装与升级加载。
- 工作区 all-targets Clippy、cargo fmt 与 diff 检查通过。
- 本地未重复全工作区测试；提交后的完整跨平台 CI 单独记录，不沿用上一任务计数。

[本 fork PR #89](https://github.com/haohaomin/cursor-byok/pull/89) 最终 head `f6e9374eaba84c825ccdb63bd71be2848c9d455a` 的分支/PR 跨平台 CI 全部通过，审查意见逐项补修或提供反证后解决。已合入 main（`c8891e07a428911d6c3f2648fb881f535efd2d82`）；主线 CI 通过并自动发布 v1.2.35（`d35028bdf6e6f0276c2b7ec2de4d48f8e56f90c3`）。

## PR #89 审查补修

审查后新增五项回归，在首版实现上为 11 passed / 5 failed；已补齐部分窗口、disabled、OAuth/导入取消和初始额度提示。限流保留测试改为比较完整桶映射。

[TokenTracker #1210](https://github.com/xiufengsun/TokenTracker/issues/1210) 的第一手响应对照报告 daily 端点缺少 Gemini 窗口，production 返回更多窗口，但也可能给出不准确的 100%。据此添加部分摘要查询与保守合并，不从模型额度猜测 5 小时/每周值，仍不承诺实时数值与官方 IDE 一致。[agy-powerline 的配置说明](https://agy-powerline.com/docs/configuration/) 记录了 disabled 窗口的展示处理，据此加入明确不可用状态。两者都是第三方实现/报告，不能代替 Google 官方协议或本 fork 真实账号验收。

“取消后网络仍挂起”的审查意见经代码与测试复核：SDK 使用 invocation ID，宿主 `worker.rs` 为 HTTP 发送和响应体读取绑定 CancellationToken；无需向不支持 signal 字段的 SDK 请求体添加参数。新增本地 TCP 服务故意不完成 TLS，取消后真实 HostContext.fetch 返回 Cancelled 且对端连接关闭；没有修改生产信任策略或访问外网。另行修复了插件登录/导入捕获取消后仍返回草稿的逻辑。

## 交付与发布核验

- 最终 PR CI 和主线 Linux 工作区各为 49 个 suite、805 passed / 0 failed / 33 ignored；宿主插件测试在 Linux/macOS/Windows 各 75 项通过，独立组不与工作区重复累计。
- Codex 首版两条发现经回归补修并标记解决；Sourcery 四条意见复查均标记解决。未发送公开评论或触发评论，不把首版审查冒充最终 head 的新 Codex 审查。
- [主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46815409277) 与 [发布运行](https://github.com/haohaomin/cursor-byok/actions/runs/46816800060) 均成功。
- [v1.2.35](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.35) 为普通公开 Latest，中文修复说明已更新。20 个资产实际下载并核对大小/SHA-256，7 份 Minisign 签名、三个更新清单的版本/平台/URL/签名与校验和均通过；公钥未改变。
- [结构化发布证据](../releases/2026-12-02-v1.2.35-evidence.json)。本轮未安装到正式 Cursor/BYOK 环境。

## 未验收边界

没有真实 Google OAuth 账号；未验证实时额度与官方 IDE 一致、真实限流恢复或桌面 UI 布局。上游 #466 的账号启停、推理重试和本次额度窗口已分别实现，但完整真实账号验收仍未完成。#155 的 20 分钟测试不在范围内。

[结构化证据](2026-12-02-pr466-quota-buckets-evidence.json)。
