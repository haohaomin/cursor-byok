# Issue #323 导入失败边界复核（2026-12-11）

基线 `f2810514`。上游 #323 仍 OPEN，正文和唯一评论未补充 beta 升级前后版本、旧配置路径或丢失过程；此前的[字段与来源核查](2026-12-10-issue323-recheck.md)仍适用。此次仅检查当前已有 v0.0.49 手动导入器的失败原子性，不新增迁移路径。

## 路径与复现

```text
server/src/control/service.rs       # 解析已知旧配置路径，提供预览/导入响应
server/src/store/legacy_config.rs   # 整份 YAML 校验、规范化和去重后生成导入计划
server/src/store/models.rs          # 同一 SQLite 事务内写入所有缺失模型
server/tests/legacy_model_import.rs # 临时 YAML/SQLite 中的字段与失败恢复验证
```

新增两个隔离测试：

- 第一条 OpenAI 配置有效，后续 Anthropic 启用的额外参数为数组：导入明确报错，当前库中已有模型的全部序列化字段保持不变，没有残留首条导入，源 YAML 字节保持不变。
- SQLite 测试触发器仅在第二条 Anthropic 插入、且事务内已经存在首条 OpenAI 时拒绝写入：确认命中该错误，首条插入回滚，已有模型保持不变；关闭连接池并重开数据库后再次确认无部分数据。移除测试触发器后导入两项成功，再次导入跳过两项，已有模型及源 YAML 保持不变。

测试使用临时目录和合成凭据，没有读取或修改安装版数据。触发器仅存在于临时库，没有变更生产数据库结构、迁移文件或生产代码。

## 实际验证

- `cargo test -p cursor-server --locked --test legacy_model_import`：**3 通过、0 失败**，包括原有字段映射/重复导入测试和两项新增边界。
- 同一测试目标 Clippy `-D warnings`、`cargo fmt --all -- --check`、`git diff --check` 均通过。
- macOS 本地 Cargo 使用既有 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk` 与 `--config 'profile.dev.package.sqlx-macros.strip="none"'`。日志为 `/tmp/issue323-atomicity-test.log` 和 `/tmp/issue323-atomicity-clippy.log`。

## 状态与边界

当前版本在上述失败边界未复现部分导入或已有模型丢失，无需修改生产实现。测试不能证明原 beta 更新使用该旧格式，也不能证明用户旧 YAML 仍完整或原始丢失原因已修复；#323 保持未完成。主表重新逐行统计为 100 个唯一 Issue：13 已完成、49 部分完成、38 未完成，另有补充条目不计入主表。

本轮仅本地测试与文档提交，未推送、触发 GitHub Actions 或发布。
