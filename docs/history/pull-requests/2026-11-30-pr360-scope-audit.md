# 上游 PR #360：新 head 范围与 OAuth 回调审查

2026-11-30。固定来源 [PR #360](https://github.com/leookun/cursor-byok/pull/360) head `efffe398157e3ea4bf9e3d1a0f62ee8b6811de5f`，base `31e9f5cbc98a7d28cffcb5efbb9323cd3e143354`。当前补丁为 **462 文件、+40095/-6416、19 个提交**，OPEN、非草稿，未见 CI、reviews 或评论。此前 `8ac0729` 的 41 文件记录仅描述旧 head，不再代表本次范围。

## 结论

**不整包采用。** 完整 Git 文件清单和提交历史已读取，重点核对 OAuth 回调、Codex 轮询、插件 HTTP 连接复用与更新设置；没有宣称逐行审完全部 462 文件。GitHub diff 接口因超过 300 文件返回 406，随后从 Git 拉取精确 head 核对文件数，不能把失败接口的空文件当成完整 diff。

本次新增回归确认：候选补丁在缺少 `state` 时接受 `user_id` 与 `access_token`，且这个例外进入通用 OAuth 回调处理器，没有限制到特定插件。向等待 Grok 授权的本地回调发送合成字段，会消费该次等待的 receiver。当前 fork 在相同请求下拒绝消费，保留原来的 state 校验。

| 隔离测试 | 当前 fork `7fa85d0` | 候选 `efffe39` |
| --- | --- | --- |
| 不带 state、仅带合成 user_id/access_token 的请求不得消费 Grok 授权回调 | 通过 | 失败，receiver 被消费 |
| 两份原模块自带测试 | 通过 | 通过，包括候选主动允许缺少 state 的测试 |

整个隔离 harness 为 6 passed / 1 failed，唯一失败为新增候选契约测试。该测试使用精确源文件、真实 loopback HTTP 和合成字段；没有访问 OAuth 供应商、登录账号或修改安装应用。它证明通用回调边界被放宽，不等同于已验证真实账号被替换。

## 当前代码与候选边界

```text
server/src/plugin/
├── oauth_callback.rs  # 宿主拥有的 loopback 回调与 state 校验；保持现有实现
└── worker.rs          # 插件网络调用；候选连接复用需单独对照代理切换契约
server/plugins/build-in/
├── codex-auth/        # 候选额外重试设备授权轮询；取消与终止错误仍需专项验证
├── antigravity-auth/  # 候选目录与思考签名调整；与当前 API 2 修复分别映射
├── workbuddy-cn-auth/ # 候选新增接入，本轮未验收
├── zcode-auth/        # 候选新增接入，本轮未验收
└── zed-auth/          # 候选新增接入，不据此放宽所有插件的回调校验
apps/desktop/src-tauri/
└── tauri.conf.json    # 候选改为贡献者更新仓库并替换公钥，明确排除
```

候选还混入界面、模型价格、存储回收、版本与工作流修改。更新地址变为 `komeadanagito/cursor-byok` 且公钥变化，均未采用。下一步只抽取当前 fork 尚缺的明确需求，分别复现后按现有模块实现；没有运行整包迁移、构建或真实账号验收。

## 复跑与证据

[回归 harness](2026-11-30-pr360-scope-audit-regression.rs) 作为临时 crate 的 `src/lib.rs`；从上述两个固定提交提取 `server/src/plugin/oauth_callback.rs`，分别保存为 `src/current.rs` 和 `src/candidate.rs`。依赖为 axum 0.8、serde 1（derive）、serde_json 1、tokio 1（full）、tokio-util 0.7、tracing 0.1、thiserror 2、reqwest 0.12（无默认特性）。执行 `cargo test --offline --lib`，候选契约测试预期失败。未改生产代码，也未创建公开评论。

[结构化证据](2026-11-30-pr360-scope-audit-evidence.json)保存固定 SHA、审查范围、测试结果和日志摘要。
