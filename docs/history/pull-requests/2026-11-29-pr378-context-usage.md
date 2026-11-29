# PR #378 / Issue #373：压缩恢复时错误复用旧用量

2026-11-29，接续 [检查点发布修复](2026-11-29-pr378-checkpoint-publication.md)。来源为上游 PR #378，固定 head `1b29c79f1baac8295141f7e96e429b803980d2a1`；原补丁不直接合并，本次在当前 Rust 模块中独立实现。

## 失败证据

在 `e124492` 上加入真实 `CallRecorder` 包装的 FakeProvider，使用临时 SQLite 保存每次调用及用量。第一轮报告 95,000 input tokens，触发 100,000 窗口的预检压缩；摘要调用报告 90,000，后续正常模型立即返回 401、没有新的用量。

旧代码从 `llm_calls` 取最近一条非空用量，只检验消息条数。下一次 Resume 和新用户 Start 都会把摘要调用的 90,000 tokens 用在已缩短的历史上，重复启动压缩。两项基线断言均得到 `summary_started = 1`，预期为 0。基线日志：`/tmp/compaction-usage-baseline.log`。

这也说明以前未保存调用统计的 FakeProvider 回归不足以覆盖此问题；“跨 Run 只要消息条数不减少就能复用用量”不是有效条件。

## 修复结构

```text
server/
├── migrations/0014_add_conversation_context_usage.sql  # 新增每个会话的最近有效用量记录
├── src/model/context_usage.rs                         # 请求前缀指纹与用量类型
├── src/store/context_usage.rs                         # 用量记录读取、更新及约束测试
├── src/store/llm_calls.rs                             # 只保留调用统计，删除运行层取用量的旧查询
├── src/run/engine.rs                                  # 记录普通模型调用的用量及对应输入
├── src/run/compaction.rs                              # 匹配前缀后复用用量，否则重新估算
└── tests/compaction/usage_anchor.rs                    # 真实统计记录、恢复、清理及模型切换回归
```

```text
当前 Run：加载持久化历史 → 计算模型/提示词/角色/内容指纹
  → 普通模型调用 → 收到用量 → 保存数值、消息条数、指纹
  → 后续工具轮：仅在原消息前缀未变时复用该数值，再估算新增部分

自动/手动压缩：摘要调用用量仅用于统计，不替换运行层记录
  → 历史替换 → 新历史指纹不匹配旧用量 → 完整重估

新 Run / 数据库重开：加载会话用量
  → 模型、提示词与消息前缀完全匹配：继续复用
  → 换模型、提示词变化、压缩或历史分支变化：完整重估
```

Cursor 检查点恢复时可能重分配本地 message ID，因此指纹不包含该 ID，仍包含完整角色和消息内容。不会修改旧 provider 历史或请求缓存键。

新表与可清理的调用统计分离，关闭详细日志或清空统计不影响正确的运行层估算。升级不从旧统计中猜测请求来源，也不增加旧查询兜底；未测量的新历史仍沿用已有内容估算。新迁移保留已应用的迁移及原会话。

## 验证

- 两项原始失败回归已转绿，验证 Resume/Start 均保留一个摘要、不额外调用模型，恢复请求保持失败请求的结构前缀。
- 补充关闭/重开临时 SQLite、清空统计后有效高用量仍触发预检、切换模型不复用另一模型用量。
- 单元测试验证同条数不同历史、角色、提示词、模型均使旧记录失效；本地 ID 变化仍允许复用。
- 新表覆盖更新、重新连接、不同会话、外键、非负计数和指纹长度；从迁移 13 升级保留旧会话且不虚构历史记录。
- 原有“供应商拒绝后压缩”夹具把初始报告用量调整为低于阈值，保持测试进入拒绝恢复路径；不再依赖 FakeProvider 没有写统计而绕过预检。
- 最终工作区：50 个 suite，746 通过、0 失败、14 忽略；compaction 27、prefix_stability 13、checkpoint_recovery 4 项通过。工作区 Clippy 全目标 `-D warnings`、格式及 diff 检查通过。
- 代码提交 `38bcca024c2319d4682ef03565a143aa6efc30c6`；[结构化证据](2026-11-29-pr378-context-usage-evidence.json)。最终 head `5c53793aa828b3944a9a6c66fd6ad0d3e1fd14b7` 的分支/PR 跨平台 CI 全部通过，Codex 自动审查无发现；Sourcery 因配额跳过。[PR #72](https://github.com/haohaomin/cursor-byok/pull/72) 已合入 main（`72901805137e737cc751c610fff90f90bd048879`），主线 CI 全部通过，v1.2.20 已发布并完成 20 项资产、7 份签名与三个更新清单核验。

中间定向运行期间集成了已合并的 #70，其已编译的旧 Plan 工具名单与新运行时提示文件不一致，产生一项 `prefix_stability` 失败；该运行不作为最终证据。之后在固定集成基线上重新编译并执行完整工作区。

边界：这是 FakeProvider、真实 CallRecorder、协议往返和临时 SQLite 验证，不是真实 Cursor UI/供应商验收或操作系统进程重启。普通模型输出预算仍是独立待核对项；未运行 #155 的 20 分钟任务，未操作正式 Cursor 安装。
