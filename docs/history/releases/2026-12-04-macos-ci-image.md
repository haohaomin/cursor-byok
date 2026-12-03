# macOS CI 镜像与发布环境对齐

2026-12-04（Asia/Shanghai）。[PR #109](https://github.com/haohaomin/cursor-byok/pull/109) 已合入，合并提交 `71fb1a36d4b64296bd112c1e2b7b2dc27ecc07b4`，修改仅涉及 `.github/workflows/ci.yml`。

## 原因与改动

PR #108 合入后的 [主线 CI 47149048381](https://github.com/haohaomin/cursor-byok/actions/runs/47149048381) 连续三次因 macOS 运行器未被分配而失败。macOS 作业均为零执行步骤，注解为 `The job was not acquired by Runner of type hosted even after multiple attempts`，并附 ARM 容量提示；前端、Linux 和 Windows 均通过。没有观察到该作业的编译或测试失败，自动发布按条件跳过，未创建新版本。

CI 原来使用会更新的 `macos-latest`；发布早已使用 `macos-15` 构建 ARM 包、`macos-15-intel` 构建 Intel 包。本次把 CI ARM 检查固定为 `macos-15`，使测试和发布使用同一镜像。全部 Clippy、工作区采集、源文件快照、SQLite 回收和插件生命周期检查，以及主线 CI 成功后才发布的条件均保留。

[GitHub 官方运行器说明](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)列出 `macos-15` 为标准 ARM 镜像。固定镜像并不保证容量，但本次两组新检查均实际分配到该运行器并全部通过。

## 验证与交付

- 最终源码 `21d997c6a235b981848623343752e87e3475f4e1`；合并后的文件树与该源码完全一致。
- 本地 24 项发布自动化测试、actionlint（CI 与 release 工作流）和 diff 检查通过。应用源码未变，本地未重复执行 Cargo 工作区。
- [分支 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47156747957) 和 [PR CI](https://github.com/haohaomin/cursor-byok/actions/runs/47156825708) 的前端、Linux、Windows、macOS 四项全部成功；Sourcery 最终 head 审查通过，没有行内发现。
- 使用精确 head 条件正常 squash 合并，没有绕过检查或更改分支保护。
- [新主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47159566255) 和 [自动发布](https://github.com/haohaomin/cursor-byok/actions/runs/47162222581) 全部成功；与 PR #108 一起随 [v1.2.47](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.47) 交付。20 项资产、7 份签名和三个更新清单均已核验；[发布证据](2026-12-04-v1.2.47-evidence.json)。

PR #109 本身没有更改版本、标签、签名密钥、更新源、发布工作流或正式 Cursor 安装。原上游补丁与本 fork 的应用修复状态见 [PR #343 记录](../pull-requests/2026-12-03-pr343-compaction-runtime.md)。

[结构化证据](2026-12-04-macos-ci-image-evidence.json)。
