# #251、#244 自定义角色重启和旧输入重传

同一会话选择只读 Inspector，先带角色目录启动，重启后仍选择 Inspector 并显式要求 Agent。修复前，第二条消息没有目录或明确说明目录不完整时，带检查点和仅使用本地历史四组都出现了读写请求。普通 Resume 继承 Ask，原本就没有派发写入。全部使用临时 SQLite 与合成客户端，不接触真实用户文件。

```text
server/src/
├── model/message.rs                         # 用结构化字段保存角色名、说明、只读状态和选中角色正文
├── store/input_anchors.rs                   # 在同一输入的多个版本中按检查点分支选择，穿过摘要存档
└── cursor/
    ├── compile/subagents.rs                 # 合并部分目录，完整目录可更改或删除权限
    ├── compile/run.rs                       # 新运行从所选历史取角色，重传还核对该输入本身
    ├── compile/break_messages.rs            # 角色随上下文确定事件身份和去重
    ├── compile/context_projection.rs        # 保存当前运行最新的角色列表
    ├── conversation/output/injection.rs     # 运行中追问应用同一目录规则
    └── checkpoint/recovery.rs               # 导入旧分支时核对同会话、同消息 ID 和相同正文
```

角色权限来自客户端的结构化声明。服务不解析模型文字来恢复权限，不向模型或客户端的消息正文附加内部字段。只保留选中角色的提示词，未选中的角色仍只提供目录信息和派发限制。省略整个快照时沿用已有角色，显式不完整的目录可以增加限制，完整替换或清空可以解除限制。未改数据库表结构，已丢失的历史声明无法从旧文字还原。

## 两处重传边界

1. 同一消息 ID 的输入定位到该回合之前，首个角色声明还未出现。在首个修复版本上复现，三组重传仍然得到可写 Agent。改为核对原输入提交时一起保存的目录。ID 可含冒号、百分号、下划线。
2. 同一 ID 先可写再明确改成只读，随后手动压缩。只搜索压缩后消息时错误选到第一版，重传从 Ask 变成 Agent。现在优先沿选中分支的执行历史定位，未提供版本线索时以首次提交为准。完整目录仍可主动更新权限。

## 证据

- [重启后跨连接回放](reproductions/issue251_restart.py) 34 组，包括角色大小写、内置角色、完整替换、空列表、部分更新、旧分支消息导入、显式模式与同 ID 重试。逐组检查模型历史、执行请求与本地工具结果。
- [两版权限与摘要](reproductions/issue251_retry_compaction.py) 8 组，覆盖 Chat、Responses，允许和收回写入，客户端或本地检查点，重传后切回原分支。两边都重现各自原始模型请求。
- 另复跑[运行中追问](reproductions/issue244_live_role.py) 8 组、[父子角色](reproductions/issue251_readonly.py) 8 组、[子代理身份](reproductions/issue477_identity.py) 10 组、[模式重传](reproductions/issue139_retry.py) 10 组、[本地分支](reproductions/issue244_fork.py) 4 组。总计 82 组通过。
- [准入和角色](../../../server/tests/subagent_admission/custom_roles.rs)专项所在目标共 23 项通过。4 个新增回归均先确认失败。工作区 64 个目标 1,625 项全过，无删除或忽略，格式、严格 Clippy 及文档测试通过。

[上一轮只读派发](2026-12-16-issue251-readonly.md)、[追问角色](2026-12-17-issue244-live-role.md)的验收范围仍适用。仅验证服务端文件工具与模拟连接，未覆盖真实客户端、真实模型、远程 Bash 及第三方工具的副作用。未提交、发布或改变上游状态。
