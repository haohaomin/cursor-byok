# Issue #415：Remote SSH 技能空白的证据复核

日期：2026-12-04。源码 `1854100a2c8df948d56a3b7888367a06ec2fffb7`，对应合并 `4900a768829dcd409c7091505176f3556a03911b`。

**原帖描述的是 Customize 中点击技能后打开空白编辑器。文件和技能列表可见、模型能读取文件，不足以证明打开编辑器的 URI 与模型收到的路径一致。本轮尚未复现，不修改生产代码。**

[#415](https://github.com/leookun/cursor-byok/issues/415) 为 OPEN。三张截图分别展示已有内容的 SKILL.md、点击后只有第 1 行的空白编辑器，以及 User 分组中的技能名称和摘要。文件根路径被遮挡，未包含 URI scheme、Remote SSH authority、版本或点击日志。唯一维护者评论称技能在本机而不是服务器，但没有路径取证，因此不能直接认定本地/远程路径混淆就是根因。

## 当前职责边界

```text
Cursor 文件系统与 Customize
  ├── 扫描技能 → 显示名称与摘要 → 点击后打开文件 # 原帖失败点；本轮无真实 UI 验证
  └── Agent 请求上传技能信息
       → server/src/cursor/services/context_sync.rs # 缓存客户端上传的技能分块
       → server/src/cursor/compile/context.rs       # 合并分块、投影技能路径/摘要及显式选择的正文
       → provider 上下文 → 模型按需 Read 文件
```

当前编译器从客户端 `RequestContextSkillsPart` 合并技能信息；可供模型调用的技能投影客户端 full_path 和 description，显式选择的技能同时附带 content。它不会使用服务端 HOME/cwd 猜测另一个技能文件。该代码观察只说明上下文处理职责，不能代替客户端扫描、实际读取或设置页点击验收；也未确认原报告的技能数据究竟由哪一端提供。

复测需要在隔离 Remote SSH 工作区同时记录：列表对应技能的本地/远程实际文件、直接打开的 URI、从 Customize 点击产生的 URI、客户端上传的技能 full_path，以及点击前后文件内容。先判断是否打开不同文件、错误的远程 authority，或同一 URI 的编辑器加载失败。未取得这些证据前，不添加服务器路径改写、不搬移用户技能文件，也不将问题归咎于 Cursor 客户端。

本轮仅审查原图、正文、评论及源码，没有新增测试或真实 Remote SSH/Cursor 操作。状态保持待复现。

[结构化证据](2026-12-04-issue415-skills-ui-evidence.json)。

## 2026-12-11 当前源码边界复核

上游 Issue 仍为 OPEN，最后更新时间仍是 2026-09-07，维护者评论仍只有“SKILL 在本机上，不在服务器上”。当前 checkout 的 `apps/desktop/src` 没有 Cursor Customize/技能编辑入口；后端 `server/src/cursor/compile/context.rs` 只处理客户端发来的技能上下文，并不会响应设置页的文件打开操作。故障点属于 Cursor 内置 Customize/远程文件 URI 路径，当前仓库没有证据支持修改 BYOK 服务端来修复。

结论不变：保持未解决、未复现。需要记录技能文件的绝对路径、Remote SSH authority、Customize 点击实际打开的 URI、Cursor 版本及点击前后日志，再区分路径不一致和编辑器加载失败。未改代码、未运行测试、未触发 CI 或发布。


## 2026-12-12 当前 checkout 再核对

当前 checkout `7c2154db` 的职责边界没有变化。`apps/desktop/src` 中不存在 Customize 或技能文件编辑路由；`server/src/cursor/services/context_sync.rs` 只接收客户端技能分片，`server/src/cursor/compile/context.rs` 只把 `full_path`、描述和显式选择的正文投影进模型上下文。仓库中没有设置页打开技能文件的 URI 生成、远程 authority 解析或编辑器加载逻辑。

因此当前证据支持的最小结论是：模型能够读取技能与 Customize 点击后编辑器空白属于两条不同路径，不能用服务端技能上下文测试证明编辑器已修复。上游仍 OPEN，原图没有完整路径、URI、版本和点击日志；#415 保持未解决。没有修改生产代码、没有新增测试、没有推送、Actions 或发布。

## 2026-12-12 当前 HEAD 复核

当前 HEAD `b2ad47bc` 的 `apps/desktop/src` 仍没有 Customize 页面或技能文件编辑/打开路由。服务端技能入口仍只有客户端分片接收及模型上下文投影；Issue 当前仍 OPEN，维护者唯一回复仍是“SKILL 在本机上，不在服务器上”。这支持“空白编辑器不在当前仓库的 UI/文件打开实现范围内”，但不能确定 Cursor Remote SSH 对该技能 URI 的处理是否符合预期。

没有原技能绝对路径、Cursor 版本、Remote SSH authority、列表与 Customize 点击各自产生的 URI，也没有 Cursor 客户端日志；所以既无法复现，也无法安全地将路径改写放进 BYOK。状态仍为未解决，后续需在 Cursor 客户端侧补齐 URI/authority 对照后再决定是否有可由本仓库修复的路径。
