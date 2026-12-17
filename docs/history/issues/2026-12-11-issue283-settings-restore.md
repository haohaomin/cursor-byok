# Issue #283：接管设置原值恢复（2026-12-11）

后续复核发现重复关闭接管、用户修改保护等边界遗漏，已在[恢复续修](2026-12-11-issue283-owned-restore.md)补修；下文保留 `d08c348a` 当时的验证范围，不能作为后续实现的完整说明。

本轮补齐了 #283 中可以在当前仓库独立验证的一个缺口：启用 Cursor 接管前保存被接管设置，关闭接管或启动时清理陈旧接管设置时恢复原值。主表由未完成调整为部分完成；Windows 11 的原始启动顺序、Cursor 内存缓存和账号数据库切换仍未验收。

## 当前结构

```text
server/src/local_app/
├── mod.rs       # 接管启停、代理生命周期和调用顺序
└── settings.rs  # Cursor settings.json 的读取、原值备份、接管写入与恢复
server/src/config.rs # ~/.cursor-byok-v3 下的 BYOK 管理数据目录
```

```text
启用接管
  → 读取 Cursor/User/settings.json
  → 将原值写入 ~/.cursor-byok-v3/cursor-settings-backup.json（只保存第一份）
  → 写入代理字段并移除 http.noProxy

关闭接管 / 启动清理陈旧接管
  → 读取备份
  → 只恢复五个托管字段和 http.noProxy
  → 保留接管期间用户对其他设置的修改
  → 删除备份文件
```

备份写入和 settings 写入都使用同目录临时文件再 rename；重复启用不会覆盖第一份原值。原 settings 文件不存在时，清理会删除本次创建的空文件；如果用户在接管期间增加了其他设置，则保留这些设置。

## 验证

新增 `server/src/local_app/settings.rs` 两项单元回归：

- 原有 `http.proxy`、`http.noProxy` 和普通设置在重复启用后，关闭恢复；接管期间修改的普通设置保持修改后的值。
- 原 settings 文件不存在时，启用创建的文件和备份在关闭后都被清理。

命令与结果：

```sh
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  -p cursor-server --lib local_app::account::tests -- --nocapture
# 4 passed, 0 failed
cargo test --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  -p cursor-server --lib local_app::settings::tests -- --nocapture
# 2 passed, 0 failed
cargo clippy --locked --config 'profile.dev.package.sqlx-macros.strip="none"' \
  -p cursor-server --lib -- -D warnings
cargo fmt --all -- --check
git diff --check
```

在包含本修复、随后提交为 `d08c348a` 的工作树上执行 `cargo test --workspace --locked --config 'profile.dev.package.sqlx-macros.strip="none"'`，67 个结果块汇总为 **1114 通过、0 失败、51 忽略**；全工作区/all-targets Clippy 仍以 `-D warnings` 通过。该全量结果覆盖本修复后的代码，未触发 GitHub Actions。

## 边界

- 生产代码只恢复 Cursor `settings.json` 的代理相关字段；`state.vscdb` 中由 `account::inject_if_missing` 写入的本地账号仍不提供完整撤销/备份，因此不能宣称原账号切换问题已解决。
- 测试使用临时 settings 文件，不读取或改写安装版 Cursor 数据，也没有模拟 Windows 文件锁、Cursor 启动顺序或内存缓存。
- 上游 #283 仍 OPEN；本轮未推送、触发 Actions 或发布。
