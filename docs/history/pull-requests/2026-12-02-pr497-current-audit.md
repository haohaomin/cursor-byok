# PR #497：Codex 账号选择与额度显示复核

日期：2026-12-02。来源：[上游 PR #497](https://github.com/leookun/cursor-byok/pull/497)，固定 head `a4199525ab82802d4ed2ac47c2e655bfed04b765`，40 文件、+3093/-498。上游仍 open；当前个人 fork 基线为 `origin/main` `8807c1516a46c7fe42a73ba004db791558e1a0ca`。

## 当前结论

**不直接合入原补丁；额度显示已经覆盖，显式“当前账号”选择仍是缺口。** 原补丁把 API 1 风格的宿主、桌面演示和 Codex 资源改动整包带入当前 API 2，无法干净应用到当前主线。当前 fork 已具备每个 ChatGPT/Codex 资源的启停、可用性筛选和 5 小时/每周额度展示，因此重复移植原补丁没有必要。

仍未实现的独立能力是：在多个可用 Codex 账号中保存一个明确的 `activeResourceId`，并让一次模型调用在整个生命周期内固定使用这个账号；用户关闭自动切换后，冷却或失效账号应返回明确错误，而不是静默切换。

## 当前实现与缺口

```text
server/plugins/build-in/codex-auth/
├── resources.ts       # 额度解析、冷却状态、指标和重置卡
├── provider.ts        # 调用前资源选择、请求和额度错误处理
└── codex_test.ts      # 账号身份、额度窗口和失败边界

server/src/plugin/
├── sdk/resource.ts    # 资源快照和 ResourceSupport；目前没有 selection 字段
├── state.rs           # 资源持久化 enabled/state；目前没有 activeResourceId
└── registry.rs        # 按可用状态选择资源，并在调用前准备凭据

apps/desktop/src/features/plugins/
└── PluginResourcePanels.tsx  # 展示额度、刷新、删除和启停开关；没有当前账号选择控件
```

```text
额度刷新 → Codex /wham/usage → privateData.quota → 账号指标
模型调用 → registry.select_resource → 第一个可用账号 → prepare → provider
```

当前可证明的行为：

- `ResourceRecord.enabled` 会参与资源可用性判断，桌面已经能逐个启停账号。
- Codex 插件已经展示周额度、5 小时额度和重置卡，并按额度耗尽进入冷却。
- 当前选择逻辑没有持久化账号偏好；`registry.select_resource` 仍可在资源状态变化后选择另一个可用账号。
- SDK 的 `ResourceSupport`、资源快照和桌面 `PluginResourceDescriptor` 都没有活动账号选择契约，因此不能只改桌面按钮来安全完成这个功能。

## 原补丁为何不直接采用

- `git apply --check` 在当前主线的桌面、插件状态、运行循环和演示入口均发生上下文冲突，说明它不是当前 API 2 的可合入补丁。
- 原补丁同时修改刷新轮询、资源选择、模型调用重试和演示 fixture；这些行为需要分开验证，不能以 UI fixture 代替宿主并发测试。
- 自动切换与认证重试存在边界：账号选择必须在一次调用开始时锁定，401 轮换只能更新同一账号；只有调用尚未开始时才允许重新选择。

## 验证边界

- 已读取固定 head 的完整 diff，并确认当前主线无法直接应用。
- 当前主线已有的 Codex 隔离测试、资源可用性测试和额度窗口测试继续作为现状证据。
- 没有真实 ChatGPT 账号、真实桌面 UI 或真实多账号并发验收；本记录不把上游演示 fixture 当作生产验证。

后续若要实现剩余能力，应先扩展当前 API 2 的资源选择契约，再按下面顺序加入回归：

1. 持久化并校验 `activeResourceId` 的资源选择接口；
2. 选择账号删除、失效、冷却和重启后的恢复；
3. 自动切换开关与同一模型调用的账号锁定；
4. 桌面分页、刷新失败和配置变化提示；
5. 最后再做真实 ChatGPT 账号验收。
