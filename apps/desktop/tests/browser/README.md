# 浏览器回归

## MCP 网关

在 `apps/desktop` 启动 `npm run dev -- --port 1434 --host 127.0.0.1`，然后运行：

```sh
playwright-cli --session mcp-gateway open 'http://127.0.0.1:1434/__byok-api__/tests/browser/mcp.html#/mcp'
playwright-cli --session mcp-gateway run-code --filename tests/browser/mcp.check.js
playwright-cli --session mcp-gateway close
```

十组流程覆盖添加/测试完整载荷、编辑时省略凭据、保存失败保留草稿、过时快照冲突与刷新、明确清除凭据、配置导出、密钥轮换刷新、轮换后导出失败不能复制旧密钥、删除，以及 820×558 中英文布局。真实 React UI 使用合成管理响应；`server/tests/mcp_gateway.rs` 独立测试真实回环 HTTP 与临时 SQLite，端口 80 使用注入地址的路由测试，不代表真实 Cursor/用户 MCP 后端验收。

## 自动压缩设置

在下述开发服务器运行 `compaction.html#/settings` 和 `compaction.check.js`：

```sh
playwright-cli --session compaction open 'http://127.0.0.1:1426/__byok-api__/tests/browser/compaction.html#/settings'
playwright-cli --session compaction run-code --filename tests/browser/compaction.check.js
playwright-cli --session compaction close
```

真实 React 页面加合成管理响应，覆盖默认值、固定值保存、独立字段 PATCH、扫描提示词文件夹后的下拉选项、动态新增文件刷新、打开统一文件夹、恢复 Cursor 原版、非法值、失败草稿重试、清空恢复自动值、取消、820×558 布局、中英文和页面返回十三组流程。不调用模型，不代表原生 Cursor/Tauri 验收。

## 插件账号管理

使用真实 React 页面和合成管理 HTTP 响应，不连接真实账号或本地管理服务。
测试覆盖打开刷新、局部失败、手动恢复、排队、重新打开、迟到快照、页面缓存和关闭。
文档可见性通过合成 `visibilitychange` 验证；不代表原生桌面最小化或锁屏验收。

在 `apps/desktop` 启动 `npm run dev -- --port 1426 --host 127.0.0.1`，然后使用 Playwright CLI：

```sh
playwright-cli --session plugin-manager open 'http://127.0.0.1:1426/__byok-api__/tests/browser/plugin-manager.html#/plugins'
playwright-cli --session plugin-manager run-code --filename tests/browser/plugin-manager.check.js
playwright-cli --session plugin-manager close
```

成功时结果包含 `passed: true` 和九组场景。测试等待真实的五秒快照周期，总耗时约半分钟。
测试页面和脚本仅由 Vite 开发服务器访问，不是生产构建入口。

## 模型组管理

在相同的开发服务器上运行：

```sh
playwright-cli --session model-groups open 'http://127.0.0.1:1426/__byok-api__/tests/browser/aliases.html#/model-groups'
playwright-cli --session model-groups run-code --filename tests/browser/aliases.check.js
playwright-cli --session model-groups close
```

覆盖创建、改名保留身份、嵌套菜单键盘操作、820×558 最小尺寸、冷却设置、连接测试/取消、统计展示、保存失败保留草稿、目标与模型组拖动、启停/删除、概览筛选、Commit 保存稳定模型组 ID 和缓存页面返回，以及单选菜单 Tab/Shift+Tab 离开，共 15 组流程。管理响应通过合成 fetch 返回，连接测试不访问模型；服务端实际路由和记录由 Rust SQLite/localhost HTTP/Deno 回归覆盖。截图输出到执行目录的 `output/playwright/`。

## 逐模型系统提示词

同一 Vite 服务器运行 `model-system-prompt.html#/harness/cursor`，随后执行 `model-system-prompt.check.js`。真实 React 模型编辑页与合成管理响应覆盖 UTF-8 计数、前后位置、保存重开、禁用保留、超长拦截、空内容、失败重试、取消、中英文以及 820×558 布局。Esc 在下拉触发器或菜单选项中都只关闭菜单并返回焦点。仅浏览器回归，不访问供应商或正式桌面配置。

## 插件每日动作与批量操作

同一 Vite 开发服务器运行 `plugin-automation.html#/plugins`，执行 `plugin-automation.check.js`。八组流程覆盖隐藏每日开关、开关保存失败重试、服务端快照同步、账号搜索、全部 12 账号批量处理、单账号失败继续、中英文和 820×558 布局。使用真实 React 页面与合成管理响应，不连接 CodeBuddy；截图保存在 `output/playwright/`。

## Cursor 模式提示词

同一 Vite 开发服务器运行 `cursor-prompts.html#/settings`，执行 `cursor-prompts.check.js`。覆盖默认关闭、七模式和公共前缀编辑、UTF-8 字节限制、跨文档校验、关闭保留、显式空覆盖、恢复默认、取消、保存/读取失败重试、下拉 Esc 焦点、缓存页面返回和中英文小窗口。11 组流程使用真实 React 页面及合成管理响应，不调用真实模型或修改正式配置。截图输出到 `output/playwright/issue251-prompts-{zh,en}.png`。

## 渠道管理

同一 Vite 开发服务器运行 `channels.html#/harness/cursor`，执行 `channels.check.js`。真实 React 页面与合成管理 HTTP 覆盖空渠道、保存失败重试、稳定 ID 选择、渠道拖动/键盘排序、目录测速无推理/无写入、测速失败重试、编辑后迟到结果丢弃、勾选添加、连接字段归属、批量推理强度、改名、版本 2 备份导出、成员移动、删除当前渠道及中英文 820×558 布局，共 16 组流程。`model-system-prompt.check.js` 同时用于既有模型编辑回归。真实供应商、Cursor 和原生桌面未连接；导入事务及模型身份变更由 Rust SQLite/HTTP 测试覆盖。截图位于 `output/playwright/pr194-channels-{zh,en}.png`。
