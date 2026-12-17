# #251、#244 子任务丢失只读配置

2026-12-16，在基于 `111231ca` 的隔离树中，延续 [#251 角色投影](2026-11-27-issue251-custom-subagent-role.md)、[#244 本地分支](2026-12-15-issue244-fork.md)和 [Ask 文件操作限制](2026-12-16-issue139-retry.md)。上游 [#251](https://github.com/leookun/cursor-byok/issues/251) 还涉及系统提示词面板，先前发布和验收记录保持不变。没有把此次独立复现认定为原帖根因。

## 客户端证据

[隔离探针](reproductions/issue251_readonly.mjs)校验本机 Cursor 3.34.8 的 Agent Host 文件摘要，在内存中调用自定义角色、内置 cursor-guide 和只读判断函数。三种自定义权限、内置角色、含允许写入路径的对照共 5 组。只读角色且没有专门允许写入的路径时选用 Ask。派发到 `SubagentArgs.readonly` 的赋值链通过静态检查。没有加载实际客户端会话。

## 问题与修复

父请求内有两个自定义角色，`Inspector` 为只读，`inspector` 使用默认权限。修复前父连接始终派发 `readonly=false`。子请求带相同的角色定义和明确的 Agent 模式，仍向客户端发送了修改源码用的读、写请求。

```text
server/src/cursor/
├── tools/runtime.rs                  # 记录当前只读角色，按原名称匹配自定义角色
├── tools/codec/request.rs            # Task 新建、分支和按 ID 恢复时传递只读标记
├── compile/run.rs                    # 子运行独立核对选中角色，落实 Ask 文件限制
└── conversation/output/injection.rs  # 运行中按已提供的角色信息更新后续操作

父对话角色配置 → Task 参数 → 客户端
子对话角色名及配置 → 运行模式与编辑限制 → 检查点和工具结果 → 父任务回执
```

完整角色列表替换现有集合，明确标为不完整的列表只补充限制。内置 cursor-guide 按已有名称映射判断。未向 Task 模型参数添加权限开关，未改动模型选择或提示词工具前缀。

## 复现与验证

[父子回放](reproductions/issue251_readonly.py)启动本地服务、临时 SQLite 和回环模型。两个连接分别提交父子请求，子请求有意再次指定 Agent。Chat 和 Responses 各 4 组，核对模型历史前缀、数据库结果及完成状态。

| 角色 | 派发只读标记 | 子检查点 | 模拟执行器的源码编辑 |
| --- | --- | --- | --- |
| Inspector | 是 | Ask | 无请求 |
| inspector | 否 | Agent | 一次读、一次写 |
| cursor-guide | 是 | Ask | 无请求 |
| generalPurpose | 否 | Agent | 一次读、一次写 |

[编译与派发测试](../../../server/src/cursor/compile/channel_tests.rs)中，两项新增回归修复前失败，修复后通过。另验不完整与完整角色列表的更换。复跑[父子选模](2026-12-15-issue346-handoff.md) 20 组、[分支和前后台](reproductions/issue244_fork.py) 4 组通过。Rust 全工作区 64 个目标共 1,554 项通过，逐名保留前轮 1,551 项。严格 Clippy、格式及三个无用例文档目标通过。

此处验证的是已声明的角色和直接文件工具。没有按名称猜测未声明的自定义权限，也未验证远程运行、真实客户端派发、Shell 或外部 MCP 的副作用。未提交或发布。
