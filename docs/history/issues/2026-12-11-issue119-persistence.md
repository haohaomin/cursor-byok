# Issue #119：跨管理端口保留更新提醒记录

日期：2026-12-11；基线：`1e37f29b`。本轮修复 localStorage 的 origin 边界，状态仍为部分解决，待原生验收；未发布。

## 复现依据

[此前验证](2026-11-06-issue119-update-notification.md)已明确：换管理端口后不保留提醒记录。当前桌面管理地址由服务器实际绑定端口决定，因此端口变化会产生新的 WebView origin。以基线 App.tsx 实际 localStorage 判断语句执行隔离存储探针，同一版本的结果是首次端口 A 提醒、A 刷新不提醒、端口 B 再次提醒。这是源码逻辑探针，不是本轮原生窗口或浏览器实测。

## 当前实现

```text
apps/desktop/src/                      # 桌面更新交互
├── App.tsx                            # 定时/聚焦触发自动检查，显示消息
└── shared/                            # 更新状态与管理接口
    ├── store/updateStore.ts           # 查询可用更新、领取自动提醒、保留手动安装
    └── api.ts                         # 相对管理 API 请求
server/src/                            # 本地应用服务
├── control/                           # 更新提醒 HTTP 接口与服务委派
└── store/settings/update_notice.rs     # 原子记录最后提醒版本
```

```text
自动检查获得可用版本
  → POST /__byok-api__/api/settings/update-notice
  → SQLite service_settings.last_notified_update
      ├─ 与记录相同 → false → 静默，设置页仍可安装
      └─ 与记录不同 → 原子更新 → true → 原有 6 秒消息
页面刷新 / 管理端口变化 / 数据库重新打开 → 读取同一个应用数据库记录
新版本 → 替换最后提醒版本 → 允许再次提醒
手动检查和安装 → 原有更新查询/安装流程，不领取提醒
```

移除 App.tsx 中 localStorage 去重路径，无新增表或 schema migration。单条 UPSERT 使并发检查同一版本只有一个领取成功。沿用“最后提醒版本”的语义，没有建立所有历史版本的永久忽略列表。

新数据库记录不迁移旧 localStorage 值，因此首次升级到此实现可能再提醒一次；之后按数据库记录去重。清空应用数据库会重置记录。保存失败时本次自动消息不显示，可用更新仍在设置页，后续聚焦/联网/定时检查允许重试；不会只在内存中假装持久化成功。

## 验证

- Store 回归：两个并发请求只成功一个；关闭数据库连接池再打开，同版本被抑制；不同版本可提醒；空版本拒绝且不破坏记录。
- HTTP 回归：通过真实管理路由依次发送不同 Host/Origin 端口的请求，同版本返回 false，新版本返回 true。使用 Axum oneshot，不等同于浏览器跨 origin 实测。
- 前端 Store 回归：已提醒版本仍可手动查询/安装；保存失败后重试成功；无更新及非原生环境不写记录。native updater 为测试替身，没有下载安装真实版本。
- 前端 `npm run check`：28 项测试通过，TypeScript 与 Vite 构建通过。已有大 chunk 和 Tauri 动态导入警告。

- macOS Tauri debug / no-bundle 构建通过；仅生成当前 worktree 二进制，没有启动或替换安装版。
- `cargo clippy --locked --workspace --all-targets -- -D warnings`、`cargo fmt --all -- --check`、`git diff --check` 通过。
- 全量 Rust 首次运行在已有图像服务 HTTP 回归出现 429/502 不一致，514 项通过、1 项失败、51 项忽略；该单项随后复跑通过，尚未确认偶发失败根因。随后同环境全量复跑完成：67 个结果块，1095 项通过、0 项失败、51 项忽略；新增 Store/API 回归均通过。

本机 Cargo 测试、Clippy 与桌面构建均使用 `--config 'profile.dev.package.sqlx-macros.strip="none"'`，规避既有 macOS SQLx 宏动态库 strip 问题；未修改项目 profile。

真实安装包重启、真实更新下载/签名/安装、原报告旧版本弹窗尚未验收。未启动或改动用户正在运行的安装版应用，也未写入其数据；所有数据库测试使用临时目录。
