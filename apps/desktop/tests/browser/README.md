# 浏览器回归

## 发现模型和批量添加

打开使用隔离数据目录的本机管理端，工作目录为 `apps/desktop`。使用 `playwright-cli run-code --filename tests/browser/model-discovery.check.js` 运行。脚本在独立浏览器上下文中模拟 CA 状态和目录响应。验证改显示名保留列表，换地址清空列表，换密钥或关闭重开后忽略旧响应。还会截获保存请求，检查逐字输入的完整名称、手填名称与备注，以及批量添加时每个模型的默认值。不会保存模型或安装证书。实际重复写入和事务回滚由 `server/tests/external_api.rs` 覆盖。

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

真实 React 页面与合成管理响应覆盖 17 组场景，包含默认值、固定值、独立字段 PATCH、非法值、草稿重试、恢复、取消、820×558 布局、中英文和页面返回。文件选择覆盖目录刷新、文件移走、列表失败、清空与重新保存。浏览器隐藏打开目录按钮，模拟桌面环境验证无路径 POST 及失败重试。不会打开实际文件管理器或调用模型。

[独立服务回放](../../../../docs/history/issues/reproductions/pr131_prompt_files.py)另行核对手动、自动压缩收到的提示词。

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

## 概览筛选失败与重试

在 `apps/desktop` 启动 `npm run dev -- --port 1438 --host 127.0.0.1`，然后运行：

```sh
playwright-cli --session overview open 'http://127.0.0.1:1438/__byok-api__/tests/browser/overview.html#/'
playwright-cli --session overview run-code --filename tests/browser/overview.check.js
playwright-cli --session overview close
```

在真实 React 界面模拟概览响应，覆盖加载期间不误用全局用量、筛选失败、原筛选重试、迟到失败、合法空结果。不会连接真实管理服务或供应商。

## 连接设置保存

在 `apps/desktop` 启动 `npm run dev -- --port 1438 --host 127.0.0.1`，运行：

```sh
playwright-cli --session connection-settings open 'http://127.0.0.1:1438/__byok-api__/tests/browser/connection-settings.html#/settings'
playwright-cli --session connection-settings run-code --filename tests/browser/connection-settings.check.js
playwright-cli --session connection-settings close
```

使用真实设置页面和延迟的合成管理响应，覆盖 TAB 连按 Enter、TAB/代理保存期间锁定草稿、失败后保留草稿并重试成功，以及键盘保存时关闭已打开的方式菜单。不会连接真实代理、TAB 服务或用户后端。

## 端口设置保存

在相同的本地 Vite 服务器打开 `tests/browser/ports-settings.html#/settings`，执行 `ports-settings.check.js`。
真实 React 页面使用延迟的合成 PUT，验证两个空端口都不能保存、显式 0 可保存、保存中禁止修改端口，以及失败后保留草稿并原样重试。不会修改或访问真实端口设置。

同页运行 `ports-refresh.check.js`，覆盖先读取旧端口、随后成功保存新端口、最后前一次完整刷新结束时仍显示新端口。

## 模型级定价与继承

在 `apps/desktop` 启动 `npm run dev -- --port 1438 --host 127.0.0.1`，再运行：

```sh
playwright-cli --session pricing open 'http://127.0.0.1:1438/__byok-api__/demo/index.html?locale=zh-CN#/settings'
playwright-cli --session pricing run-code --filename tests/browser/pricing-inheritance.check.js
playwright-cli --session pricing close
```

覆盖全局编辑影响继承模型、已有和新建的同价覆盖保留、显式价格不跟随之后的全局变化，以及逐行「使用全局单价」取消或保存。使用真实 React 和合成管理数据，不连接用户服务。

## 定价原子保存

在上面的本地 Vite 服务器打开 `tests/browser/pricing-atomic.html#/settings`，运行 `pricing-atomic.check.js`。

用合成响应覆盖定价快照读取、单次 PUT 写入、失败不改任一价格、保留草稿后用相同内容重试，以及成功后两组价格同时回填。旧协议在第二个 PUT 失败时会被同一夹具判为半保存；夹具不连接真实管理服务。

## 旧版配置重新预览

在本地 Vite 服务器打开 `tests/browser/legacy-import-review.html#/settings`，运行 `legacy-import-review.check.js`。

真实 React 弹窗使用合成来源：打开预览后改名称，旧界面会导入未显示的内容；修复后过期或变更版本不能写入，重新预览不自动导入，必须再次确认。也覆盖确认失败后重新预览及无票据时不显示确认。不会读取实际旧配置或接触供应商。

## Commit 模型与提示词分开保存

在本地 Vite 服务器打开 `tests/browser/commit-stale-write.html#/settings`，运行 `commit-stale-write.check.js`。

使用实际界面编辑一个合成模型的显示名，回到缓存的设置页时挂起读取。验证修改提示词不会恢复旧模型 ID，迟到的读取不会盖过已保存的提示；另验证只改模型保留另一窗口的新提示、不可用选择不回退直连、仅同步默认语言不覆盖并发的自定义提示。不会连接供应商或触发模型推理。

## 年度 Token 用量日历

在本地 Vite 打开 tests/browser/annual-usage.html#/。用 Playwright 打开前设置
浏览器时区 America/Los_Angeles 和固定时钟 2026-12-18T00:00:00.000Z，
再执行 annual-usage.check.js。第二个可选参数是截图记录函数。

夹具使用真实 React 与画布、完全合成的统计响应。它覆盖 90 天前的记录和真正的 0、
模型过滤、UTC 午夜排除、独立加载与重试、拒绝不足 365 天的响应、及旧请求乱序返回。
主统计无需重取，且测试不会访问账户、实际用量或供应商。

## 单模型编辑器取消测试

在 `apps/desktop` 用 `npm run build` 生成标准 `dist`，在本机有 Playwright 和 Chromium 时运行 `node tests/browser/verify-editor-model-test-cancel.mjs dist candidate`。可通过 `PLAYWRIGHT_MODULE` 和 `CHROMIUM_EXECUTABLE` 指定现有安装。第二个参数改为 `baseline` 可针对修复前构建验证旧故障。

脚本不启动管理服务，所有请求都由该用例拦截，仅返回合成数据。覆盖 503 后同 ID 重试、204 仅确认收到请求、原 POST 的成功/失败/取消、超时、关闭再打开与既有批量行为；不连接模型或写入实际配置，也不验证上游取消或计费。

## 单选模型的键盘导航

在 `apps/desktop` 用 `npm run build` 构建，运行 `node tests/browser/model-select-single-keyboard.mjs dist candidate`。可通过 `PLAYWRIGHT_MODULE`、`CHROMIUM_EXECUTABLE` 指定本机已有的 Playwright 和 Chromium。对修复前的标准产物用 `baseline` 验证原故障。

只读取由脚本拦截并合成的目录，不保存设置或访问模型。覆盖短列表、跨分组和长列表尚未挂载的选项、相同标签但不同的模型、滚轮、复位焦点及既有多选行为。
