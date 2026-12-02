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
- 真实新版 CI、合并及发布结果待后续追加。v1.2.38 仍是最新公开且完整核验版本。

实现参照 [tauri-action v1 输入](https://github.com/tauri-apps/tauri-action/blob/v1/action.yml) 的 `releaseId`，以及 [更新清单上传代码](https://github.com/tauri-apps/tauri-action/blob/v1/src/upload-version-json.ts)。
