# PR #495：自定义插件目录安装预审

2026-11-29 审查[上游 PR #495](https://github.com/leookun/cursor-byok/pull/495) 的提交 `0a8cece135351f9000afe5d7bdd354636b55c68a` 时，PR 仍开放，未见 CI 或审查记录。当时本仓库只有账号导入功能，尚无插件目录安装入口。

不原样合入。原模块用 `installing/<plugin id>` 作为所有同名安装请求的 staging，prepare 在 Deno 加载处让出执行，registry 随后还要等待 worker 锁；安装全程无互斥。

两个隔离基线均失败：A 验证完成后，B prepare 删除并替换 A 的 staging，A commit 实际安装 B 的文件；或 A 被取消并 Drop 后，B commit 报 staging 不存在。复现保留原始 user_install 生产源码，临时 manifest/定义加载 stub 只替代外围校验，真实文件系统中执行原 prepare/commit/drop。不是 Deno、HTTP 并发或真实桌面安装验收。

后续实现应在宿主管理安装生命周期，序列化同名安装并让每次请求独占 staging，替换前重新确认目标状态；验证失败保留旧插件，账号继续保存在现有 StateStore。还需处理活跃 Worker 的替换边界和失败恢复、内置 ID 保护、路径/符号链接/容量限制，适配当前 API 2、持久化启停及四语言 UI。上游原测试使用 API 1，不能直接计作当前回归。

现有 main/正式安装未修改；本次只保存预审和失败基线。

[结构化证据](2026-11-29-pr495-install-audit-evidence.json)和[旧版隔离复现工程](https://github.com/haohaomin/cursor-byok/tree/v1.2.67/docs/history/reproductions/pr495-install-race)记录了原补丁的两项失败。主线现有的[安装回归测试](../../../server/src/plugin/registry/install/tests.rs)覆盖并发安装、替换确认和断连清理。
