# PR #479：免费服务审查与无账号插件管理

日期：2026-11-30。上游 [PR #479](https://github.com/leookun/cursor-byok/pull/479)，审查 head `fa3fe67a3ddfa4619d7ee6bc6af1f0e78c702153`；本 fork 基线 `1e3c1493951e842f3c96130225e9ef073277be2f`。上游仍为 open，未见 CI。结构化结果见 [证据](2026-11-30-pr479-resource-free-plugins-evidence.json)。

## 结论

**不采用原 OpenCode 免费模型插件。独立修复当前通用插件页面的模型管理入口。** 两者状态分开记录，不把界面修复写成 OpenCode 服务已可用。

OpenCode 团队成员于 2026-10-20 [明确说明](https://github.com/anomalyco/opencode/issues/56702#issuecomment-6284481159)：免费模型限其自有客户端，第三方直连接口被有意拒绝。原补丁依赖仿造客户端请求头与占位工具，不能把它作为受支持的免费 API 集成。

## 原补丁验证

- 将源 head 的文件原样提取到临时目录，仅把 `cursor-byok:*` 导入映射到当前 SDK。`deno test --deny-net`：原有 **15 passed、0 failed**。
- 另加三个调用契约用例，**0 passed、3 failed**。这些是原补丁的失败证据，未作为生产测试合入；[隔离测试输入](2026-11-30-pr479-contract-test.ts)保留在历史资料中。复现时从该 head 提取 `provider.ts/models.ts`，将此文件复制到同目录，并把 `cursor-byok:*` 导入映射到当前 `server/src/plugin/sdk/`，用 Deno `--deny-net` 执行。
- 源 manifest 为插件 API 1；当前宿主要求 API 2，原 manifest 无法直接安装。
- 旧 review 提到的 Responses 路由、会话稳定性和付费模型断言已在所审 head 修正，不继续计为未解决发现。

| 隔离用例 | 实际观察 | 影响与边界 |
| --- | --- | --- |
| 调用方仅提供 `Read` | 发出的 Chat 请求仍追加 `bash/glob/grep/read` | 模型看到宿主并未提供的工具 |
| Responses 调用方工具列表为空 | 追加四个工具并设置 `auto`；合成 SSE 中的 `read` 调用原样转发 | 可把占位工具交给运行层；没有声称真实模型现场产生过该调用 |
| 同一会话先发用户问题，再携带工具结果继续 | 两个不同请求体的 `x-opencode-request` 相同 | 请求标识只取最后一条用户文本；实际服务端是否因此去重未验证 |

一次真实端点对照使用 `cursor-byok-review/1.2.25` 标识，不携带账号凭据或官方客户端指纹：

| 请求 | 结果 |
| --- | --- |
| `GET https://opencode.ai/zen/v1/models` | HTTP 200，可读目录 |
| `POST .../chat/completions`，`big-pickle`、`Reply OK.`、输出上限 1 | HTTP 429，`FreeUsageLimitError`，正文提示免费模型在 OpenCode 内使用 |

本次实测是 **429**，官方 Issue 的直接调用示例是 **403**；两者不混写。目录可读不能证明推理可用，也没有通过更换身份或伪造客户端重试。

## 独立界面修复

当前页面可复现：插件没有账号资源，模型目录也为空（例如安装时同步失败）时，卡片只给出“添加账号”；打开后提示“不需要添加资源”，却没有通向同步模型的入口。

修复后的路径：

```text
无账号插件 / 混合插件中的无账号模型供应商
  → 空目录时保留管理入口
  → 现有供应商行：同步模型（失败可重试）
  → 现有模型管理弹窗：启用 / 停用
  → 现有 HTTP API 保存，刷新插件快照
```

```text
apps/desktop/src/
├── features/plugins/PluginManagementPage.tsx  # 按插件能力显示入口、统计和弹窗标题
├── features/plugins/PluginResourcePanels.tsx # 复用现有同步与模型启停面板，无修改
└── i18n/generated/catalog.json               # 扫描更新已有翻译的引用位置
```

无需账号的插件显示模型数量和“模型管理”，隐藏无意义的“添加账号”。有账号的插件保留账号操作；混合插件即使还没有账号或模型，也能进入管理面板同步独立模型。复用现有四语言文案，没有新增服务、凭据、数据库或插件 API。

## 验证与交付

- `npm run check` 通过（TypeScript、Node 配置与生产构建）。
- macOS `npm run tauri:build -- --debug --no-bundle -- --config 'profile.dev.package.sqlx-macros.strip="none"'` 通过。首次未带该本机配置时因已有 SQLx 宏动态库 LINKEDIT 错误失败；显式关闭该依赖剥离后通过，未为此修改仓库构建规则。
- Chromium 820×558 合成数据验证：空目录入口、同步 503 后重试、模型停用保存后重新打开及恢复启用、原账号添加入口、混合插件空目录管理入口均通过；页面横向无溢出。中英文入口与标题核验通过。原生桌面、真实第三方插件及账号未验收。
- [本 fork PR #80](https://github.com/haohaomin/cursor-byok/pull/80) 已于 2026-11-30 合入，最终 head `53beb3e`，合并提交 `7fafffe`。分支与 PR 跨平台 CI 全部通过，Codex 最终复审无发现；主线 CI 及 v1.2.26 自动发布成功，20 项资产、7 份签名与三个更新清单全部下载核验通过，中文说明已回读。[发布证据](../releases/2026-11-30-v1.2.26-evidence.json)。
