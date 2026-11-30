# PR #437：模型目录与额度管理的账号边界审查

2026-11-30。来源：[上游 PR #437](https://github.com/leookun/cursor-byok/pull/437)，固定 head `c5d5de08ff922977ecf023d81ee3534d1454157b`。60 文件、+2847/-1037；OPEN、非 draft、无 CI/review，已读取正文、完整 diff、一条图片评论及空行内评论列表。fork 对照提交为 `7053fbc519e76e4673c76d0479b1dbd8ea54bee5`。

## 结论

**不原样采用。** 原插件 22 项测试和入口类型检查通过，但两项新增契约用例均失败；同一测试文件在当前 fork 中通过，连同原有 26 项插件回归共 28 项通过。另行补充的当前模型目录测试有三项失败，随后在独立分支按当前 API 2 修复，见下文。原 PR 的思考档位路由和额度桶未采用；未访问真实账号或运行真实模型调用。

| 用例 | 原 PR 固定 head | 当前 fork |
| --- | --- | --- |
| 账号额度耗尽：HTTP 429、`QUOTA_EXHAUSTED`、`RetryInfo: 7200s` | 立即请求三个端点，返回 `request-error`，没有冷却状态 | 只请求一次，返回 `resource-error`，保留两小时重试时间 |
| 项目及额度查询均返回 HTTP 401 | 两次请求后返回成功对象，项目为空、额度标为 stale | 拒绝查询，将鉴权失败交给宿主处理 |

第一项使用明确的账号额度错误，不把所有模型容量不足都当作账号额度耗尽。原 PR 自带“容量 429 尝试三个端点”的测试仍通过；新增用例说明它没有保留当前 fork 对明确额度限制的处理。第二项证明查询层吞掉鉴权失败，没有据此声称真实账号被登出。

## 发生位置

```text
server/plugins/build-in/antigravity-auth/
├── provider.ts   # 原补丁切换端点重试，最终只返回 request-error
├── resources.ts  # 原补丁将查询失败转为 null，再合成 stale 额度结果
├── models.ts     # 真实目录发现与公开模型文档的交集
└── model_routes.ts # 原补丁新增：合并模型变体并按思考档位路由

账号额度 429 + RetryInfo
  → provider 尝试三个端点
  → request-error，无账号状态更新

loadCodeAssist 401
  → 项目/套餐为 null
  → retrieveUserQuotaSummary 401
  → 合成成功返回：pools=[]、stale=true
```

原 provider 的错误处理见 [provider.ts](https://github.com/leookun/cursor-byok/blob/c5d5de08ff922977ecf023d81ee3534d1454157b/server/plugins/build-in/antigravity-auth/provider.ts)，额度查询见 [resources.ts](https://github.com/leookun/cursor-byok/blob/c5d5de08ff922977ecf023d81ee3534d1454157b/server/plugins/build-in/antigravity-auth/resources.ts)。当前 fork 已有 API 2 的宿主凭据准备和持久化流程，不能重新引入旧插件内部刷新路径。

## 当前 fork 的目录缺口

另外对当前 `models.ts` 运行三项新用例，**0 passed / 3 failed**：

- `{ models: {} }` 被补成 33 个静态模型。
- 只返回一个合成模型的账号目录被扩成 34 个模型。
- 全部模型发现请求返回 503，六次请求后仍返回 33 个静态模型，未报错。

这证明当前目录包含接口没有报告的条目，或把失败请求当成成功。它不证明每个静态模型都实际不可调用。宿主会用成功返回值替换该 provider 的目录；失败基线运行的是插件模块；后续修复增加宿主持久化回归。这部分独立重实现，不因原补丁不采用而跳过。[目录基线测试](2026-11-30-pr437-catalog-baseline-test.ts)可在 fork 对照提交中复制为 `catalog_boundary_test.ts`，执行 `deno test --no-check catalog_boundary_test.ts` 复现。

## 当前 API 2 的目录修复

分支 `codex/google-model-catalog`，基于 main `a8138ddb178e2314b611f2924095dc1c08afa3d8`。修复只采用“目录应来自当前账号响应”的目标，不移植原补丁的旧凭据生命周期、数据库迁移或发布流程。

```text
server/plugins/build-in/antigravity-auth/
├── models.ts       # 解析账号实际返回的目录，限制失败重试并传播取消
├── models_test.ts  # 目录、HTTP 错误、取消及账号隔离回归
└── plugin.json     # 插件升至 0.1.12，使安装目录更新嵌入源码
server/src/plugin/registry/
└── model_catalog_tests.rs # 真实插件模块经 Worker 到宿主持久化的隔离回归

同步模型 → 宿主选择可用账号并准备凭据 → models.list
  → HTTP 成功且目录非空 → 替换 provider 目录，保留相同 ID 的启停设置
  → HTTP/网络/格式失败或空目录 → 报告失败，保留旧目录及启停设置
  → 取消 → 终止本次调用，不开始下一端点请求
```

- 删除 33 个静态模型及所有静态成功兜底；无账号或缺少 token 时明确失败。
- 有效空目录保持为空；现有宿主将空列表视为同步失败，不删除已有目录。成功同步后，过去静态补入而本次接口未返回的条目会被移除。
- 发现请求只使用账号中存储的项目；缺少项目时发送空对象，不在此路径生成固定项目。账号导入/项目查询中已有默认值本轮未调整。
- HTTP 400/401/429 等终止性错误直接报告；带项目的 403 只允许一次不带项目查询，仍失败则停止。网络故障及 404/408/500/502/503/504 才尝试下一端点，每个端点最多一次临时故障请求。
- 不把响应正文或网络异常详情拼进错误，避免凭据或供应商载荷进入用户错误提示。
- `models.list` 当前 SDK 没有 `auth-error` 返回契约；401 在这里是明确同步错误，不声称它会触发推理调用的自动凭据恢复。
- 目录仍属于整个 provider，由宿主选择一个可用账号同步；不宣称聚合全部账号的可用模型。接口给出的模型也未做真实生成验收。

验证：三项失败基线已转绿；Google 插件类型检查、38 项 Deno 测试、70 项宿主插件测试（含 Deno Worker，0 ignored）、工作区全目标 Clippy 与格式检查全部通过。新增宿主回归重新打开持久化数据，验证失败/空目录/格式错误时保持原状，成功时删除缺席模型并保留启停。此次未另跑完整工作区测试，不重复计入 PR #82 的工作区结果。最终 head `3e95f74` 的分支/PR 跨平台 CI 和 Codex 审查均通过，Sourcery 因额度跳过；[PR #83](https://github.com/haohaomin/cursor-byok/pull/83) 已合入 `1fea22b`，PR CI 的 Linux 工作区 777 项通过、31 项忽略，Linux/macOS/Windows 插件专项各 70 项通过（包含需 Deno 的忽略项）；重叠测试不累加。[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/46403520051) 已通过，日志确认相同测试计数；v1.2.29 已发布，20 项资产、7 份签名和三个更新清单全部核验通过，见 [发布证据](../releases/2026-11-30-v1.2.29-evidence.json)。

## 范围映射与剩余工作

| 原 PR 目标 | 当前状态 | 后续 |
| --- | --- | --- |
| 插件模型启停、同步保留状态、只发布启用模型 | `plugin/state.rs` 与 `registry.rs` 已实现，相关界面已随 v1.2.26 发布 | 不重复导入旧实现 |
| 按账号发现目录、合并思考档位并路由 | 目录静态补录已独立修复；既有模型别名、思考档位合并和路由尚未调整 | 完成目录交付后，分别验证档位路由和真实账号 |
| 五小时/每周额度桶 | 未完整实现；已有当前百分比、账号状态和 RetryInfo 修复 | 保留鉴权/限流处理，再接入有来源的额度字段，真实账号待验 |
| 普通模型配置启停数据库字段 | 原补丁新增 `0010_add_model_enabled.sql`，当前已有不同的 `0010_add_model_strip_images.sql`，迁移已到 0014 | 不能直接追加同版本迁移；本轮未运行数据库升级 |
| 发布工作流 | 原补丁夹带贡献者仓库/分支发布及更新包流程改写 | 排除，保留 fork 现有更新源和签名流程 |

整份补丁 `git apply --check` 失败。原插件声明 API 1，当前宿主只接受 API 2；不能把文本冲突消除视为接入完成。公开模型目录依赖官方 Markdown 表格的可用性，本轮只检查代码与合成响应，没有验证当前线上文档格式或真实账号返回。

## 复跑

从固定 head 提取 `server/plugins/build-in/antigravity-auth/` 和 `server/src/plugin/sdk/`，先运行原测试；再把[审查测试](2026-11-30-pr437-regression-test.ts)复制到插件目录的 `fork_contract_test.ts`：

```sh
deno check main.ts fork_contract_test.ts
deno test --no-check fork_contract_test.ts
```

在此上游 head，第二条命令预期 **0 passed / 2 failed**。相同文件放入 fork 对照提交的同一目录，两项通过；全部插件测试为 **28 passed / 0 failed**。Deno 未授予网络、文件读取或环境权限，账号与响应均为合成输入。该测试是审查材料，不加入 fork 的生产测试套件。[结构化证据](2026-11-30-pr437-account-regressions-evidence.json)。
