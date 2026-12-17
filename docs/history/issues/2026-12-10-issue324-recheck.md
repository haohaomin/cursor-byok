# Issue #324：2026-12-10 复核

Issue 原文拆为三项：同一 URL 更换 Key 时不想重复填写；编辑上游配置时希望查看 API Key；同一模型配置不同 URL 再添加时报 `configuration error: 8-character model hash collision: b6aa1cb3`。后续评论另提出配置导入导出。

当前桌面代码已提供模型“复制”操作，复制时保留 URL、Key 和模型参数；模型列表的“导出配置/导入配置”可以跨实例搬运内置模型和渠道。编辑模型时，编辑草稿直接从模型对象载入 API Key，输入控件默认遮蔽并提供显隐切换。因此前两项已有对应行为，不需要再造一套复制或密钥展示流程。导出的 JSON 包含 API Key，界面已有妥善保管提示。

当前 `model_hash` 基于规范化后的请求 URL、模型 ID、Key、显示名及 OpenAI 端点计算 SHA-256 的前 8 字节（16 位十六进制）。新增 `server/tests/model_identity.rs::same_model_on_distinct_urls_keeps_separate_configurations`，在隔离 SQLite Store 中使用相同模型 ID/Key、不同 URL 创建两条配置，确认哈希不同且两条记录均保存成功。命令：

```sh
CARGO_TARGET_DIR=target cargo test --config 'profile.dev.package.sqlx-macros.strip="none"' --locked -p cursor-server --test model_identity -- --nocapture
```

结果：1 项通过。这个合成存储回归证明当前数据模型能区分所述的不同 URL；它没有重现 Issue 报告的旧版 `b6aa1cb3` 错误。当前仓库中未发现该错误文案或 8 位十六进制哈希路径。上游 Issue 仍 OPEN，原配置、当时应用版本及完整操作轨迹缺失，所以不能把这条历史冲突标记为彻底解决。#324 保持部分完成，等待可复现材料或当前版本实机复测。

## 2026-12-14 通过管理页批量添加

[批量添加验证](2026-11-13-issue99-batch-models.md)在两个不同服务地址分别保存同名模型，四条记录刷新后保留。本次另复现的是完全相同的模型配置触发 HTTP 500，已在本地改为指出模型名的 HTTP 400，编辑冲突也会回滚。仍未复现原帖的八位哈希报错。
