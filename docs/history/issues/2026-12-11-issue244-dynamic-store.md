# #244：按需挂载能力未传给模型

日期：2026-12-11；基线 `83d270df`。已复现客户端明确允许按需挂载时，BYOK 仍丢弃能力标记并限制模型只能使用已有挂载的缺口；本轮补齐协议与上下文。#244 保持部分完成，补丁未推送或发布。

## 原生契约与失败基线

只读核对本机 Cursor 3.33.38：`RequestContextEnv.agent_store_dynamic_mount_enabled` 为字段 28、optional bool。原生 `ffe` / `gfe` 根据该能力选择存储访问提示，`t2` 常量为 `/cursor/stores`。开启时，已有具体存储 ID 可以经普通文件工具访问，由客户端在首次访问时检查授权并挂载；无授权路径不存在，权限变化可能需要最多十分钟传播。关闭或缺省时，原生提示仅允许已列出的挂载。

只提取并执行原生提示纯函数，使用渲染和枚举桩，不执行安装包入口：有/无初始挂载 × 缺省/false/true 的 **6 项对照通过**。字段描述、文件 SHA-256、函数原文和各项输出见结构化证据（原始材料仅本地保留）。同一 runtime 文件的 REA 清点与堆限制见[前轮记录](2026-12-11-issue244-inherited-store.md)；这里具体结论来自标明的源码提取和纯函数对照，不声称获得完整原生调用链。

BYOK 新增两项回归独立编码 wire 字段 28。补丁前 **0 通过、2 失败**：能力 true 时模型上下文仍没有按需访问路径；仅切换能力时，上下文被错误判定为未变化。

## 实现路径

```text
protocols/cursor/                       # 客户端 wire 字段
├── agent_v1.proto                     # 活跃生成类型补环境字段 28
└── aiserver_v1.proto                  # 同名协议快照保持一致
server/src/cursor/compile/              # 环境转模型上下文
├── context.rs                        # 仅显式 true 开启能力
├── agent_stores.rs                   # 按能力生成存储访问提示
└── agent_store_tests.rs              # wire、能力切换、空/非空挂载回归
server/tests/compaction/agent_stores.rs # 连接恢复、SQLite、前缀和压缩验证
```

```text
客户端挂载能力 → request-context:* 追加消息 → 模型普通文件工具调用
                                                ↓
                                Cursor 客户端负责授权、实际挂载和文件访问
```

能力关闭或缺省时保持原有文本。开启时仅说明已提供 ID 的访问路径，不猜测 ID；继续保留现有挂载的只读约束和父代理继承关系。没有增加服务端挂载命令、自动授权或文件路径探测。能力切换沿用上下文追加及去重，不改变稳定系统提示、工具目录或已有历史。

## 验证与边界

最终相关回归 **591 项通过、0 失败、51 忽略**：服务端单元 518、checkpoint_recovery 4、compaction 51、cursor_prompt_overrides 5、prefix_stability 13。8 项挂载单元测试包含在上述数量中；另有 6 项原生纯函数对照通过，不计作 Rust 回归或真实客户端验收。

```sh
cargo test --locked -p cursor-server --lib --test cursor_prompt_overrides --test prefix_stability --test checkpoint_recovery --test compaction --config 'profile.dev.package.sqlx-macros.strip="none"'
cargo clippy --locked -p cursor-server --lib --tests --config 'profile.dev.package.sqlx-macros.strip="none"' -- -D warnings
cargo fmt --all -- --check
git diff --check
```

以上全部通过。没有重复桌面构建或无关工作区套件。

新增传输用例使用合成客户端、FakeProvider 和临时 SQLite；覆盖缺省/false 去重、开启、相同 true 去重、再关闭，在每轮重建传输注册表并恢复客户端检查点。检查模型上下文、存储中的事件数量，以及历史、系统提示和工具前缀稳定。压缩用例同时检查最新动态挂载能力与父代理继承信息保留。

没有执行真实 Cursor 按需挂载、文件读写、授权拒绝或十分钟权限传播；纯函数成功不证明这些执行路径已通过。实际挂载验收、冲突屏障及云端跨代理编排仍未完成。没有操作安装版 BYOK 或其数据，没有推送、触发 Actions 或发布。

清单主表逐行计数仍为 100 项：13 已完成、46 部分完成、41 未完成，另有 6 项补充记录。
