# #244：共享存储冲突通知执行边界核查

日期：2026-12-11；基线 `a8d8e6d0`；客户端制品 Cursor 3.33.38。本轮没有复现新的服务端缺口，不修改生产代码。7 项原生执行器隔离验证、75 项服务端回归通过；真实共享存储冲突尚未验收，#244 保持部分完成。

## 当前所有权

```text
Cursor 客户端文件执行器
  → 成功 Write/Delete → 唤醒挂载同步 → 等待写入同步屏障
  → 读取待交付冲突通知 → 附加 Hook 上下文 → 确认通知
  → Exec 消息 / ShellStream HookContext
      ↓
server/src/cursor/
├── tools/codec/request.rs        # 开启客户端附加上下文交付
├── tools/codec/response.rs       # 普通结果收集；Shell 等 StreamClose 后交付尾部通知
├── tools/runtime.rs              # 同一执行 ID 的上下文与完成状态
└── tools/tool_call_result/       # 转为工具卡片和模型工具结果
      ↓
会话历史 → SQLite / 检查点 → 下一次模型请求
```

原生包中的 `mte` 包装工具执行器：普通 Shell 先产生 Exit，迭代器结束时再收集通知；后台 Shell 在 Backgrounded 前产生 HookContext。通知缓存以执行 ID 去重，并共享同一 ID 的进行中读取；这不代表重复调用不会再次执行文件工具，只验证通知不被重复取走。失败写入唤醒同步，但该包装层跳过通知读取；后续工具或用户消息仍可能携带通知，不能据此判定通知丢失。

`AgentStoreConflict` RPC 类型的存在不足以证明 BYOK 必须主动轮询。当前客户端已经在执行器内部承担同步和通知交付，服务端已开启接收并处理尾部。依据本轮证据不新增第二条轮询或猜测性定时等待。

## 验证方法与结果

[复现脚本](reproductions/issue244_conflict_wrapper.mjs)只读加载已安装的 `cursor-agent-exec/dist/main.js`，先校验 SHA-256，再提取 `dte`、`pte` 和 `mte` 到 VM。执行器、通知队列、时钟和 protobuf 类使用桩；不执行包入口，不启动应用，不接入真实存储服务。具体哈希、字符范围、逐项结果见结构化证据（原始材料仅本地保留）。

| 原生包装层用例 | 结果 |
| --- | --- |
| 写入等待同步屏障后才读通知并返回 | 通过 |
| 相同执行 ID 重放缓存通知，不再次取队列 | 通过 |
| 同一执行 ID 并发请求共享进行中的通知读取 | 通过 |
| 明确关闭通知交付时跳过读取，仍执行写入屏障 | 通过 |
| 普通 Shell 结束迭代后才读取尾部通知 | 通过 |
| 后台 Shell 先交付 HookContext，再交付 Backgrounded | 通过 |
| 写入失败唤醒同步、传播错误且不读取通知 | 通过 |

服务端现有回归：`hook_context` 9、`tool_presentation` 33、`user_hook_context` 33，共 **75 通过、0 失败、0 忽略**。包含 Shell 尾部通知进入 SQLite、下一次模型请求与检查点一次，以及连续连接接管、取消、准备失败后的输入恢复。此前实现和失败基线见[Hook 续修](2026-12-01-issue244-hook-context.md)及[交接续验](2026-12-11-issue244-interrupted-handoff.md)。

```sh
node docs/history/issues/reproductions/issue244_conflict_wrapper.mjs
cargo test --locked -p cursor-server --test hook_context --test tool_presentation --test user_hook_context --config 'profile.dev.package.sqlx-macros.strip="none"'
git diff --check
```

以上通过。本次没有生产代码改动，不重复无关全量构建与 Clippy。

## 未覆盖范围

原生函数隔离与服务端合成协议分别验证两端，尚未连接为真实 Cursor 的端到端冲突流程。没有实际挂载、并发文件冲突、远端同步、权限审批或真实供应商验收。时钟桩始终保持 pending，未覆盖同步屏障的超时分支；通知确认/释放的真实远端效果也未验证。不能把 7 项隔离用例表述为原生文件系统验收。

下一步应在可用的隔离共享存储环境制造双代理冲突，记录原生通知、Exec 关闭、下一次模型请求及断线恢复；跨代理路由和云端协调器仍另行验收。安装版 BYOK 和用户数据未操作，未推送、触发 Actions 或发布。

主表逐行计数保持 100 项：13 已完成、46 部分完成、41 未完成；另有 6 项补充记录。
