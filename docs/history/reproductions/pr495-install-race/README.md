# PR #495 同名插件安装交错复现

来源：[上游 PR #495](https://github.com/leookun/cursor-byok/pull/495)，固定 head `0a8cece135351f9000afe5d7bdd354636b55c68a`。

`src/user_install.rs` 是该 head 的原始生产模块（仅去掉上游测试模块），没有修复。`src/lib.rs` 为外围 manifest、定义加载和内置 ID 判断提供最小 stub，测试输入均为受控合法文件。文件复制、准备、提交、Drop 清理由原始模块执行；不启动 Deno、不访问账号或正式插件目录。

```sh
cargo test --locked --manifest-path docs/history/reproductions/pr495-install-race/Cargo.toml
```

**预期结果为两项失败**，用于保留未采用补丁的证据：

- A 的 prepare 后交错执行 B 的 prepare，A commit 安装了 B 的内容。
- A Drop 清理共享 staging，B commit 因临时目录消失而失败。

测试用临时目录验证允许的操作交错；未执行完整 HTTP 并发或真实桌面安装。它不属于应用 workspace，也不表示当前主线存在此功能或故障。评估和基线日志摘要见 [预审报告](../../pull-requests/2026-11-29-pr495-install-audit.md)。
