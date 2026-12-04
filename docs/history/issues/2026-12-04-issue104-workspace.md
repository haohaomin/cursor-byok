# Issue #104：多项目工作区上下文

日期：2026-12-04。基线：`d3866e9b5af4172fc9deb089fc69a64e4555af79`。

**复现并修复了独立的上下文缺口：多个工作目录只显示第一个，第二个目录或实际工作目录变化也不会产生上下文更新。原报告的「Set up workspace」界面流程仍未验收。**

## 报告与边界

[上游 #104](https://github.com/leookun/cursor-byok/issues/104) 当前 OPEN，标题为「cursor3的Multi Root的Set up workspace能支持吗」，正文只有「新功能。多项目工作区」，没有评论、截图或请求追踪。不能据此推断具体失败步骤。

当前协议的 `RequestContextEnv.workspace_paths` 已支持多个目录。工具执行上下文和审批环境也保留完整列表；但 `compile/context.rs` 只取 `.first()`，导致后续目录没有进入模型的环境说明。Git 状态可能间接提到部分目录，但非 Git 工作目录仍会丢失；不能把 Git 仓库列表当作工作区根目录列表。

Cursor 3.31.15 安装包包含 `cursor-app-control` 的 `move_agent_to_root` / `move_agent_to_cloned_root`，参数允许 `rootPath` 或 `rootPaths` 数组。可见代码把多个根交给客户端 `multiRootWorkspaceFileService`，并保留子代理禁止移动、当前目录检查和取消处理。BYOK 已有动态 MCP 工具转发，不需要添加另一套创建工作区服务。

这项客户端结论仅来自静态代码，不能证明当前窗口提供这些工具，也不能证明原报告按钮与该入口完全相同。整份工作台文件的 REA 分析遇到 3072 MiB 内存限制，未完成语义分析；随后只读提取两个精确片段，并记录原文件 SHA-256、字节范围和合成类包装，完成局部语法分析。完整 UI、依赖及远程主机行为保持未知。

## 修改和数据路径

```text
Cursor RequestContextEnv
  ├─ workspace_paths：有序的完整根目录列表
  └─ process_working_directory：客户端实际工作目录，可缺省
       ↓
server/src/cursor/compile/context.rs
  → 完整目录列表与独立 cwd 进入 request-context
  → 缺省值明确标注客户端未提供，不读取 BYOK 主机目录
       ↓
既有追加式上下文 → checkpoint 保存/恢复 → 模型输入

模型调用客户端提供的 move_agent_to_root
  → 既有 MCP 编码保留 rootPaths、provider 和 tool 名
  → Cursor 执行、审批与返回结果（实机待验收）
```

删除环境说明中仅检查第一个目录的「是否 Git 仓库」行；既有全部 `git_status` 段继续保留。路径不经过服务器文件系统解析，不把 Windows 路径或远程 URI 改写为本机路径；现有结构标签转义继续生效。工作区变动通过追加新的上下文表达，不修改旧历史。

## 回归证据

基线四项失败，修复后全部通过：

- 第二、第三个根目录和独立 cwd 可见，覆盖非 Git 目录、中文/空格 Windows 路径与远程 URI。
- 仅改变第二个根：A→B→A 均追加更新；相同快照去重，检查点恢复后仍去重，旧模型历史保持结构前缀。
- 仅改变 cwd 也产生更新，不把第一个根目录当成 cwd。
- 后续根和 cwd 中的结构关闭标签不能破坏环境段。

另验证两种客户端工作区工具：保留原始联合参数 schema、两条有序路径、provider/tool 名和原生审批；未提供定义时不自行向模型添加工具。该项使用合成协议输入，不执行真实工作区移动。

53 项编译上下文、99 项关联检查及完整工作区 58 个 suite（948 passed、0 failed、50 ignored）通过；Clippy workspace/all-targets `-D warnings` 与格式检查通过。[PR #115](https://github.com/haohaomin/cursor-byok/pull/115) 已合入；最终分支、PR 和[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47257075300) 全部通过。Codex 审查 `0924c17b` 无发现，最终 `fbd24b7d` 相比该提交仅文档变化，合并文件树与最终 CI head 一致；Sourcery 最终检查成功且无行内发现。v1.2.52 已正式发布，20 项资产 SHA-256、7 份签名和三个更新清单全部下载核验，中文发布说明已回读。输入身份、静态分析限制和日志摘要见[结构化证据](2026-12-04-issue104-workspace-evidence.json)。

## 未完成

- 原生 Cursor 的「Set up workspace」界面、真实模型选择工具和实际多根目录移动未验收。
- 远程工作区实际权限、文件访问及目录切换未验收；路径保真测试不代表 SSH 端到端测试。
- 原上游 Issue 保持部分处理，不自动关闭。
