# 压缩提示词文件与自定义

手动 `/summarize` 和自动上下文压缩共用当前选中的提示词文件。打开 **系统设置 → 自动压缩设置**，点击 **打开文件夹** 即可看到全部提示词文件；在 **编辑** 中打开 **压缩提示词文件** 下拉框，选项就是该文件夹中的文件名，默认是 **Cursor 原版（内置）**。保存后下一次压缩生效，无需重启 BYOK。

## 统一提示词文件夹

所有可切换的提示词都平铺保存在同一个目录：

```text
~/.cursor-byok-v3/prompts/
```

- 点击 **打开文件夹** 会创建该目录；如果内置提示词文件不存在，会写入内置版本供编辑，已有文件不会被覆盖。
- 下拉框会扫描文件夹中所有非隐藏的普通文件，按文件名不区分大小写排序；**文件名就是选项名**。子目录、以 `.` 开头的隐藏文件和符号链接会被忽略；最多返回 256 个文件名。超过上限时，如果已选文件仍在目录中且符合上述条件，列表会为它保留一个位置。
- 用户可以直接往该目录放入自己写的文件（例如 `my-prompt.md`），不需要改代码。设置页重新加载、重新获得焦点、进入编辑或点击 **打开文件夹** 时会重新扫描；重启 BYOK 后同样会看到新文件。选中后记录的是文件名，保存后下一次压缩读取该文件内容。
- 这是运行 BYOK 的本机用户目录，与 Remote SSH 工作区目录无关。

首次准备文件夹时会写入以下内置提示词文件（参考主流开源 coding agent 的压缩提示词整理为无工具单次摘要格式，不是逐字源码）：

| 文件名 | 来源说明 |
| --- | --- |
| `opencode.md` | OpenCode 上下文压缩摘要模板 |
| `codex.md` | Codex CLI context compaction 提示词 |
| `claude-code.md` | Claude Code 风格检查点摘要格式（官方仓库未公开压缩源码，按公开格式整理） |
| `gemini-cli.md` | Gemini CLI compression prompt |
| `cline.md` | Cline conversation summarization |
| `crush.md` | Crush summary template |
| `aider.md` | Aider summarization prompt |
| `goose.md` | Goose compaction JSON 摘要 |
| `hermes.md` | Hermes 上下文压缩模板 |
| `qwen-code.md` | Qwen Code compression prompt |
| `dsh.md` | DSH context checkpoint |

Cursor 原版不需要文件，它是下拉框中的默认项（值为空）；内置内容位于 `server/prompt/cursor/compaction/prompt.md`。编辑时可点击 **恢复 Cursor 原版** 切换回去。

例如在 `~/.cursor-byok-v3/prompts/my-prompt.md` 中保存：

```markdown
请为 {{FAKE_MODEL_NAME}} 的后续对话总结当前工作。
保留用户目标、约束、已完成操作、关键文件、错误、验证结果和未完成事项。
明确区分已验证事实与推测，只输出摘要，不调用工具。
```

## 映射到 Cursor 的方式

Cursor 的压缩入口名称固定，但 BYOK 会在构造压缩请求时读取所选文件的文本并注入 Cursor 的 Compaction 提示词槽位，因此不需要让 Cursor 自己按固定路径读取文件，也不需要把用户文件改成固定名字。选择哪个文件，就把哪个文件作为本次压缩的提示词。

## 读取规则与优先级

1. **Cursor 模式提示词编辑器中的显式 Compaction 覆盖**优先级最高（启用自定义注入且保存了 Compaction 文档时）。
2. 否则读取下拉框中所选文件（例如 `opencode.md`）的最新内容。
3. 选中项为空，或所选文件因任何原因不可用（不存在、已删除、只有空白、无法读取、不是有效 UTF-8、是符号链接、不是普通文件、解析路径越出提示词文件夹等）时，都会记录警告并回退到内置 Cursor 原版；切换回 **Cursor 原版** 后，旧 `compaction.md` 或其他文件都不会再覆盖它。
4. `{{FAKE_MODEL_NAME}}` 替换为模型显示名，无显示名时使用模型 ID；保留原文空白。

切换文件或修改所选文件后无需重启。每次自动压缩以及每次新 Run 都会重新读取当前选中的文件和内容；自动压缩仍会追加历史数据处理说明和动态长度预算，并保持无工具摘要调用；长历史的同一次分批压缩使用同一份已读取内容。

| 文件状态 | 行为 |
| --- | --- |
| 存在且非空 | 使用文件内容；保留原文空白并替换模型名 |
| 不存在、已删除、空白 | 使用内置 Cursor 原版提示词 |
| 无法读取、不是有效 UTF-8、是符号链接、不是普通文件或解析到文件夹外 | 记录警告并使用内置 Cursor 原版提示词，不中断压缩；修正文件后下一次压缩生效 |

保存设置时只接受文件夹内的普通文件名（不允许路径分隔符、隐藏文件或 `..` 等）；读取时也会再次校验。存储使用独立的 `run_compaction_prompt_file` key。

## 旧布局迁移

桌面应用或独立 `cursor-server` 启动、以及点击 **打开文件夹** 时会 best-effort 处理旧文件（原子创建缺失的目标文件，不覆盖已存在的目标文件，源文件保留）：

- 旧目录布局 `~/.cursor-byok-v3/prompts/compaction-presets/<预设 ID>/prompt.md` 会复制到平铺的 `~/.cursor-byok-v3/prompts/<预设 ID>.md`；
- 旧全局文件 `~/.cursor-byok-v3/prompts/compaction.md` 会复制到 `~/.cursor-byok-v3/prompts/opencode.md`；
- 旧存储 key `run_compaction_prompt_preset` 在还没有 `run_compaction_prompt_file` 时映射为对应文件名（`cursor` → 默认项，`opencode` → `opencode.md` 等）。

旧 `compaction.md` 只作为迁移来源和文件夹中的一个普通文件，压缩路径默认不再直接读取它，也不会覆盖默认的 Cursor 原版；如果迁移失败（例如旧文件不是有效 UTF-8），启动流程会在日志中记录警告，修正或手动复制即可。

基础可选文件功能从 v1.2.1 起提供。自动压缩的文件来源、模型名一致性和排队消息保存补修已随 v1.2.47 发布，具体范围和验证边界见[修复记录](history/pull-requests/2026-12-03-pr343-compaction-runtime.md)。选中文件不可用时统一回退内置 Cursor 原版。真实 Cursor 和供应商仍待验收。
