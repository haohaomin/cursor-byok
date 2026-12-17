# #104 运行中工作区环境续修

2026-12-11，基线 `5ab620df`，隔离 worktree `codex/issue318-status`。本轮独立复现并修复运行中输入更新了模型上下文、却未更新后续工具执行环境的遗漏。此前 v1.2.52 的多根目录提示修复仍有效；本轮补丁尚未推送或发布，#104 保持部分完成。

## 原报告与复现范围

本轮通过 GitHub REST API 复核 [#104](https://github.com/leookun/cursor-byok/issues/104)：仍 OPEN，正文只有“新功能。多项目工作区”，评论数 0，更新时间 `2026-05-31T07:16:24Z`。GraphQL 首次读取返回 504，随后 REST 读取成功。原帖没有具体切换步骤，不能认定本轮缺口就是作者的实际故障。

此前已补齐模型上下文中的完整 `workspace_paths` 和独立客户端 cwd。继续检查运行中 `UserMessageAction` / `InjectContextAction` 后发现：更新入口只刷新了审批、图片目录和命令拒绝列表，`ExecContext` 的工作区、终端目录和 Plan 路径解析环境仍取初次 Run 的值。

基线三项新增行为测试全部失败，关键输出如下：

| 场景 | 预期 | 修复前实际 |
| --- | --- | --- |
| `/old` 切换到新工作区后调用 SembleSearch | 新工作区可进入客户端采集步骤 | 无原生 Exec，报当前工作区范围错误 |
| 后台 Shell 返回结果 | `terminals_folder=/new/terminals` | `terminals_folder=/old/terminals` |
| Plan cwd 从普通目录切到客户端 canvas 目录，相对路径 `draft.canvas.tsx` | 允许进入编辑前读取步骤 | 无原生 Exec，仍按旧 cwd 拒绝 |

测试通过真实 Transport、临时 SQLite、上下文编译和工具分派，但模型为 FakeProvider，客户端回包为合成协议消息。Semble / Write 只检查是否进入原生 Exec，随后取消；没有实际扫描工作区、运行 Shell 命令或改文件。Shell 测试提供后台事件和 StreamClose，检查返回模型的工具结果。

## 修改与生命周期

```text
server/
├── src/cursor/conversation/output/injection.rs   运行中输入加载完上下文后更新后续工具环境
└── tests/user_hook_context/
    ├── live.rs                                 注册新增回归模块
    └── live/
        ├── environment.rs                      工作区、终端目录与 Plan cwd 的行为回归
        └── hydration.rs                        输入延迟加载期间原轮次结束后的续跑验证
```

```text
当前 Run：环境 A → 原有模型历史
  ↓ 接受运行中用户输入，加载内联 / 分片上下文 B
更新 ConversationOutput.exec 的 workspace_paths / terminals_folder / Plan 路径解析环境
  ├─ 正在运行：取消原有执行，追加上下文 B 和用户输入 → 后续工具使用 B
  └─ 原轮次已结束：既有续跑机制携带更新后的执行上下文 → 后续工具使用 B
  ↓
原生工具回包 → 完整历史前缀保持不变 → 追加工具结果与检查点
```

更新规则：

- 提供上下文快照时，环境作为整体替换；明确空快照清除旧路径。新根目录被接受，已移除根目录被拒绝。
- 完全没有内联上下文和分片引用时保留既有环境。空分片信封会被既有加载器解析为空快照，不能当作“未携带上下文”。
- 已处于 Plan 的执行上下文重新解析客户端 OS / cwd / home；不改变当前 Run 的工具模式。
- 不从 BYOK 主机文件系统推断客户端目录，不重写既有模型历史，不改变缺少当前配置时禁用自动审批的规则。

没有新增兼容层或配置项；仅扩充既有运行中更新函数并将其重命名为 `refresh_execution_context`。

## 验证

新增三个测试，共 38 个输入组合：Shell 10 个、Semble 14 个、Plan 14 个，包含两个输入入口、内联 / 动态上下文、更新 / 清空 / 完全省略；Semble 的新第二根与第一根互不包含。所有模型请求相邻历史保持结构前缀，系统提示不变。

扩展已有延迟加载测试：原轮次先结束，随后上下文加载完成并续跑；新 Shell 请求保留最新命令拒绝列表，后台结果携带新终端目录，正常完成并追加历史。

- 修复前新增三项：0 通过、3 失败，均为行为断言失败。
- 修复后 `cargo test -p cursor-server --test user_hook_context`：37 通过、0 失败。
- `cargo test -p cursor-server`：1077 通过、0 失败、51 项既有忽略，包含库、前缀、检查点、压缩和运行中输入套件。
- `cargo clippy -p cursor-server --all-targets -- -D warnings`、`cargo fmt --all -- --check` 与 `git diff --check` 均通过。

本机 Rust 检查显式使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`；没有修改正式应用或其数据。

## 验收边界与清单

原生 Set up workspace 按钮、真实模型是否选择正确目录、远程主机访问、实际 Semble 采集和 Plan 文件编辑尚未实测。本轮证明服务端接收到新环境后的执行范围和结果目录正确，不能代替客户端 UI / 供应商验收。

重新逐行统计主表：100 行、100 个唯一 Issue，13 已完成 / 49 部分完成 / 38 未完成，另有 6 项补充。#104 保持 C / 部分完成；本轮未推送、触发 GitHub Actions 或发布。
