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
