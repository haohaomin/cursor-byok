# PR #483：CodeBuddy 轮换凭据与后台签到审查

2026-11-30。来源：[czpGhost 的上游 PR #483](https://github.com/leookun/cursor-byok/pull/483)，固定 head `122a4b3071b8c90c82985df46e55433c21b56845`，35 文件、+5072/-211。上游仍 open、非 draft、未见 CI；已读取正文、完整 diff、review 与六条行内评论。旧 review 绑定 `c0f89f8b`，不直接当作当前缺陷。fork 基线为 `7314a97c`（v1.2.27）。

## 本轮结论

**不原样采用，CodeBuddy 尚未加入生产插件。** 原有 25 项插件隔离测试和 `deno check main.ts` 通过，但补充三项失败回归发现：先轮换令牌，再请求签到状态、模型目录或聊天；后一个请求返回 HTTP 503 时，新凭据没有返回给宿主保存。

原插件是 API 1，当前 fork 明确要求 API 2，整份补丁也无法直接应用。后续应复用当前凭据准备生命周期，再独立实现可按账号控制的签到功能，不能把这份旧宿主调度整体移植进来。

## 已执行的失败复现

从固定 head 提取原插件与它使用的 SDK，使用合成账号和响应；Deno 未授予网络、文件读取或环境权限，没有访问真实服务。

```text
宿主持有旧凭据
  → 插件刷新接口成功，返回新 access/refresh token
  → 同一次插件调用继续请求业务接口，收到 503
  → 签到 / 模型目录：抛出异常，没有 patch
    聊天：返回 request-error，没有 patch
  → 宿主没有收到新凭据，原记录仍是旧值
```

| 操作 | 原补丁的观察结果 | 新增断言 |
| --- | --- | --- |
| 每日签到状态 | 刷新成功后抛出 `CodeBuddy check-in status failed (HTTP 503)` | 轮换凭据应可保存，失败 |
| 模型目录 | 刷新成功后抛出 `CodeBuddy model discovery failed (HTTP 503)` | 轮换凭据应可保存，失败 |
| 聊天请求 | 返回 `request-error / HTTP 503: temporarily unavailable`，没有 patch | 轮换凭据应可保存，失败 |

原测试 **25 passed / 0 failed**；新增契约测试 **0 passed / 3 failed**。三个用例均确认刷新请求先发生、业务请求其次，并验证刷新请求保留 `sensitive: true`。这是插件返回契约的隔离测试，没有运行上游 Rust 宿主；真实服务是否立即作废旧 refresh token 未验证，因此只能确认丢失新凭据，不能声称已复现真实账号被登出。

源码断点为 `checkin.ts` 的状态查询错误、`models.ts` 的目录请求异常，以及 [provider.ts:231](https://github.com/leookun/cursor-byok/blob/122a4b3071b8c90c82985df46e55433c21b56845/server/plugins/build-in/codebuddy-cn-auth/provider.ts#L231) 的无 patch 错误返回。原补丁的配额刷新已有成功保存轮换令牌的用例，但它没有覆盖这三个操作。

## 宿主静态审查边界

以下是固定 head 的代码检查，尚未运行宿主并发/重启测试：

- [`state.rs:552`](https://github.com/leookun/cursor-byok/blob/122a4b3071b8c90c82985df46e55433c21b56845/server/src/plugin/state.rs#L552) 的每日状态键只有资源类型和 action ID，外层按插件隔离，没有账号 ID。同类型首批账号完成后，当天新加入的账号会共用已有日期判断；这不满足正文声称的逐账号每日记录。
- [`registry.rs:1266`](https://github.com/leookun/cursor-byok/blob/122a4b3071b8c90c82985df46e55433c21b56845/server/src/plugin/registry.rs#L1266) 在整个账号循环后记录完成时刻，即使存在失败。`is_due` 只比较日期，不区分失败；当日重启不能通过这个判断重新尝试失败项。跨午夜时起始日与记录日也没有分开。
- [`registry.rs:1539`](https://github.com/leookun/cursor-byok/blob/122a4b3071b8c90c82985df46e55433c21b56845/server/src/plugin/registry.rs#L1539) 的模型目录网络操作发生在 mutation gate 之外，返回后仅在应用 patch 时加锁；它没有保证读取账号、刷新、网络请求和保存这一整体过程使用同一账号锁。没有把静态风险写成已复现的 token 回滚。

旧 review 中“空 2xx 签到成功”“订阅用量大于自身总量”“SDK 错误类型导入”已有修订；本次原测试与类型检查通过，不沿用这些旧结论。Origin 检查只能约束携带的请求头，不能证明请求来自唯一桌面进程，未按正文将其视为本地进程认证。

## 当前可复用的结构与后续范围

```text
server/
├── src/plugin/manifest.rs        # 当前插件 API 2 的严格版本入口
├── src/plugin/registry.rs        # 已有 prepare_resource；先持久化轮换凭据，再继续调用
├── src/plugin/state.rs           # 条件更新账号快照，保护并发替换与失败保存
├── src/plugin/sdk/resource.ts    # 资源 prepare 契约
└── plugins/build-in/
    ├── codex-auth/main.ts        # 已使用 prepare 的现有插件
    ├── grok-auth/main.ts         # 已使用 prepare 的现有插件
    └── antigravity-auth/main.ts  # 已使用 prepare 的现有插件
```

后续新增 CodeBuddy 应先接入现有 prepare、模型目录和调用契约，验证刷新后失败/取消仍保存凭据。后台签到另做按账号日期、失败重试、取消、重启及并发删除的行为测试，再做界面和真实账号验收。本轮没有改动生产代码，也没有安装、登录或发起真实签到/聊天。

## 复跑材料

将[审查测试](2026-11-30-pr483-credential-failure-test.ts)复制到固定 head 的 `server/plugins/build-in/codebuddy-cn-auth/credential_failure_test.ts`，在该目录运行：

```sh
deno check main.ts
deno test --no-check codebuddy_test.ts
deno test --no-check credential_failure_test.ts
```

最后一条在此上游 head **预期失败三项**，作为补修前的判别回归；它是审查材料，不属于 fork 的生产测试套件。[结构化证据](2026-11-30-pr483-credential-failure-evidence.json)。
