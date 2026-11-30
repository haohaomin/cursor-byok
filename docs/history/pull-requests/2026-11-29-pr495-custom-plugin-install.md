# PR #495：自定义插件安装与安全替换

2026-11-29。来源 [leookun/cursor-byok#495](https://github.com/leookun/cursor-byok/pull/495)，固定 head `0a8cece135351f9000afe5d7bdd354636b55c68a`。采用功能目标，在当前 API 2 与宿主生命周期上独立实现；没有直接合入原补丁。原始两个暂存目录竞争失败基线保留在 [预审记录](2026-11-29-pr495-install-audit.md) 中。本实现已提交推送为 [本 fork PR #79](https://github.com/haohaomin/cursor-byok/pull/79)，基于 v1.2.24 主线完成整合后，34 项会话投递和前端检查再次通过；等待最终 CI/审查。

## 实现

以下为当前代码实测行数，包含空行，不含测试和生成文件：

```text
apps/desktop/                                    # 桌面入口
├── src/features/plugins/PluginInstallAction.tsx  # 59 行；选目录、替换确认与结果呈现
└── src-tauri/src/desktop.rs                     # 341 行；桌面生命周期及原生系统命令
server/src/                                     # 服务端业务入口
├── control/plugins.rs                          # 199 行；插件管理 HTTP 处理
└── plugin/                                     # 插件代码及运行状态
    ├── registry/install.rs                     # 96 行；安装/重置互斥及运行时缓存边界
    ├── user_install.rs                         # 163 行；清单校验、独占暂存与替换回滚
    └── user_install/copy.rs                     # 88 行；有界快照与链接校验
```

```text
原生目录选择 → HTTP 安装请求 → reset_lock 串行化
→ 操作读锁下复制独占暂存目录 → Deno 校验 API 2 定义
→ 独占操作写锁（忙碌则返回，不中断调用）
→ 保存未落盘的轮换凭据 → 停止旧 Worker
→ 备份旧目录 / 提交新目录 / 失败时回滚
→ 清除旧登录流程及目录缓存 → 刷新 UI
```

- 同名请求各自持有 TempDir，取消或失败只清理自己的副本；提交时重新检查目标。
- 替换确认携带具体插件 ID。选择目录在确认期间变为另一插件时拒绝替换。
- 账号、启停、健康状态和模型数据仍由 StateStore 保存。已有未落盘凭据轮换先保存，失败则中止替换。
- 安装任务由宿主持有；HTTP 调用方离开不打断文件提交和缓存更新。安装与重置串行，活跃调用保持原文件。
- 内置 ID/目录保留，禁止安装目录内或其父目录作为来源；API 1 不兼容。目录限 512 项、32 MiB；清单限 64 KiB。内部链接展开，外部链接和环拒绝。
- 中、英、葡、俄四语言；页面命令位于共享操作区，语言变化即时刷新。

## 验证

- 64 项插件测试全部通过，包含真实隔离 Deno 加载、五项宿主/HTTP 安装测试、六项快照/提交测试，以及现有插件回归。
- 覆盖原两项竞争、校验失败、提交回滚、内置保护、目录限制、链接、替换 ID 变化、账户重读、轮换凭据、活跃操作忙碌、取消后重置和 HTTP 负载校验。
- 前端类型/翻译/构建通过；macOS Tauri debug no-bundle 构建通过。
- Chromium 820×558 下检查安装、替换、忙碌提示、取消选择、按钮禁用及四语言即时刷新；检查了中/英弹窗截图，没有页面溢出。这里替代了原生选择器并使用合成 HTTP 响应，不是真实桌面文件选择或 OAuth 验收。
- 工作区 50 个 suite、771 passed、0 failed、25 ignored；另增真实 Worker 替换测试后，安装组最终 6 项通过（新测试需要 Deno，在普通工作区测试中忽略）。Clippy workspace/all-targets `-D warnings` 通过；最终结果与日志摘要见结构化证据。

未修改正式插件、账号、Cursor 安装或当前系统信任。原生选目录对话框、第三方真实插件/账号、断电恢复和恶意进程同时改写本地来源尚未验收；不会将这些计作通过。

[使用方法](../../plugins.md) · [结构化证据](2026-11-29-pr495-custom-plugin-install-evidence.json)
