# PR #466：Google 限流时长与端点重试

日期：2026-11-29。来源 [上游 PR #466](https://github.com/leookun/cursor-byok/pull/466)，head `1cfcf4a994f357f27426387344efc0c795dcc6dd`。账号启停已由 [本 fork PR #75](https://github.com/haohaomin/cursor-byok/pull/75) 合入（`efa6ce2425c08ce465b7011ae3f21802c0e4933e`），本记录处理独立的限流行为。

## 已复现

1. `google.rpc.RetryInfo.retryDelay = "54.125s"` 被当成默认 60 秒。
2. `quota will reset after 4h54m36s` 和 `retry in 2m30s` 均被当成默认 60 秒。
3. 同时出现 `retry_after: 54` 和更晚的配额重置提示，只使用 54 秒。
4. 提供方收到 HTTP 429 后仍立即请求另外两个端点；最后一个错误可以替换第一个错误的冷却信息。

前四个时长测试基线为 0 passed / 4 failed，日志 `/tmp/pr466-quota-retry-baseline.log`。HTTP 429 调用链基线期待一次、实际三次，日志 `/tmp/pr466-google-http-baseline.log`。均为隔离的插件网络响应，不代表 Google 实际账号配额。

## 修复结构

```text
server/plugins/build-in/antigravity-auth/
├── quota_retry.ts       # 解析 RetryInfo/文本时长，计算不会提前的冷却截止时间
├── resources.ts         # 将截止时间写入账号状态，保留凭据和已有配额
├── provider.ts          # 限流/认证/请求错误立即交还宿主，临时端点故障才继续
├── quota_retry_test.ts  # 格式、单位、冲突提示、非法值和旧冷却回归
├── provider_test.ts     # HTTP 响应到资源状态的真实插件调用链（网络为 fixture）
└── plugin.json          # 内置 Google 插件升级为 0.1.11
```

解析结构化 Google RetryInfo 和错误消息中的秒、毫秒、分、小时、天及复合时长。采用向上取整，多个提示使用更晚时间；保留尚未结束的已有冷却。未知提示保留现有 60 秒默认值，过短的有效提示保留 5 秒最低冷却。移除“数字够大就是毫秒时间戳”的猜测，明确把 `retry_after` 当作秒数。

[Google RetryInfo 协议](https://github.com/googleapis/googleapis/blob/master/google/rpc/error_details.proto) 要求重试间隔至少达到给定 duration。这里验证的是该协议形状；复合时长文本来自上游 PR 提议的错误格式，未宣称真实 Google 账号复现。

HTTP 429 和包含配额错误的 503 不再继续端点循环；401/403 交由已有宿主凭据恢复路径，其他终止性 HTTP 错误直接返回。普通 502/503/504/404 和尚未产生输出的网络故障保留既有端点切换；已输出内容后仍禁止重放。

## 内置打包复核

PR #76 审查发现新模块未加入 `server/src/plugin/builtin.rs` 的内置文件清单。开发环境直接读取源码会掩盖此问题，正式安装目录缺少 `quota_retry.ts` 时 Google 插件无法加载。先新增仅从安装目录加载三个插件的 Deno Worker 回归，基线只加载 2/3 个插件；加入打包清单后，新安装与旧版本升级两种路径均加载 3/3 个插件。基线日志 `/tmp/pr466-google-bundle-baseline.log`。

## 验证与边界

- Google 插件类型检查通过，26 项 Deno 测试通过。最后复核补齐句末标点回归，修正带句号的时长被忽略；补修后 26 项 Deno 与 53 项宿主测试通过（含随后补入的安装/升级加载回归）。
- 测试包含 429 RetryInfo、带配额信息的 503、400、401 和普通临时 503 的下一端点成功对照。
- 合入账号启停主线后，宿主插件测试含 Deno Worker：53 passed / 0 failed / 0 ignored；工作区全目标 Clippy、格式与 diff 检查通过。本续修没有把上一轮 768 项工作区测试重复记为新的完整测试。
- 实现提交 `a1cfeca`，并已整合账号启停主线，独立分支 `codex/google-quota-retry-delay` 已推送并创建 [PR #76](https://github.com/haohaomin/cursor-byok/pull/76)；最终 head `bff92ac` 分支/PR CI 全部通过，Codex 复审无发现，打包问题线程已解决；已合入 main（`5458edddb73d22720450b11b1b367a8965d61840`），主线 CI 与 v1.2.23 发布成功，全部 20 项资产、7 份签名和三个更新清单核验通过；[发布证据](../2026-11-29-v1.2.23-release-evidence.json)。
- 主线 Linux CI 的工作区测试为 47 个 suite、766 passed / 0 failed / 17 ignored；独立插件生命周期组 Linux/macOS 各 53、Windows 54 项通过，平台差异和重叠不累计为单一总数。
- 未连接 Google OAuth 真实账号；未宣称后台自动恢复、模型实际生成或客户端 UI 验收。
- #466 的 5 小时/每周配额桶仍待单独核对和实现，整个上游 PR 尚未完成。

[结构化证据](2026-11-29-pr466-google-retry-evidence.json)。
