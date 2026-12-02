# 插件重置后迟到的运行时错误

日期：2026-12-02；基线 `e65feb733919ba7988804439c9fa71fd9efa586c`。这是上游 PR #497 刷新状态审查及本 fork PR #93 的后续边界修复，未移植 API 1 实现。

## 问题与修复

插件重置成功后，之前发出的运行时查询、初始化或取消初始化请求仍可能失败。三个方法的成功路径已检查 `pluginRevision`，错误路径却直接写入全局错误，导致新状态重新显示旧请求的失败。

使用真实 appStore/API 模块与可控 Promise，按“发出请求 → 完成重置 → 旧请求失败”的顺序复现，基线 **16 passed / 3 failed**。修复在三个错误发布点检查已有生命周期 revision；迟到请求仍返回 null，但不覆盖新状态。当前生命周期的错误继续正常显示。

```text
apps/desktop/src/shared/store/appStore.ts  # 重置推进生命周期；运行时成功与错误发布均核对生命周期
apps/desktop/tests/plugin-snapshots.test.mjs # 旧错误隔离、当前错误保留的真实状态模块回归
```

## 验证与边界

- 前端状态组 **19 passed / 0 failed**，含三项迟到失败与三项当前失败对照。
- 类型检查和前端生产构建通过；桌面构建及最终 CI 见结构化证据。
- API 响应为隔离合成数据；没有真实 OAuth 或原生 Cursor UI 验收。
- 本次只处理重置前后错误归属；同一生命周期内多个运行时请求的顺序、账号自动选择和管理页自动刷新不由这三处修复覆盖。

[结构化证据](2026-12-02-plugin-runtime-stale-errors-evidence.json)
