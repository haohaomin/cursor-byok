# ARM64 Linux 远端回归

## 环境

2027-01-02，在已配置的海外 12 GiB 机器 `oci-phoenix-2c12g` 上执行当前 `main` 的 Rust 服务端源码。主机为 Oracle Linux 9.8，Linux 6.12.0，2 vCPU，约 10 GiB 可用内存。Rust 为 `rustc 1.100.0`，Cargo 为 `1.100.0`。

源码仅上传到临时目录 `/home/opc/cursor-byok-arm64-20270102`，没有修改现有服务或插件。首次上传包中的 macOS `._*` 元数据被 SQLx 误识别为迁移文件，清理临时目录后重新运行。完整库测试首次运行时发现主机未安装 `git`，按测试所需安装 Oracle Linux 的 `git 2.52.1` 及其依赖。上述环境问题与产品代码无关。

## 定向回归

命令均从临时源码根目录执行，首次在 ARM64 Linux 上完成依赖编译。

| 命令 | 结果 |
| --- | --- |
| `cargo test -p cursor-server --test cursor_request_body` | 9 项通过，0 失败，用时 4.59 秒 |
| `cargo test -p cursor-server --test model_connectivity` | 18 项通过，0 失败，用时 18.02 秒 |
| `cargo test -p cursor-server --lib` | 1,088 项通过，0 失败，70 项忽略，用时 181.82 秒 |

`cursor_request_body` 覆盖请求体上限、压缩解码、分片读取和 Cursor 路由。`model_connectivity` 覆盖模型组连接超时、代理切换后的冷却隔离、Anthropic 图像历史、WebSocket 指令和备用连接重试。

全库测试包含 14 个依赖主机 `git` 的工作区快照测试。首次运行得到 1,075 项通过和 13 项环境失败，安装 `git` 后单独重跑这 14 项全部通过，随后完整重跑得到上表最终结果。

这些是本地模拟服务与合成输入的回归测试。它们补充 ARM64 Linux 的编译和运行证据，不能替代真实供应商账号、真实 Cursor 桌面客户端或 Remote Control 配对工作机的验收。
