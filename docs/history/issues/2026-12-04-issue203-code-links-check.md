# Issue #203：代码引用跳转证据复核

日期：2026-12-04。当前源码 `1854100a2c8df948d56a3b7888367a06ec2fffb7`，对应合并 `4900a768829dcd409c7091505176f3556a03911b`。

**原图不足以复现点击失败；本轮核对当前提示与文本输出路径，没有修改生产代码，也没有把“卡片已显示”算作跳转验收。**

[#203](https://github.com/leookun/cursor-byok/issues/203) 仍为 OPEN，正文只有一张截图。图中引用卡片已显示 C++ 文件名和行范围，说明当时客户端至少识别了某种代码引用；截图没有点击后的行为、完整引用文本、真实文件路径、工作区根目录或 Cursor 版本。两条评论分别要求更多信息、猜测可能属于 Cursor 问题，都不是根因证据。

当前默认 Agent/Ask/Plan/Debug/Multitask/Subagent 提示包含 `startLine:endLine:filepath` 引用格式。正常回答中的模型 TextDelta 经 `conversation/output.rs` 和 `output/narration.rs` 发为客户端 `TextDeltaUpdate`，此段没有新增链接或主动替换代码引用路径。该代码观察不证明供应商输出格式正确，也不证明客户端能解析路径并打开文件；自定义提示词还可能改变默认引用要求。

```text
模型文本与代码围栏
  → conversation/output.rs             # 接收文本片段
  → output/narration.rs                # 工具完成后按原顺序发送文字
  → TextDeltaUpdate                   # Cursor 文本协议
  → Cursor 引用卡片、路径解析与编辑器跳转 # 本轮未实测
```

本轮没有可复现的原始输入，因此没有为截图猜测添加路径重写、工作区扫描或提示兼容层，也没有新增只有空卡片断言的测试。需要真实复测时保留：完整代码围栏文本、文件实际路径与行范围、单根/多根/Remote SSH 环境、Cursor/BYOK 版本，以及点击后的错误或目标。应分别判断“引用路径错误”“相对路径解析错误”“客户端点击失效”，再定位到实际负责模块。

原始 Issue、评论和截图摘要见[证据](2026-12-04-issue203-code-links-evidence.json)。此项保持待真实复现，不标记修复完成。
