# 四平台统一发布草稿与完整更新清单

日期：2026-12-03。v1.2.39 发布工作流 [46921971707](https://github.com/haohaomin/cursor-byok/actions/runs/46921971707) 失败；四个平台编译和签名均成功，最终步骤查询不到统一 release ID。

## 已观察到的断点

每个平台日志都显示找不到 tag 对应草稿并创建新草稿。REST 发布列表没有返回这四份草稿，而按 ID 的 REST 查询和 GraphQL 均能读取；具体 GitHub 列表行为的原因未确定，不能据此宣称权限或缓存故障。草稿 ID 分别为 `466569922`、`466571640`、`466575398`、`466577267`；各自只有本平台资产和更新清单，未公开。

保留失败版本 tag；本轮不移动 tag、不公开不完整资产，也不原样重跑会继续依赖列表查找的旧流程。修复随新的补丁版本发布。失败日志摘要与资产分布见 [结构化证据](2026-12-03-v1.2.39-failure.json)。

## 修复结构

```text
.github/
├── workflows/release.yml              # CI 门禁、单次准备、四平台构建、最终发布
└── scripts/
    ├── prepare-release-draft.mjs      # GraphQL 分页确认版本，创建/复用唯一草稿 ID
    ├── prepare-release-draft.test.mjs # 已发布、重复草稿、分页、重跑与版本边界
    ├── normalize-tauri-update.mjs     # 合并四份清单、校验完整性、生成公开下载 URL
    └── normalize-tauri-update.test.mjs # 缺失、重跑后旧入口、错误版本与未知资产

成功 main CI → 版本提交/tag → 准备唯一草稿 ID
  → 四个平台使用同一 ID 上传 → 各自保存本地 latest.json 到 Actions artifact
  → 汇总四份清单 → 按构建归属选择入口，校验十个平台入口齐全
  → 上传完整清单、便携包和旧客户端资产 → 公开为 Latest
```

准备阶段遇到多个同版本草稿会明确失败，不任意挑选或删除；已发布版本跳过。已有草稿必须是普通 draft、绑定相同 tag 和精确提交。签名密钥、正式安装和客户端更新源不变。

四平台上传的共享 `latest.json` 存在读改写交叠的可能，因此最终清单改由每个构建保存的本地文件汇总。每个平台只提供自己构建的入口，忽略从共享清单继承的其他平台数据，防止重跑后旧签名或旧资产 ID 覆盖新构建。缺少任一构建或入口均不公开；重跑会替换该平台自己的 Actions artifact。这项并发丢失风险来自上传实现检查，不声称它就是此次分散草稿的根因。

## 验证

- 24 项发布脚本测试全部通过，包含既有版本预留/原子推送/文档跳过测试。
- actionlint 1.7.12 检查通过。
- 实际下载四份失败草稿的微型清单，用本地合成的汇总资产元数据运行新 CLI，得到完整 10 个入口；没有上传该测试结果或把它当作成功发布。
- [PR #98](https://github.com/haohaomin/cursor-byok/pull/98) 已合入 main（`ed5a8e77`）。最终 head `a8e095cc` 的分支 CI `46926543604` 全部通过：815 项工作区测试、33 ignored；单独插件组 85 项通过，与工作区重叠，不累加。主线 CI `46928492817` 被延迟 PR 运行取消，见下方并发修复；真实新版发布待验证；v1.2.38 仍是最新公开且完整核验版本。

实现参照 [tauri-action v1 输入](https://github.com/tauri-apps/tauri-action/blob/v1/action.yml) 的 `releaseId`，以及 [更新清单上传代码](https://github.com/tauri-apps/tauri-action/blob/v1/src/upload-version-json.ts)。

实时只读 GitHub 核验：新准备逻辑对 v1.2.38 返回跳过，对 v1.2.39 的四份草稿在任何写操作前明确拒绝。未进行试验性草稿创建。


## 主线 CI 与延迟 PR 运行冲突

主线 CI `46928492817` 的日志注明 `Canceling since a higher priority waiting request for ci-refs/heads/main exists`；紧接着出现延迟的 pull_request 运行 `46929310504`，源 head 仍是已通过分支 CI 的 `a8e095cc`，PR #98 当时已合并。没有新 main 提交，不能把这次取消解释成代码失败或主线更新。macOS 另外记录了运行器容量提示，但 Linux 的主动取消来自并发组冲突。

CI 并发键从单独的 `github.ref` 改为事件类型与 PR 编号（push 使用 ref），使 PR 与 main push 各自取消自身过时运行。取消这份重复、迟到的 PR 运行；新版 main CI 负责最终验证，不再重跑会被新提交替代的旧主线任务。actionlint 再次通过。没有降低任何检查或修改自动发布的成功主线 CI 门禁。

并发组修复提交 `96fa5ac1` 的主线 CI `46929758661` 已全部通过（815 passed / 0 failed / 33 ignored；单独插件组 85 项通过且与工作区重叠）。新版自动发布结果仍待追加。

GitHub 随后公布 [Webhooks 与 Actions 故障](https://stspg.io/1vhl5mtky7g3)（2026-12-02 16:26 UTC 起）。主线成功 CI 已完成，但对应的新发布事件尚未出现；平台仍在调查。该事件晚于最初 v1.2.39 草稿失败，不能据此认定它是草稿列表异常的根因。


## v1.2.40 首次构建与失败作业重跑

PR #99 主线 CI `46934260764` 通过后，发布运行 [46938015164](https://github.com/haohaomin/cursor-byok/actions/runs/46938015164) 已出现；版本提交为 `3d11adb3e52254a4588d75635475249ac8a1d2fa`。准备步骤只创建草稿 `466702158`，该草稿的 `target_commitish` 与版本提交一致。Linux、Windows 和 Intel macOS 构建成功；ARM macOS 作业 `143664943373` 在任何步骤执行前被取消，annotation 明确说明 hosted runner 未分配及 ARM 容量不足。最终发布跳过，不能把它记为代码构建失败或发布成功。

仅重跑失败作业的请求已成功提交；本次再次核对仍为 `queued`、`conclusion=null`，未重复触发。直接读取草稿 ID 确认 `draft=true`、11 项已有资产；缺少 ARM 及最终汇总资产，尚未执行完整 20 项资产/7 份签名/3 个清单验收。按 tag 查 release 的 404 或列表延迟不能证明草稿不存在。v1.2.39 的旧标签和四份草稿保持原状。

最新公开版本仍为 v1.2.38；v1.2.40 只包含已合入的 #97–#99，不含开放的 #100 账号选择。GitHub 官方 Webhooks/Actions 故障仍在调查；平台恢复或作业结束后，沿同一运行继续验证，不另造发布运行。


## v1.2.40 发布与完整验证完成

上述重跑随后进入 attempt 2；macOS ARM 作业 `143696553664` 和发布汇总作业 `143700876828` 均成功，运行于 2026-12-02 19:08:38 UTC 公开 v1.2.40。本地日期 2026-12-03 已确认普通 Latest，完成 20 项资产实际下载、GitHub 摘要、7 份 Minisign 签名和三个更新清单验证；五个版本文件、公钥、更新源和源提交/CI/标签关系均正确。中文发布说明已回读。

本次用同一个草稿 ID 完成跨平台汇总，也验证了失败平台重跑后仍能合并其余成功平台的更新入口。此前排队、草稿 11 项资产和 Latest v1.2.38 的描述是过程快照，已由本节结果取代；v1.2.39 本身仍未公开。#97–#99 已交付，#100 账号选择仍等待远端 CI/合入。[最终证据](2026-12-03-v1.2.40-evidence.json)。
