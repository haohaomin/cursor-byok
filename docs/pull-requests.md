# PR 审查清单

## 本仓库已合并的修复

2027-01-01 核对三个以 `main` 为目标的草稿 PR，检查了提交、差异、评论、评审和 CI。相关修复已整理为[本仓库 PR #640](https://github.com/haohaomin/cursor-byok/pull/640)，并于同日合并到 `main`（`ae5b6d2f158d659d7312e59328f9b75449aaae9a`）。本次合并不触发版本发布或安装包构建。对应问题见[本仓库开放问题](issues.md#本仓库开放问题)。

| PR 与审查提交 | 采用方式与风险 | 回归与验收边界 |
| --- | --- | --- |
| [#639](https://github.com/haohaomin/cursor-byok/pull/639) · [`7062d390`](https://github.com/haohaomin/cursor-byok/commit/7062d3902734d0141f47a18b22a4446dbfccec77) | 原补丁加 [登录边界补强](history/issues/2027-01-01-issue632-fix.md)。中风险，涉及 [#632](https://github.com/haohaomin/cursor-byok/issues/632) 设备授权轮询。[Codex 插件](../server/plugins/build-in/codex-auth/oauth.ts)精确识别 `deviceauth_authorization_pending`，并读取供应商的 `expires_at`，相似的未知错误仍终止轮询。内置版本升至 0.1.17。 | 旧版将等待判为失败，修后 Codex 79 项授权与协议测试通过，五个内置插件共 281 项 Deno 测试通过。独立服务端在临时目录依次安装 0.1.16、升级至 0.1.17、重启并保留同版文件。5 项 CI 均通过。Windows 10 真实账号授权和模型列表待验。 |
| [#638](https://github.com/haohaomin/cursor-byok/pull/638) · [`eb063e08`](https://github.com/haohaomin/cursor-byok/commit/eb063e08f0f696a93011709cc741d4ccba77a685) | 原补丁，另补[浏览器回归](../apps/desktop/tests/browser/plugin-oauth-poll-recovery.check.js)。低风险，降低[插件登录卡片](../apps/desktop/src/features/plugins/PluginResourcePanels.module.scss)普通说明选择器的优先级，仅改变状态颜色。 | 5 项 CI 通过。Chrome 深浅两种主题下，修改前错误和成功文字都显示为说明色，修改后 6 项颜色检查通过，字号均为 13 px。错误由模拟请求触发，成功使用同一张卡片上附加的测试节点。另测 5 种轮询结果及两种重新打开授权页的流程，均用模拟授权。 |
| [#636](https://github.com/haohaomin/cursor-byok/pull/636) · [`3b9ede7a`](https://github.com/haohaomin/cursor-byok/commit/3b9ede7a393f421f91a7f3ffbce690d1e89c67df) | 原补丁加 rustfmt。低风险，涉及 [#634](https://github.com/haohaomin/cursor-byok/issues/634) 新日志。[文件格式器](../apps/desktop/src-tauri/src/startup/log_fields.rs)单独缓存字段，保留控制台配色，旧文件不变。 | 独立工程中旧配置 4 项失败，修后默认环境和设置 `NO_COLOR` 各 5 项通过。每次向滚动文件写入 1,000 条，字段无重复或颜色码。Windows 便携版待验。 |

#636 的 CI 有 3 项通过。Linux Rust 检查指出新文件有两处格式差异，已在本地修正。Windows 的 `structured_stream_error_keeps_reported_usage_on_plugin_failure` 在 `registry.reset()` 遇到文件占用（OS error 32）。[独立分支复测](history/issues/2026-12-31-issue633-637-check.md#pr-636-的-windows-检查)用短暂占用文件复现了 3 次。加上 `3dd8b49f` 的处理后，原用例的 9 组对照和 2 项专项回归通过。原 CI 未记录占用来源。

本地另采用该[目录清理修复](../server/src/plugin/installation.rs)。只在 Windows 遇到错误 32 时每 100 毫秒重试，单个目录最多重试 20 次。持续占用仍返回错误。macOS ARM64 上桌面启动与日志 7 项、前端 424 项、两套类型检查、生产构建和 Tauri 调试构建均通过。

Windows 在本次独立构建目录使用 860 份输入，源码包 SHA-256 以 `43d2c3e3244c` 开头。7 项启动与日志、6 项插件重置、10 项会话清理、6 项插件流式测试全部通过。实际按日轮转日志的字段各出现一次，不含颜色码。重置覆盖短暂占用与持续占用，Deno 2.9.6 下原 CI 失败用例也通过。未替换用户客户端，未运行便携安装包。后续 SDK 格式化只给箭头函数的参数加了括号。

## 2026-12-30 本仓库合并

[本仓库](https://github.com/haohaomin/cursor-byok)的 **160 个 PR**（#471–#631，不含 #596）分 17 组合入，保留 178 个原始提交。合并基线为 v1.2.71（`7ac0413f`）及其后的 [85 个本地提交](https://github.com/haohaomin/cursor-byok/compare/7ac0413f...225b65bb)。这些提交覆盖服务端恢复、子任务交接、工具输入、Windows 路径和索引等问题。[上游 Issue 验收](issues.md#本轮修复与验证)与[归档上游的 41 个 PR](#上游-pr-当前结论)单独记录。版本和安装包见 [GitHub Releases](https://github.com/haohaomin/cursor-byok/releases)。

审查时均以本仓库 `main` 为目标，无草稿或关联 Issue。逐项核对了提交、差异、评论、评审和检查结果。144 个 PR 的原始检查通过，另 16 个有任务失败或取消。#597、#614、#620、#621、#623、#627、#629–#631 的 Rust 格式已统一。#613、#615–#619、#625、#631 的 macOS 任务被取消。#623 另有一次 Windows 插件测试超时，同一用例在本次 Windows 环境单独重跑 3 次均通过。

### 组合修复与验证

- **渠道保存**　合并 #476 和 #518 后，如果写入成功而目录刷新失败，旧目录会锁住后续保存，甚至将渠道名称改回旧值。[修复](https://github.com/haohaomin/cursor-byok/commit/aa5d397186b0155c269256fd95591429341624fc)让编辑器只接受回执之后成功读取的目录。新建后再次保存使用返回的 ID，其他窗口随后改名仍会阻止覆盖。[保存回归](../apps/desktop/tests/browser/channel-pending-receipt.check.js)从 8/11 到 11/11，[远端变更回归](../apps/desktop/tests/browser/channel-unsaved-remote-rebase.check.js)同时通过。
- **模型与插件**　54 个路径涉及多个 PR。合并时同时核对模型移动的来源和目的地，区分同名资源组、替换后的账号和已失效的授权入口。导入预览、批量确认及迟到的回执都必须对应当前对象。
- **日期与计价**　极端日期超出可显示范围时单独提示，不改变相邻时间段的年份显示。极端费率下修正了明细可能溢出而总额仍可表示的问题。浏览器[回归脚本](https://github.com/haohaomin/cursor-byok/commit/508f4f40)还修正了失败请求的读取方式，并在断言前等待原生失焦和滚动结束。

- **Windows**　Rust 工作区 77 个测试目标共 2,294 项通过，默认跳过 69 项。另跑服务端 65 项和检索耗时用例 4 项，均通过。插件生命周期套件单线程 135 项通过，与上述测试有重叠。五个内置插件的 Deno 离线测试共 273 项通过。工作区 Clippy、桌面生产构建和 Tauri 调试构建通过。
- **跨系统联调**　在 Windows 编译 macOS ARM64 服务端与测试，两端各通过 104 项 `user_hook_context` 测试。用打包的前端、临时服务和独立 SQLite 库测试渠道保存。模拟 CA 就绪及两次目录读取失败，实际发出一次新建、三次更新。重启后只有一个渠道，最后一次修改仍在，数据库检查通过。对 #627 用 720 条模拟调用比较新旧服务端，80 个查询返回的 21,568 个时间段及总量与独立计算一致。
- **桌面端与脚本**　两套 TypeScript 检查通过。前端测试在 macOS 上 424 项通过，Windows 上 423 项通过。该主机无法单独切换子进程的默认区域，跳过的英语与捷克语排序对照在 macOS 上通过。四种语言各 758 条。Rust 格式、存储报告测试及 45 项发布脚本测试通过。
- **浏览器**　用隔离的 Chromium 和 Chrome 执行 [160 份检查脚本](../apps/desktop/tests/browser/)，其中导出分网页和桌面两种路径，共 161 组通过。另测 #617 的 32 组窗口尺寸与语言组合，以及 #607、#608 的独立滚动用例。用模拟接口与账号验证，不涉及真实供应商授权、读屏语音或原帖中的远程窗口。耗时用例仅验证调试构建能完成，不据此推断正式包的性能。

### 逐项审查与合并提交

展开各组可查看 PR、审查时的最后提交和核对内容。高风险涉及写入、删除、授权或并发覆盖，中风险涉及交互、计算与结果顺序，低风险主要涉及展示和文档。

<details>
<summary>文档与存储统计 · 5 项 · ac4b51ce</summary>

[合并提交 ac4b51ce](https://github.com/haohaomin/cursor-byok/commit/ac4b51ce79b5f426941386e52009f89da8b4e3d1)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#584](https://github.com/haohaomin/cursor-byok/pull/584) | `6b855a91` | 低 | 校正文档中跟随系统语言的俄语选项。 |
| [#588](https://github.com/haohaomin/cursor-byok/pull/588) | `857ea9a6` | 低 | 标明历史维护记录的核验时间。 |
| [#589](https://github.com/haohaomin/cursor-byok/pull/589) | `510f8ec2` | 低 | 存储统计报告中的多行表名保持单行显示。 |
| [#612](https://github.com/haohaomin/cursor-byok/pull/612) | `2b05126c` | 低 | 说明恢复默认文档后仍需保存。 |
| [#613](https://github.com/haohaomin/cursor-byok/pull/613) | `61eeaace` | 低 | 指南建议使用 Node.js 22 LTS 的最新补丁版本。 |

</details>

<details>
<summary>检索评测与耗时报告 · 8 项 · b94bb9b3</summary>

[合并提交 b94bb9b3](https://github.com/haohaomin/cursor-byok/commit/b94bb9b35650b17e0ceff44539d2a081fcc19326)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#587](https://github.com/haohaomin/cursor-byok/pull/587) | `2c7d0eea` | 中 | 核对每条基准查询的耗时样本数与配置次数是否一致。 |
| [#591](https://github.com/haohaomin/cursor-byok/pull/591) | `3e79f8d2` | 中 | 将基准质量报告的统计范围限制为前十项。 |
| [#593](https://github.com/haohaomin/cursor-byok/pull/593) | `58b2fce2` | 中 | 转换精度边界上的比率仍按包含等号的条件判断。 |
| [#594](https://github.com/haohaomin/cursor-byok/pull/594) | `1111f76c` | 低 | 在 Markdown 明细中保留原文标点。 |
| [#595](https://github.com/haohaomin/cursor-byok/pull/595) | `e2726738` | 低 | 表格标签保留普通标点，同时处理表格分隔符。 |
| [#597](https://github.com/haohaomin/cursor-byok/pull/597) | `bb988198` | 低 | 将含换行的数据集名称显示为单行标题。 |
| [#598](https://github.com/haohaomin/cursor-byok/pull/598) | `62ba9e67` | 低 | 文档说明首次命中指标及耗时样本的统计口径。 |
| [#628](https://github.com/haohaomin/cursor-byok/pull/628) | `50744979` | 中 | 在报告汇总前拒绝无效耗时样本。 |

</details>

<details>
<summary>语法解析与按行分块 · 4 项 · 9f6a0d70</summary>

[合并提交 9f6a0d70](https://github.com/haohaomin/cursor-byok/commit/9f6a0d703a410b4aa04f404dc67984d36f908261)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#590](https://github.com/haohaomin/cursor-byok/pull/590) | `8ad24bb2` | 中 | TSX 文件由支持 JSX 的解析器分块。 |
| [#629](https://github.com/haohaomin/cursor-byok/pull/629) | `933d89a6` | 中 | 逐个处理语法树子节点边界，省去中间数组。 |
| [#630](https://github.com/haohaomin/cursor-byok/pull/630) | `3283a2b2` | 中 | 分块时保留普通 Rust 注释的完整文本。 |
| [#631](https://github.com/haohaomin/cursor-byok/pull/631) | `2e9000bd` | 中 | 按行分块时逐个传入行边界，保留原合并规则。 |

</details>

<details>
<summary>符号识别、检索与排序 · 12 项 · 3ef2678a</summary>

[合并提交 3ef2678a](https://github.com/haohaomin/cursor-byok/commit/3ef2678a46d416ebaa90881761ef41024bd32028)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#585](https://github.com/haohaomin/cursor-byok/pull/585) | `d08499f3` | 中 | 特殊文件名的排序权重不随所在目录深度变化。 |
| [#586](https://github.com/haohaomin/cursor-byok/pull/586) | `5cc77715` | 中 | 同一推断证据只保留一次，并保持原有分数顺序。 |
| [#592](https://github.com/haohaomin/cursor-byok/pull/592) | `6a36673b` | 中 | 扩大离线量化分数累加时的数值范围。 |
| [#599](https://github.com/haohaomin/cursor-byok/pull/599) | `8bf9a8f2` | 中 | 请求少量结果时限制候选排序工作量。 |
| [#603](https://github.com/haohaomin/cursor-byok/pull/603) | `f42b5c40` | 中 | BM25 按结果数限制排序范围，保留原有分数和顺序。 |
| [#606](https://github.com/haohaomin/cursor-byok/pull/606) | `819a805d` | 中 | 减少 BM25 对同一文档累加器的重复查找。 |
| [#609](https://github.com/haohaomin/cursor-byok/pull/609) | `a2311e5a` | 中 | 将 TypeScript 的 `declare function` 识别为声明。 |
| [#611](https://github.com/haohaomin/cursor-byok/pull/611) | `4d20f1f5` | 中 | 截断的 ASCII 标识符不能作为完整符号命中。 |
| [#614](https://github.com/haohaomin/cursor-byok/pull/614) | `6205bd2d` | 中 | 识别含接收者的具名 Go 方法定义。 |
| [#620](https://github.com/haohaomin/cursor-byok/pull/620) | `d74d4561` | 中 | 合并按文件统计的重排数据，保留最佳候选和分数次序。 |
| [#621](https://github.com/haohaomin/cursor-byok/pull/621) | `a76355d2` | 中 | TypeScript 块注释里的示例不作为实际函数定义。 |
| [#623](https://github.com/haohaomin/cursor-byok/pull/623) | `4aa35be8` | 中 | 直接遍历 ASCII 标识符分界，移除临时数组。 |

</details>

<details>
<summary>多语言词条与构建校验 · 3 项 · 2b0af45a</summary>

[合并提交 2b0af45a](https://github.com/haohaomin/cursor-byok/commit/2b0af45ab2496985e859af196867770fc6e201d4)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#619](https://github.com/haohaomin/cursor-byok/pull/619) | `fa14bcff` | 低 | 稳定翻译目录中源文件引用的排列顺序。 |
| [#625](https://github.com/haohaomin/cursor-byok/pull/625) | `642a8063` | 中 | 仅含空白字符的翻译按缺失处理。 |
| [#626](https://github.com/haohaomin/cursor-byok/pull/626) | `6fdd9df8` | 中 | 正常构建时核对当前源码与生成的中文词条。 |

</details>

<details>
<summary>滚动、虚拟列表与选择器 · 11 项 · 6116ae4d</summary>

[合并提交 6116ae4d](https://github.com/haohaomin/cursor-byok/commit/6116ae4d75625004574e1c26006939bd7495c406)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#481](https://github.com/haohaomin/cursor-byok/pull/481) | `8a472710` | 中 | 清空模型选择后恢复键盘焦点。 |
| [#505](https://github.com/haohaomin/cursor-byok/pull/505) | `86ca1a5a` | 中 | 滚动区域中的文本框优先使用原生滚动。 |
| [#507](https://github.com/haohaomin/cursor-byok/pull/507) | `a14643a5` | 中 | 离开缓存页面后停止原有滚动条拖动。 |
| [#550](https://github.com/haohaomin/cursor-byok/pull/550) | `4e99968f` | 中 | 菜单项变为禁用时，将键盘焦点移到可用位置。 |
| [#552](https://github.com/haohaomin/cursor-byok/pull/552) | `35a44d80` | 低 | 提升浅色主题下操作菜单说明文字的对比度。 |
| [#568](https://github.com/haohaomin/cursor-byok/pull/568) | `fd88c2bc` | 中 | 首次使用虚拟列表的范围索引时再初始化。 |
| [#573](https://github.com/haohaomin/cursor-byok/pull/573) | `9c184369` | 中 | 模型组虚拟行移除时保留键盘操作位置。 |
| [#574](https://github.com/haohaomin/cursor-byok/pull/574) | `8d8f90d0` | 中 | 按选项值查找键盘导航目标，避免反复扫描。 |
| [#582](https://github.com/haohaomin/cursor-byok/pull/582) | `6b7f8c55` | 中 | 列表内容未变化时复用虚拟行标识的计算结果。 |
| [#607](https://github.com/haohaomin/cursor-byok/pull/607) | `3bc8e860` | 中 | 前面的虚拟行增高时，已滚动到底部的视图继续贴底。 |
| [#608](https://github.com/haohaomin/cursor-byok/pull/608) | `87d0c667` | 中 | 内容缩短后使用最新的滚动尺寸。 |

</details>

<details>
<summary>调用记录、MCP 与原生窗口 · 8 项 · 248fc134</summary>

[合并提交 248fc134](https://github.com/haohaomin/cursor-byok/commit/248fc1344a36921d1eda98589dd09161d07e742b)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#474](https://github.com/haohaomin/cursor-byok/pull/474) | `27182d25` | 中 | 关闭 MCP 连接配置后，焦点回到对应入口。 |
| [#478](https://github.com/haohaomin/cursor-byok/pull/478) | `09a0c665` | 中 | 退出加载失败的图片预览后，键盘仍可操作原页面。 |
| [#488](https://github.com/haohaomin/cursor-byok/pull/488) | `65052daf` | 中 | 最大化或还原窗口的指令尚未结束时阻止重复提交。 |
| [#496](https://github.com/haohaomin/cursor-byok/pull/496) | `2e29392c` | 中 | Dock 可见性恢复失败时明确提示状态未确认。 |
| [#554](https://github.com/haohaomin/cursor-byok/pull/554) | `b4b0991c` | 中 | 区分夏令时回拨导致的两次相同本地调用时间。 |
| [#601](https://github.com/haohaomin/cursor-byok/pull/601) | `84ab13bc` | 低 | 成功读取空调用列表后提供可访问的空状态。 |
| [#602](https://github.com/haohaomin/cursor-byok/pull/602) | `d3143540` | 低 | 调用记录单元格的标题显示完整模型组名称。 |
| [#605](https://github.com/haohaomin/cursor-byok/pull/605) | `ae3f83c0` | 低 | 分页控件获得焦点时可读出当前每页条数。 |

</details>

<details>
<summary>页面刷新与设置恢复 · 11 项 · 313555b7</summary>

[合并提交 313555b7](https://github.com/haohaomin/cursor-byok/commit/313555b7c63138f433ce952c50f47b53e929887a)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#477](https://github.com/haohaomin/cursor-byok/pull/477) | `ebaccde0` | 中 | 压缩设置读取失败后允许重新读取。 |
| [#492](https://github.com/haohaomin/cursor-byok/pull/492) | `6480e5ea` | 中 | 点击设置工具栏刷新时同时更新存储统计。 |
| [#493](https://github.com/haohaomin/cursor-byok/pull/493) | `7bcab47d` | 高 | 依次保存详细记录开关，迟到的读取不能覆盖确认结果。 |
| [#495](https://github.com/haohaomin/cursor-byok/pull/495) | `bf5e9675` | 中 | 配置刷新完成即可解除忙碌状态，调用记录可稍后返回。 |
| [#498](https://github.com/haohaomin/cursor-byok/pull/498) | `d5f6bab7` | 中 | 输入法确认候选词时，回车不会提交 TAB 地址。 |
| [#501](https://github.com/haohaomin/cursor-byok/pull/501) | `5ee0d8be` | 中 | 模态窗口打开时，隔离背后的应用内容。 |
| [#515](https://github.com/haohaomin/cursor-byok/pull/515) | `011e9e5b` | 中 | Explore 保存失败，重新进入页面后再核对当前值。 |
| [#530](https://github.com/haohaomin/cursor-byok/pull/530) | `114c1a73` | 高 | 代理设置未改动时使用新读取的值，避免旧草稿覆盖。 |
| [#544](https://github.com/haohaomin/cursor-byok/pull/544) | `c0e6f03a` | 中 | 输入法确认候选词时，不提交压缩参数。 |
| [#549](https://github.com/haohaomin/cursor-byok/pull/549) | `70fe27fc` | 中 | 必要配置读取失败时保留原始错误，不受调用记录结果影响。 |
| [#578](https://github.com/haohaomin/cursor-byok/pull/578) | `36e56aed` | 中 | 压缩参数无效时保留可见的校验提示。 |

</details>

<details>
<summary>应用 API 与 Cursor 提示词 · 8 项 · 0d65a6e1</summary>

[合并提交 0d65a6e1](https://github.com/haohaomin/cursor-byok/commit/0d65a6e11986f33767b5ef8c57fe166547645e79)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#473](https://github.com/haohaomin/cursor-byok/pull/473) | `81b2da44` | 高 | 设置页暂时隐藏时，仍接收已提交的应用 API 密钥保存结果。 |
| [#497](https://github.com/haohaomin/cursor-byok/pull/497) | `966f9ce2` | 低 | 应用 API 的无效输入与对应报错关联。 |
| [#509](https://github.com/haohaomin/cursor-byok/pull/509) | `e4c9093e` | 中 | 提示词保存失败时，在当前编辑器保留错误反馈。 |
| [#517](https://github.com/haohaomin/cursor-byok/pull/517) | `8bc1ae80` | 高 | 应用 API 密钥清除被确认后，后续保存不再重复清除。 |
| [#519](https://github.com/haohaomin/cursor-byok/pull/519) | `209c2b93` | 高 | 刷新时保留尚未提交的应用 API 认证设置。 |
| [#521](https://github.com/haohaomin/cursor-byok/pull/521) | `38fabcb5` | 高 | 刷新时保留本地编辑，并更新未改动的 Cursor 提示词文档。 |
| [#535](https://github.com/haohaomin/cursor-byok/pull/535) | `d4516691` | 低 | 为 Cursor 提示词编辑入口提供已保存文档的无障碍说明。 |
| [#542](https://github.com/haohaomin/cursor-byok/pull/542) | `205b71e6` | 中 | 提示词异步打开后，仅在用户未主动转移焦点时恢复对应入口。 |

</details>

<details>
<summary>模型组、Commit 与计价 · 11 项 · dc3cd610</summary>

[合并提交 dc3cd610](https://github.com/haohaomin/cursor-byok/commit/dc3cd61027de6be2831e795fd160f13fa6406d74)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#522](https://github.com/haohaomin/cursor-byok/pull/522) | `19d1d475` | 高 | 保留已确认的模型组目标变更，避免被其他字段的编辑覆盖。 |
| [#527](https://github.com/haohaomin/cursor-byok/pull/527) | `bcb83c7c` | 高 | 未编辑 Commit 提示词时，使用新读取的文档。 |
| [#531](https://github.com/haohaomin/cursor-byok/pull/531) | `224af236` | 高 | 未编辑 Commit 模型时，显示新读取的选择。 |
| [#534](https://github.com/haohaomin/cursor-byok/pull/534) | `8ed82afe` | 中 | 返回缓存页面后，模型组编辑器仍记得原来打开它的控件。 |
| [#539](https://github.com/haohaomin/cursor-byok/pull/539) | `6090f807` | 中 | 计价编辑与汇总可以区分同名模型。 |
| [#540](https://github.com/haohaomin/cursor-byok/pull/540) | `caef21e8` | 中 | Commit 模型选择可以区分同名选项。 |
| [#545](https://github.com/haohaomin/cursor-byok/pull/545) | `5321a916` | 中 | 重新进入页面后，模型组设置能把焦点还给原入口。 |
| [#553](https://github.com/haohaomin/cursor-byok/pull/553) | `8208fe3d` | 低 | 将计价错误关联到实际编辑的字段。 |
| [#567](https://github.com/haohaomin/cursor-byok/pull/567) | `1ffc6655` | 中 | 在提交前检查模型组名称长度。 |
| [#569](https://github.com/haohaomin/cursor-byok/pull/569) | `9d0aede7` | 中 | 从其他页面返回后，焦点可以回到新建模型组入口。 |
| [#600](https://github.com/haohaomin/cursor-byok/pull/600) | `e88e2627` | 低 | 模型组长说明可在窄窗口换行。 |

</details>

<details>
<summary>模型编辑、测试与排序 · 11 项 · 1e7766a1</summary>

[合并提交 1e7766a1](https://github.com/haohaomin/cursor-byok/commit/1e7766a153aa6716d7c22ba0bcb65dc12afd90e5)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#471](https://github.com/haohaomin/cursor-byok/pull/471) | `e4d717b9` | 高 | 模型重新排序成功后，迟到的旧目录不能恢复原顺序。 |
| [#485](https://github.com/haohaomin/cursor-byok/pull/485) | `c09e59e7` | 高 | 保存失败只在发起操作的模型编辑器中提示。 |
| [#500](https://github.com/haohaomin/cursor-byok/pull/500) | `2251bc81` | 中 | 键盘可进入并阅读模型测试详情。 |
| [#520](https://github.com/haohaomin/cursor-byok/pull/520) | `ec439fe2` | 中 | 渠道连接配置变化后，原模型发现结果失效。 |
| [#523](https://github.com/haohaomin/cursor-byok/pull/523) | `412b5802` | 高 | 编辑模型时，未改动的提示词和令牌参数跟随新配置。 |
| [#528](https://github.com/haohaomin/cursor-byok/pull/528) | `6125b376` | 高 | 确认删除前模型身份变化时撤销旧确认。 |
| [#529](https://github.com/haohaomin/cursor-byok/pull/529) | `9038f6f3` | 中 | 模型输出上限改变后，旧测试结果失效。 |
| [#541](https://github.com/haohaomin/cursor-byok/pull/541) | `088057e1` | 中 | 模型行排序后，焦点跟随被移动的模型。 |
| [#548](https://github.com/haohaomin/cursor-byok/pull/548) | `c272b90f` | 低 | Cursor 接管状态变化时同步更新已展开的提示。 |
| [#566](https://github.com/haohaomin/cursor-byok/pull/566) | `5f48c22b` | 中 | 按模型标识查找所属渠道，减少重复遍历。 |
| [#604](https://github.com/haohaomin/cursor-byok/pull/604) | `c8328484` | 低 | 普通模型行的操作与其可见标识关联。 |

</details>

<details>
<summary>渠道、发布范围与表单 · 13 项 · c059373a</summary>

[合并提交 c059373a](https://github.com/haohaomin/cursor-byok/commit/c059373aadcae42f9040a855c84d2485c327a4b8)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#476](https://github.com/haohaomin/cursor-byok/pull/476) | `89084979` | 高 | 保存中继续编辑渠道时保留草稿，新建成功后按返回的 ID 更新。 |
| [#489](https://github.com/haohaomin/cursor-byok/pull/489) | `a5ca1dc2` | 低 | 模型编辑器的选择控件提供已选值的无障碍描述。 |
| [#504](https://github.com/haohaomin/cursor-byok/pull/504) | `e1e14061` | 中 | 已读取过的外部 API 设置再次读取失败时可以重试。 |
| [#508](https://github.com/haohaomin/cursor-byok/pull/508) | `3f81844a` | 高 | 批量设置推理强度时锁定已提交的选项，等待回执。 |
| [#510](https://github.com/haohaomin/cursor-byok/pull/510) | `44d6b7fc` | 低 | 批量推理强度控件说明当前选择。 |
| [#514](https://github.com/haohaomin/cursor-byok/pull/514) | `b973fdff` | 高 | 移动目的渠道消失或被替换后必须重新选择。 |
| [#518](https://github.com/haohaomin/cursor-byok/pull/518) | `f3d3ee5a` | 高 | 渠道未修改的字段跟随最新有效目录，同字段冲突时阻止覆盖。 |
| [#524](https://github.com/haohaomin/cursor-byok/pull/524) | `723a64dd` | 高 | 首次外部 API 配置读取成功前禁用敏感内容显示。 |
| [#532](https://github.com/haohaomin/cursor-byok/pull/532) | `6c7a69cf` | 高 | 首次成功读取渠道目录前禁止更改发布范围。 |
| [#533](https://github.com/haohaomin/cursor-byok/pull/533) | `5bcb499d` | 高 | 移动模型前核对所选对象，剔除同标识的替代模型。 |
| [#536](https://github.com/haohaomin/cursor-byok/pull/536) | `039304fa` | 中 | 首次读取外部 API 设置失败时，重试期间保留焦点并阻止重复请求。 |
| [#563](https://github.com/haohaomin/cursor-byok/pull/563) | `e15545d1` | 中 | 发布列表中可以识别完整的长渠道名称。 |
| [#580](https://github.com/haohaomin/cursor-byok/pull/580) | `c4e5e283` | 低 | 组合框查找首个匹配项时减少无效遍历。 |

</details>

<details>
<summary>插件管理、导入导出与批量操作 · 10 项 · 9ac783b9</summary>

[合并提交 9ac783b9](https://github.com/haohaomin/cursor-byok/commit/9ac783b9a6f9646071b1ca0bacccb07e54cd643a)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#472](https://github.com/haohaomin/cursor-byok/pull/472) | `d4317d0b` | 高 | 插件从目录消失时，关闭其管理窗口并作废旧操作。 |
| [#475](https://github.com/haohaomin/cursor-byok/pull/475) | `c470a42f` | 高 | 批量操作跳过确认后被同名新账号取代的目标。 |
| [#482](https://github.com/haohaomin/cursor-byok/pull/482) | `825f6f41` | 中 | 取消插件安装预览后，焦点回到安装入口。 |
| [#491](https://github.com/haohaomin/cursor-byok/pull/491) | `fd69402a` | 高 | 桌面端导出账号时使用当前运行实例的地址。 |
| [#511](https://github.com/haohaomin/cursor-byok/pull/511) | `707fc1fd` | 高 | 支持分别导出插件提供的各个资源组。 |
| [#512](https://github.com/haohaomin/cursor-byok/pull/512) | `42e4ca13` | 高 | 将导入预览和确认绑定至所选资源组。 |
| [#513](https://github.com/haohaomin/cursor-byok/pull/513) | `18fc1df6` | 高 | 同名资源组的批量操作明确区分实际目标。 |
| [#546](https://github.com/haohaomin/cursor-byok/pull/546) | `a36576dc` | 中 | 取消插件初始化失败后可重试。 |
| [#558](https://github.com/haohaomin/cursor-byok/pull/558) | `2b1fcda1` | 中 | 刷新插件目录后保持当前滚动位置。 |
| [#561](https://github.com/haohaomin/cursor-byok/pull/561) | `084715b9` | 低 | 提升插件状态标记的文字对比度。 |

</details>

<details>
<summary>插件账号、授权与模型选择 · 15 项 · 327a4139</summary>

[合并提交 327a4139](https://github.com/haohaomin/cursor-byok/commit/327a4139b9f456230a72b5035fdd4f89d1ed43e0)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#479](https://github.com/haohaomin/cursor-byok/pull/479) | `282f342a` | 中 | 授权轮询恢复后清除已过期的网络错误。 |
| [#486](https://github.com/haohaomin/cursor-byok/pull/486) | `cb191c0d` | 中 | 资源列表翻到首页或末页时保持键盘可操作。 |
| [#487](https://github.com/haohaomin/cursor-byok/pull/487) | `9063a5fc` | 高 | 账号被替换后，旧资源卡片上的操作失效。 |
| [#490](https://github.com/haohaomin/cursor-byok/pull/490) | `74553785` | 高 | 账号变化后作废旧确认，避免对替代账号执行操作。 |
| [#494](https://github.com/haohaomin/cursor-byok/pull/494) | `d96d2b34` | 高 | 自动刷新按账号的创建记录隔离，新账号不接收旧结果。 |
| [#499](https://github.com/haohaomin/cursor-byok/pull/499) | `504e1d21` | 高 | 模型提供方从目录消失后，旧插件模型草稿失效。 |
| [#502](https://github.com/haohaomin/cursor-byok/pull/502) | `10f8e77c` | 高 | 添加方式移除后作废相关 OAuth 授权页面和迟到的结果。 |
| [#525](https://github.com/haohaomin/cursor-byok/pull/525) | `04deac1c` | 高 | 插件模型目录变化后，已失效的选择不能再提交。 |
| [#537](https://github.com/haohaomin/cursor-byok/pull/537) | `76987c32` | 高 | 直接操作确认框显示足以区分同名资源组的信息。 |
| [#538](https://github.com/haohaomin/cursor-byok/pull/538) | `f497b273` | 低 | 资源管理器标题区分同名资源组。 |
| [#556](https://github.com/haohaomin/cursor-byok/pull/556) | `4ba96aac` | 低 | 资源行控件的无障碍说明包含所属资源。 |
| [#557](https://github.com/haohaomin/cursor-byok/pull/557) | `9424bd35` | 低 | 资源描述过长时在卡片内换行。 |
| [#559](https://github.com/haohaomin/cursor-byok/pull/559) | `356e4642` | 中 | 插件模型选项区分同名目标和较长标识。 |
| [#560](https://github.com/haohaomin/cursor-byok/pull/560) | `0184c8bf` | 低 | 资源操作名称过长时允许换行。 |
| [#562](https://github.com/haohaomin/cursor-byok/pull/562) | `c55ca76d` | 低 | 对 Unicode 组合形式不同但等价的资源名称返回相同筛选结果。 |

</details>

<details>
<summary>模型用量、费用与指标说明 · 8 项 · d839f228</summary>

[合并提交 d839f228](https://github.com/haohaomin/cursor-byok/commit/d839f22899022c31ef87aaadc19dfbbbfb6a72aa)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#516](https://github.com/haohaomin/cursor-byok/pull/516) | `1ea9bc3b` | 低 | 区分精确的 0%、100% 和四舍五入后显示的边界值。 |
| [#543](https://github.com/haohaomin/cursor-byok/pull/543) | `a9729b74` | 中 | 概览用量明细区分同名模型，长标识下首尾仍可到达。 |
| [#551](https://github.com/haohaomin/cursor-byok/pull/551) | `0a5b6b9a` | 低 | 概览指标变化时同步更新已打开的说明。 |
| [#565](https://github.com/haohaomin/cursor-byok/pull/565) | `36533cbd` | 中 | 每百万令牌计价时避免中间乘积溢出导致可表示的费用变成无穷大。 |
| [#576](https://github.com/haohaomin/cursor-byok/pull/576) | `cb32201e` | 低 | 仅查看令牌明细时跳过不需要的单价查询。 |
| [#583](https://github.com/haohaomin/cursor-byok/pull/583) | `bf309079` | 中 | 费用可表示时，标题的舍入运算不再溢出。 |
| [#610](https://github.com/haohaomin/cursor-byok/pull/610) | `bdc2298a` | 中 | 用键盘再次激活时可以重新打开概览说明。 |
| [#616](https://github.com/haohaomin/cursor-byok/pull/616) | `33050544` | 低 | 提升未展开时概览说明图标的对比度。 |

</details>

<details>
<summary>概览日期、时间范围与日历 · 7 项 · 20606362</summary>

[合并提交 20606362](https://github.com/haohaomin/cursor-byok/commit/206063623500c2fb34e971f648c7fe58b0ed142e)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#483](https://github.com/haohaomin/cursor-byok/pull/483) | `cf0ad3bb` | 中 | 拒绝夏令时跳过的本地时间，包括含小数秒的输入。 |
| [#564](https://github.com/haohaomin/cursor-byok/pull/564) | `33a77248` | 低 | 提升可用时间范围预设的文字对比度。 |
| [#571](https://github.com/haohaomin/cursor-byok/pull/571) | `c7ac066a` | 中 | 保留用户输入的四位年份，包括 0000 到 0099。 |
| [#617](https://github.com/haohaomin/cursor-byok/pull/617) | `4b50f710` | 中 | 在临界窗口宽度下保持概览标题和各语言时间控件可见。 |
| [#622](https://github.com/haohaomin/cursor-byok/pull/622) | `5d99bc26` | 中 | 拒绝简写日期中会自动进位的无效日历日期。 |
| [#624](https://github.com/haohaomin/cursor-byok/pull/624) | `c19c2a38` | 中 | 年度日历布局复用已解析的日期。 |
| [#627](https://github.com/haohaomin/cursor-byok/pull/627) | `aa9b35d7` | 中 | 按顺序填充令牌用量的时间段，避免重复搜索。 |

</details>

<details>
<summary>概览筛选、重试与用量图表 · 15 项 · 996d1e8b</summary>

[合并提交 996d1e8b](https://github.com/haohaomin/cursor-byok/commit/996d1e8b723ddf2dfd8d90c1b2287c9664f07b14)

| PR | 审查提交 | 风险 | 核对内容 |
| --- | --- | --- | --- |
| [#480](https://github.com/haohaomin/cursor-byok/pull/480) | `301c544e` | 中 | 概览按日期和时区区分同名时间段及回拨时的两个时刻。 |
| [#484](https://github.com/haohaomin/cursor-byok/pull/484) | `739d3d63` | 中 | 再次显示已确认的相对时间范围时保留原端点。 |
| [#503](https://github.com/haohaomin/cursor-byok/pull/503) | `dad79ba2` | 中 | 概览重试时仅为当前请求恢复焦点。 |
| [#506](https://github.com/haohaomin/cursor-byok/pull/506) | `3b28bedc` | 中 | 概览重新读取时移除上一次失败的提示和操作。 |
| [#526](https://github.com/haohaomin/cursor-byok/pull/526) | `6fbe7166` | 中 | 在历史筛选中仍可移除已禁用的模型。 |
| [#547](https://github.com/haohaomin/cursor-byok/pull/547) | `f23d2e17` | 中 | 历史筛选保留移除已消失插件模型的入口。 |
| [#555](https://github.com/haohaomin/cursor-byok/pull/555) | `0efd82b6` | 中 | 在概览筛选中分辨同名模型。 |
| [#570](https://github.com/haohaomin/cursor-byok/pull/570) | `41d44f00` | 中 | 从历史筛选中移除已删除的普通模型。 |
| [#572](https://github.com/haohaomin/cursor-byok/pull/572) | `cc87729a` | 中 | 时间段对齐后超出可表示的日期范围时给出提示，避免格式化异常。 |
| [#575](https://github.com/haohaomin/cursor-byok/pull/575) | `7bd4ad44` | 中 | 每日用量数据未变化时保持图表数据引用稳定。 |
| [#577](https://github.com/haohaomin/cursor-byok/pull/577) | `f9a97589` | 中 | 按输入数据复用概览指标和费用计算结果。 |
| [#579](https://github.com/haohaomin/cursor-byok/pull/579) | `2001d8fe` | 中 | 手动刷新完成后避免重复读取概览。 |
| [#581](https://github.com/haohaomin/cursor-byok/pull/581) | `fd40e75a` | 中 | 一次遍历汇总每日令牌用量。 |
| [#615](https://github.com/haohaomin/cursor-byok/pull/615) | `e650f775` | 低 | 提升浅色主题下日均用量标注的对比度。 |
| [#618](https://github.com/haohaomin/cursor-byok/pull/618) | `89ed8e6f` | 低 | 说明概览平均值只计入令牌用量非零的时间段。 |

</details>

## 上游 PR 当前结论

截至 2026-12-30，归档上游 [leookun/cursor-byok](https://github.com/leookun/cursor-byok) 有 **41 个开放 PR**，均指向 `main`，无草稿。12 月 29 日，[#433](https://github.com/leookun/cursor-byok/pull/433) 关闭且未合并，现收录在[历史评估版本](#历史评估版本)。41 个开放 PR 的最新提交与 12 月 27 日相同。[Issue 清单](issues.md)单独记录原帖验收进度。[本仓库合并记录](#2026-12-30-本仓库合并)中的同号 PR 属于另一个仓库。

本地已实现或适配 24 项，拆分处理或只采用部分修复 7 项，部分覆盖 6 项，另外 4 项不采用原方案或不整包引入。**部分覆盖的 6 项**还需核对远程窗口（#498）、真实账号的模型和额度（#497、#466、#437）、原网关的压缩重试（#378）及云端跨代理投递（#245）。

- **核对范围**　逐项比对[最新提交的 SHA](#固定版本索引)、目标分支、正文、评论、评审、关联问题、文件差异与检查结果。#460、#424、#423、#421 各有 4 项成功检查，其余 37 项未见针对最新提交的检查结果。上游报告 23 项无冲突、18 项有冲突。
- **本地差异**　以 `3d942d4d` 单独对每个 PR 的最新提交运行 `git merge-tree`，41 项在本地均有冲突。“变更文件”取自 PR 的目标版本，“本地冲突”是与本分支冲突的路径数，最后一列是 GitHub 对上游主线的判断。#245 按 PR 记录的 `00f52166` 核对为 26 个文件，若对归档主线 `31e9f5cb` 求共同祖先则只剩 22 个。
- **采用范围**　下表说明本地已实现的功能和原补丁的取舍。验证链接指向本地实现、回归或历史证据。本次未逐一构建或合并这 41 个归档上游分支。多项共用同一插件套件，测试数不能相加。
- **风险**　按直接采用原补丁的影响分级。31 项高风险涉及账号和授权、网络路由、安装、任务投递或持久化，9 项中风险涉及局部协议及提示词行为，1 项低风险仅涉及翻译。
- **本轮修复**　[#477、#504、#337 的子代理重发与排队交接](issues.md#本轮修复与验证)涉及上游 #515、#513、#484、#378。围绕 #345 补修了 #55 的目录规则和技能作用域。围绕 #194 补测了隐藏模型下的手动摘要。完整的本地验证范围见 [Issue 清单](issues.md#验证范围)。

| 上游 PR 与目标 | 本地结论 | 风险 | 验证入口和待办 | 变更文件 | 本地冲突 | 上游主线 |
| --- | --- | --- | --- | ---: | ---: | --- |
| [#515](https://github.com/leookun/cursor-byok/pull/515) 无 ID 子任务 #477 | 保留本地实现 | 高 | [准入和重试](../server/tests/subagent_admission.rs)核对父任务和输入位置。[代发指令](../server/tests/user_hook_context/sender.rs)还会区分实际发送者、提问引用及模拟标记。保留同文新任务，空字段和未向模型发送的[空白前置消息](../server/tests/issue504_repro.rs)不触发新回合。 | 6 | 5 | 无冲突 |
| [#514](https://github.com/leookun/cursor-byok/pull/514) 提示缓存键 | 已覆盖 | 中 | [缓存键测试](../server/tests/provider_cache_key.rs)按会话隔离，连通性测试不带键。供应商命中率另测。 | 10 | 5 | 无冲突 |
| [#513](https://github.com/leookun/cursor-byok/pull/513) 写入失败、子代理 #477 | 分开处理 | 高 | [事务恢复](../server/tests/store_transaction_recovery.rs)覆盖提交和回滚失败。子代理走 #484 的本地路径，避免重复引入写事务封装。 | 17 | 13 | 无冲突 |
| [#512](https://github.com/leookun/cursor-byok/pull/512) 自动审批 #389 | 独立实现 | 高 | [审批测试](../server/tests/auto_review.rs)核对 Shell、WebFetch 和 MCP，保留审批异常时的保护。原补丁会放行部分异常结果。 | 12 | 8 | 无冲突 |
| [#510](https://github.com/leookun/cursor-byok/pull/510) Copilot 插件 | 独立实现 | 高 | [插件](../server/plugins/build-in/copilot-auth/)按当前 SDK 接入，57 项离线测试通过。需真实设备授权、模型权限和额度复测。 | 14 | 8 | 无冲突 |
| [#498](https://github.com/leookun/cursor-byok/pull/498) Remote SSH #469 | 部分覆盖 | 高 | [远程设置](remote-ssh.md)和[快照采集](../server/src/search/snapshot/tests.rs)已有实现。原生 SSH 窗口审批及 #499 的连接报错待核。 | 35 | 27 | 无冲突 |
| [#497](https://github.com/leookun/cursor-byok/pull/497) Codex 选账号与额度 | 部分覆盖 | 高 | [账号选择](../server/src/plugin/registry/account_selection_tests.rs)支持偏好及切换。Codex 插件 75 项通过，实际额度和账号切换待验。 | 40 | 27 | 无冲突 |
| [#496](https://github.com/leookun/cursor-byok/pull/496) 模型组故障切换 | 独立实现 | 高 | [模型组选路](../server/src/alias/routing_tests.rs)和[运行状态](../server/tests/alias_run_state.rs)区分首个输出前后，避免跨连接重复调用。 | 100 | 66 | 无冲突 |
| [#495](https://github.com/leookun/cursor-byok/pull/495) 安装目录插件 | 独立实现 | 高 | [安装与替换](../server/src/plugin/user_install/tests.rs)隔离暂存区并保留原生授权。仍需按系统核对目录选择器。 | 18 | 11 | 无冲突 |
| [#494](https://github.com/leookun/cursor-byok/pull/494) 俄语界面 | 已覆盖 | 低 | [俄语词条](../apps/desktop/src/i18n/locales/ru-RU.json)随四语构建检查，显示截断仍需按窗口验收。 | 9 | 4 | 无冲突 |
| [#493](https://github.com/leookun/cursor-byok/pull/493) 流式 HTTP/2 | 独立实现 | 高 | [双向流](../server/src/network/streaming_tests.rs)和[代理](../server/src/local_app/proxy_stream_tests.rs)覆盖上传与断开。保留现有网络实现，语音输入待验。 | 93 | 50 | 无冲突 |
| [#492](https://github.com/leookun/cursor-byok/pull/492) Claude 订阅 | 只取通用修复 | 高 | [辅助请求记录](history/pull-requests/2026-12-04-pr492-auxiliary-recording.md)与模型日志已隔离。未引入订阅登录和凭据转发。 | 17 | 3 | 无冲突 |
| [#491](https://github.com/leookun/cursor-byok/pull/491) 本机管理 API | 独立实现 | 高 | [管理接口](../server/src/control/app_api_tests.rs)默认关闭并限于回环。安装插件仍需原生授权。 | 16 | 14 | 无冲突 |
| [#484](https://github.com/leookun/cursor-byok/pull/484) 子代理卡住 #477 | 独立实现 | 高 | [无 ID 重发](../server/tests/issue504_repro.rs)区分回合结束后的重发和新指令。[空提醒、分支和线程](../server/src/cursor/conversation/inputs.rs)仅在比较时规范化。原模型窗口仍需实测。 | 5 | 4 | 无冲突 |
| [#483](https://github.com/leookun/cursor-byok/pull/483) CodeBuddy CN | 已适配 | 高 | [插件](../server/plugins/build-in/codebuddy-cn-auth/)与宿主分开处理目录和预算。35 项离线测试通过，真实账号及额度待验。 | 35 | 27 | 有冲突 |
| [#479](https://github.com/leookun/cursor-byok/pull/479) OpenCode 免费服务 | 不采用 | 高 | [原补丁契约复测](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)中工具及请求标识失败。保留通用插件界面。 | 12 | 4 | 无冲突 |
| [#474](https://github.com/leookun/cursor-byok/pull/474) 系统代理更新 #508 | 只取选路修复 | 高 | [代理刷新](../server/tests/network_proxy_refresh.rs)独立处理配置变化。排除无关的规则日志和更新源改动，原系统代理切换待验。 | 51 | 22 | 无冲突 |
| [#466](https://github.com/leookun/cursor-byok/pull/466) 额度窗口及账号启停 | 部分覆盖 | 高 | [额度回归](../server/plugins/build-in/antigravity-auth/quota_test.ts)与宿主冷却分开。保留账号健康状态，需核对真实窗口。 | 15 | 10 | 有冲突 |
| [#460](https://github.com/leookun/cursor-byok/pull/460) 上下文用量估算 | 已覆盖 | 中 | [检查点预算](../server/src/cursor/checkpoint/builder.rs)优先采用真实用量。未知窗口默认 200k，取消和失败独立处理。 | 5 | 4 | 无冲突 |
| [#459](https://github.com/leookun/cursor-byok/pull/459) Grok 续期 #445 | 只取续期修复 | 高 | [刷新测试](../server/plugins/build-in/grok-auth/refresh_test.ts)覆盖错误和轮换。插件共 31 项通过，未捆绑推理强度改动。 | 17 | 7 | 无冲突 |
| [#458](https://github.com/leookun/cursor-byok/pull/458) Windows 终端及证书 | 分开处理 | 高 | [启动参数](../apps/desktop/src-tauri/src/desktop.rs)与[用户级证书](../server/src/local_app/ca/windows.rs)已分别实现。本轮未改系统信任。 | 3 | 2 | 无冲突 |
| [#437](https://github.com/leookun/cursor-byok/pull/437) Google 模型与额度 #429 | 部分覆盖 | 高 | [模型目录](../server/plugins/build-in/antigravity-auth/models_test.ts)按账号结果生成，保留限流和 401。插件共 75 项通过，真实目录待验。 | 60 | 32 | 有冲突 |
| [#424](https://github.com/leookun/cursor-byok/pull/424) 插入消息后后台 Task 静默 | 已覆盖 | 高 | [中断与任务投递](../server/tests/interrupt/task_dispatch.rs)保留未取消的 Task 和迟到结果。手动停止单独验收。 | 1 | 1 | 无冲突 |
| [#423](https://github.com/leookun/cursor-byok/pull/423) Anthropic 拒绝后调用工具 | 独立实现 | 高 | [拒绝回归](../server/tests/anthropic_refusal.rs)同时要求零工具执行和不可重试，避免原改动留下的重试循环。 | 1 | 1 | 无冲突 |
| [#421](https://github.com/leookun/cursor-byok/pull/421) Responses 多段文字 | 独立实现 | 中 | [文本回归](../server/tests/responses_text.rs)按输出项处理错序、交错和迟到的完成事件。 | 1 | 1 | 无冲突 |
| [#378](https://github.com/leookun/cursor-byok/pull/378) 压缩后失败重连 #373 | 部分覆盖 | 高 | [恢复](../server/tests/compaction/recovery.rs)先保住摘要和待处理输入。[交接](../server/tests/compaction/manual_input/handoff.rs)保留空历史重发前的追问。缺原网关日志。 | 8 | 4 | 有冲突 |
| [#375](https://github.com/leookun/cursor-byok/pull/375) ResumeAction 无进展 | 独立实现 | 高 | [检查点恢复](../server/tests/checkpoint_recovery.rs)保留续跑上下文，避免重派已停止的工具。真实断流环境待验。 | 5 | 4 | 有冲突 |
| [#364](https://github.com/leookun/cursor-byok/pull/364) 长工具 ID #102、#379 | 只取配对目标 | 高 | [工具 ID](../server/src/model/inference.rs)保持 64 字节上限并稳定映射，不全局放宽到 256。缺原始工具回调。 | 1 | 1 | 有冲突 |
| [#360](https://github.com/leookun/cursor-byok/pull/360) 多账号、插件和代理 | 不整包采用 | 高 | [范围审查](history/pull-requests/2026-11-30-pr360-scope-audit.md)只作历史参考。当前按单项核对登录、账号切换和代理，未逐行审计千余文件。 | 1071 | 217 | 无冲突 |
| [#354](https://github.com/leookun/cursor-byok/pull/354) 重复自动压缩 #444 | 独立实现 | 高 | [压缩回归](../server/tests/compaction.rs)保留不同轮次、工具结果与原文。原模型的摘要质量待验。 | 6 | 5 | 有冲突 |
| [#353](https://github.com/leookun/cursor-byok/pull/353) 压缩预留配置 | 独立实现 | 中 | [预算测试](../server/tests/compaction/reserve.rs)区分自动值和固定值，保留同一运行的预算及过小窗口保护。 | 11 | 10 | 有冲突 |
| [#350](https://github.com/leookun/cursor-byok/pull/350) 自定义上下文优先级 | 独立实现 | 中 | [模型目录](../server/src/cursor/services/model_catalog.rs)优先展示自定义窗口。保留用户当次选择，不导入旧协议字段。 | 7 | 7 | 有冲突 |
| [#345](https://github.com/leookun/cursor-byok/pull/345) 全局规则 #55 | 独立实现 | 中 | [本地规则](../server/tests/local_rules_context.rs)和[目录规则](../server/tests/rule_scope.rs)分开校验。另覆盖[空作用域、禁用技能副本和手动选择技能](../server/src/cursor/compile/rule_scope_tests.rs)。原生窗口切换目录待验。 | 7 | 6 | 有冲突 |
| [#343](https://github.com/leookun/cursor-byok/pull/343) 压缩提示词 | 已覆盖 | 中 | [运行时覆盖](../server/tests/compaction/prompt_overrides.rs)处理模型占位符及读取失败。未引入早期方案的自动建文件和 UI。 | 4 | 4 | 有冲突 |
| [#312](https://github.com/leookun/cursor-byok/pull/312) 旧桌面签名 | 不采用 | 高 | 旧 Wails 构建与现有 [Tauri 流程](../.github/workflows/release.yml)不符。未改签名、更新源或发布设置。 | 5 | 5 | 有冲突 |
| [#245](https://github.com/leookun/cursor-byok/pull/245) Projects 编排 #244 | 部分覆盖 | 高 | [项目消息](../server/tests/project_messages.rs)与[后台通知](../server/tests/conversation_delivery/worker_notifications/attention.rs)已有实现。旧 Projects 模式和云端跨代理交付未覆盖。 | 26 | 18 | 有冲突 |
| [#237](https://github.com/leookun/cursor-byok/pull/237) 自动标题 #223 | 独立实现 | 中 | [标题接口](../server/src/api/cursor/title_tests.rs)覆盖 NameTab 和 NameAgent。Windows 对话列表仍需实测。 | 9 | 7 | 有冲突 |
| [#229](https://github.com/leookun/cursor-byok/pull/229) 提示词结构标签 | 独立实现 | 中 | 沿用 Rust [正文处理](../server/src/cursor/compile/context.rs)，含[空白标签回归](history/pull-requests/2026-11-30-pr229-whitespace-tags.md)。不移植旧 Go 实现。 | 3 | 2 | 有冲突 |
| [#196](https://github.com/leookun/cursor-byok/pull/196) 行内和终端快改 #36、#133 | 不采用旧入口 | 高 | [现版快捷键实测](issues.md#剩余问题复测)转到 Agent。能带入附件，尚无独立快改和专用选模。 | 21 | 15 | 有冲突 |
| [#194](https://github.com/leookun/cursor-byok/pull/194) 渠道分组及发现 | 独立实现 | 高 | [渠道](../server/tests/model_channels.rs)及[发现](../server/tests/model_discovery_config.rs)沿用现有桌面和服务。[隐藏模型](../server/tests/compaction/manual_input.rs)保留手动摘要，供应商目录待验。 | 34 | 18 | 有冲突 |
| [#193](https://github.com/leookun/cursor-byok/pull/193) WebSocket、MCP、统计 | 分开处理 | 高 | [Responses WS](../server/tests/responses_websocket.rs)与[MCP 网关](../server/tests/mcp_gateway.rs)独立覆盖。旧统计文件已移除，远程端口转发待验。 | 29 | 23 | 有冲突 |

## 2026-12-27 桌面端合并

以下 11 个 PR 属于 [haohaomin/cursor-byok](https://github.com/haohaomin/cursor-byok)，均从 `670c18c0` 提交到 `main`。各含一个提交，无草稿或关联 Issue。逐项核对了正文、差异、评论、评审和检查。审查时未见项目 CI 结果，部分有 Sourcery 跳过评审的记录。#460–465 合入 `39c636b2`，#466 合入 `84dc231f`，#467 合入 `eee1b66c`，#468–469 合入 `1f711be1`，#470 合入 `3ec15051`。下表对比合并前后在隔离 Chromium 中使用模拟数据的结果。上游的同号 Issue 另见[问题清单](issues.md)。

| PR | 审查提交 | 风险 | 复现及合并后验收 |
| --- | --- | --- | --- |
| [#460](https://github.com/haohaomin/cursor-byok/pull/460) | `7c21d61b` | 中 | 带弹窗的页面离开再恢复后，关闭弹窗时焦点回到原按钮。两种窗口尺寸从 0/2 到 2/2。 |
| [#461](https://github.com/haohaomin/cursor-byok/pull/461) | `62416f9e` | 中 | 插件账号管理器隐藏时结束的刷新能正确显示失败并重试。7 组从 3 组通过到全部通过。 |
| [#462](https://github.com/haohaomin/cursor-byok/pull/462) | `c16c1461` | 高 | 保存模型期间继续编辑，成功回执不会清空新草稿。4 组从 2 组通过到全部通过。 |
| [#463](https://github.com/haohaomin/cursor-byok/pull/463) | `39a60f14` | 中 | 模型组保存失败只反馈给发起保存的编辑窗口。15 组从 7 组通过到全部通过。 |
| [#464](https://github.com/haohaomin/cursor-byok/pull/464) | `58f008b2` | 高 | 本机目录刷新后，成员增加、等量替换或渠道消失都会作废原删除确认。6 组从 3 组通过到全部通过。跨窗口另有补修。 |
| [#465](https://github.com/haohaomin/cursor-byok/pull/465) | `54592e09` | 中 | 在明暗主题的小窗口中按 Tab 逐项移动，侧栏渐隐遮挡焦点的情况从 10/32 降至 0/32。 |
| [#466](https://github.com/haohaomin/cursor-byok/pull/466) | `56d05c54` | 高 | 每日自动执行开关保存成功后，目录读取失败、离开页面再回来仍显示保存结果。原 5 组从 3 组通过到全部通过。补修翻页和账号替换等问题后，12 组全部通过。 |
| [#467](https://github.com/haohaomin/cursor-byok/pull/467) | `31aa35bb` | 中 | 历史页按调用 ID 更新完成状态、用量、耗时和报错，保留原顺序。掉出最近 200 条后保留最后一次看到的数据。10 组从 7 组通过到全部通过。 |
| [#468](https://github.com/haohaomin/cursor-byok/pull/468) | `4420cb46` | 中 | 浏览器后退再前进时关闭未应用的概览筛选。1100×720 即时返回和 820×558 延迟返回，从 0/2 到 2/2。未查询放弃的条件，再次打开可以正常应用。 |
| [#469](https://github.com/haohaomin/cursor-byok/pull/469) | `e4b33c97` | 高 | 返回设置时读到的旧提示词不再覆盖随后确认的保存。原地保存、先读完、先写完从 2/3 到 3/3。补修后，旧读取挂起时也能立即再次编辑。 |
| [#470](https://github.com/haohaomin/cursor-byok/pull/470) | `e87f6b9f` | 高 | MCP 重置绑定打开连接配置时的版本。确认框打开前后如果读到新版本，均在本机拒绝旧确认，两个场景从各发一次写请求降为零。[版本检查](../apps/desktop/tests/browser/mcp-stale-rotation-review.check.js)从 15/17 到 17/17。 |

### 跨窗口删除保护

在合并版本打开确认框，另一窗口新增模型且原窗口尚未刷新时，仍可确认 2 个而删除 3 个。`b127f20a` 让[服务端](../server/src/store/channels.rs)在删除事务内核对[已确认的成员列表](app-api.md#可用路径)。名单变化时保留所有数据，原窗口刷新后由用户重新确认。仅改变排列顺序仍可删除。

两项新增回归先失败后通过。渠道相关 Rust 测试 41 项、临时 HTTP 服务 10 组、相关浏览器脚本 13 份通过，含[删除确认的 9 个场景](../apps/desktop/tests/browser/channel-delete-scope-review.check.js)。另用正式前端构建和临时服务联调两个浏览器页面，仅模拟证书就绪。增加、等量替换、移出模型和删除渠道分别触发 409、409、409、404。7 次明确操作发出 7 个请求，无自动重试。重启后保留最后的选择。

### 页面切换、保存与延迟响应

- **插件账号。** 原补丁在翻页、筛选、重开、保存时筛掉账号或关闭管理器这 5 组均丢失已确认状态。等待期间重开还可重复提交，同 ID 账号被替换后会收到旧错误。`b48baa6e` 将[每项操作](../apps/desktop/src/shared/store/pluginAutomation.ts)绑定到插件、资源类型、账号、创建时间和动作。插件重置使旧请求失效。目录失效时不恢复批量操作。`68368d44` 在保存确认后立即解锁开关。实测开启后挂起目录读取，仍可关闭，旧列表迟到后保持关闭，共写入两次。[相关状态测试](../apps/desktop/tests/plugin-snapshots.test.mjs)与目录读取测试共 37 项、插件浏览器脚本 13 份通过，含[12 组保存与重开](../apps/desktop/tests/browser/plugin-automation-receipt-reentry.check.js)。
- **调用记录。** [历史页](../apps/desktop/src/shared/ui/DataTable.tsx)固定调用顺序和页数，直到回到首页、主动刷新、切换来源或成功读到较短的列表。`c198b00f` 更新仍期待后台刷新直接增加页数的[旧焦点测试](../apps/desktop/tests/browser/calls-pagination-focus.check.js)，先核对当前行更新、焦点和页数不变，再返回首页确认新调用可见。9 份浏览器脚本通过。
- **概览和提示词。** 自动合并保留了当前分钟和模型改名的筛选修复。提示词保存后，旧请求一直不返回时编辑按钮仍被锁定。`5a769c06` 在保存结束时解除旧读取的占用。[重开测试](../apps/desktop/tests/browser/cursor-prompt-save-receipt-order.check.js)核对新草稿、延迟响应及下次进入时的有效读取。相关浏览器脚本 9 份通过，含保存失败后手动重试。
- **MCP 网关。** 原补丁保留了[服务端版本核对](../server/src/store/settings/mcp.rs)。另发现点击重置后离开再返回，迟到的成功响应会自动打开含密钥的配置。`8bc45f7f` 让[当前页面](../apps/desktop/src/features/mcp/McpGatewayPage.tsx)仅在用户未离开时自动展示新配置。返回后需主动打开，使用新版本且无重复写入。17 份 MCP 浏览器脚本通过，含[12 组重置反馈](../apps/desktop/tests/browser/mcp-rotation-feedback.check.js)、打包页面的首次读取和四语编辑按钮检查。只用了模拟回执，未重置真实密钥。

### 合并后复测

在 `8bc45f7f` 上，以上 11 个 PR 的 17 组联合浏览器回归和打包演示的 16 组回归均通过。桌面端 256 项测试、两套 TypeScript 检查、生产构建、演示构建和 Tauri 调试构建通过。调试程序已恢复正常应用标识。浏览器套件与逐项验证有重叠。

同批服务端修复见[升级前须知](issues.md#升级前须知)。Rust 工作区全量通过 2,122 项，另跑默认跳过的 65 项均通过。首次全量中 `refused_tools_never_reach_cursor_exec_messages` 超时，原限时单独复跑 3 次及再次全量均通过。格式检查、Clippy、五个内置插件的 273 项离线测试和 45 项发布脚本测试通过。实际版本与发布时间以 [GitHub Releases](https://github.com/haohaomin/cursor-byok/releases) 为准。

## 2026-12-26 本仓库桌面端合并

本轮审查 119 个 [haohaomin/cursor-byok](https://github.com/haohaomin/cursor-byok) PR。#341–#456 从 `adcbaec4` 开始整合，#457–#459 基于 `0b317d55` 复测。表内编号指本仓库，每行记录该 PR 最后审查的提交。上游编号另见[服务端问题复测](issues.md#2026-12-26-本地复测)。

逐项检查了差异、评论、评审与检查结果。这些 PR 的检查汇总只含跳过的 Sourcery 评审，未运行项目 CI。初次整合时 #354 与 #453 修改了同一段推理选项。保留 OpenAI 的显式 `none` 和两类渠道的 `max`。#453 更新后，按正序与逆序分别合并原始提交，文件内容完全一致。各组标题附首批合并提交，后续更新单列。

在 `aa67a361` 上，247 项前端测试、两套 TypeScript 检查、生产与演示构建、Tauri 调试构建均通过。隔离 Chromium 执行 147 份不同的浏览器脚本，167 组场景全部通过，覆盖本批 119 个 PR。

高风险涉及删除、授权、批量写入或并发覆盖，中风险涉及输入、焦点或异步状态，低风险以显示和标注为主。浏览器仅连接本机，使用模拟管理接口、账号和桌面桥。未访问真实供应商，未安装证书，也未验证读屏软件的实际语音。

### 整合时补修

- `625bd24f` 全部清理成功后作废在途读取。后续查询报错也不会恢复已删摘要。仅清理详情或操作被拒时保留列表。
- `ef30879a` 统一动作菜单和模型列表的虚拟行焦点处理。`db3d61e3` 按当前滚动位置定位，同帧 Tab 往返仍可聚焦第 64 个模型。
- `7f10cd71` 在模型筛选时暂停底层指标提示。`952bfd21` 等提示框按受限高度重新定位后再显示，修正窄窗中首帧越界。
- `a96e59e7` 和 `298e818e` 统一弹窗层级、离页行为和焦点恢复。`fb6747d4`、`f4aa937c` 和 `639f6e8e` 合入后续失败场景。离页时保留已发操作，失败后重新确认。插件卡片按具体动作确认，重开插件重置窗口不沿用旧错误。
- `126f7782` 将 MCP 草稿绑定到打开时的版本，按实际错误显示四种语言的冲突提示。`cb1c2fdc` 校准跨平台快捷键、通知区和详情按钮断言。
- `b4c01dcd` 按插件目录的连续授权判断批量操作能否继续。权限在后台撤回后即使恢复也要重新打开，普通刷新不打断批次。
- `9942ffbe` 由渠道草稿持有请求头文本模型。隐藏时移除输入控件，取消或保存成功后释放撤销记录。渠道批量操作和插件子窗口共用离页处理。
- `d86d759d` 让模型草稿记录手选 ID，由页面在连接变化时清除。补测空列表、账号切换和实际批量写入的 ID。
- `db5eb4fa` 让概览指标、日历和普通提示框只关闭自己的提示。验证键盘焦点和浏览器无障碍描述。插件批量窗口复用共享弹窗的离页行为，返回后按原批次结算，关闭时聚焦当前卡片的更多按钮。
- `aa67a361` 修正渠道保存与后台刷新同时完成时丢失错误原因的问题。保存失败后，草稿保留本次请求的具体原因。保存成功后，即使统计刷新失败也不会误报保存失败。

### 调用历史与详情（`bbfd8965`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#341](https://github.com/haohaomin/cursor-byok/pull/341) | `e0d915ce` | 低 | 窄窗里的调用元数据折行，长标识可读 |
| [#347](https://github.com/haohaomin/cursor-byok/pull/347) | `2b86e460` | 低 | 详情读取失败时保留完整诊断文字 |
| [#353](https://github.com/haohaomin/cursor-byok/pull/353) | `f626edbd` | 中 | 区分加载、不可用和确认空表，乱序回包保留已确认结果 |
| [#356](https://github.com/haohaomin/cursor-byok/pull/356) | `54d819e4` | 低 | 检查浅色主题下完成徽标的对比度 |
| [#359](https://github.com/haohaomin/cursor-byok/pull/359) | `5592281a` | 低 | 恢复历史和追踪信息里的长值可折行 |
| [#367](https://github.com/haohaomin/cursor-byok/pull/367) | `dc28da9e` | 中 | 图片列表读取失败可以就地重试 |
| [#373](https://github.com/haohaomin/cursor-byok/pull/373) | `55cd3097` | 中 | 单张原图失败可重试，图片列表保持打开 |
| [#394](https://github.com/haohaomin/cursor-byok/pull/394) | `b5d957ef` | 低 | 各详情标签均能关联到对应面板 |
| [#405](https://github.com/haohaomin/cursor-byok/pull/405) | `c0947531` | 低 | 窄表的操作列可随表滚动，内容不再被盖住 |
| [#406](https://github.com/haohaomin/cursor-byok/pull/406) | `a3f991b4` | 低 | 浅色主题下未选中的详情标签保持可读 |
| [#411](https://github.com/haohaomin/cursor-byok/pull/411) | `0b4a2882` | 低 | 详情按钮通过模型名和调用 ID 区分目标 |
| [#450](https://github.com/haohaomin/cursor-byok/pull/450) | `65e05c40` | 中 | 全部清理成功后旧请求失效，拒绝或仅清理详情时保留摘要 |

### 输入、菜单与编辑器（`d578a19a`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#342](https://github.com/haohaomin/cursor-byok/pull/342) | `6e7806cc` | 中 | 空格只提交当前高亮的选项 |
| [#351](https://github.com/haohaomin/cursor-byok/pull/351) | `b86df3d6` | 中 | 执行菜单动作后恢复键盘焦点 |
| [#363](https://github.com/haohaomin/cursor-byok/pull/363) | `4339ad77` | 低 | 窄窗内导出提醒和操作菜单可见 |
| [#364](https://github.com/haohaomin/cursor-byok/pull/364) | `73b1b3a2` | 中 | 点按时帮助信息不会移动目标控件 |
| [#377](https://github.com/haohaomin/cursor-byok/pull/377) | `a86df8a6` | 中 | 输入法选词期间不触发模型选择 |
| [#383](https://github.com/haohaomin/cursor-byok/pull/383) | `b452cca7` | 中 | 重新聚焦后先前的失焦定时器不能关闭列表 |
| [#389](https://github.com/haohaomin/cursor-byok/pull/389) | `69d76c74` | 中 | 虚拟多选列表支持键盘选择，同帧切回远处选项仍有焦点 |
| [#390](https://github.com/haohaomin/cursor-byok/pull/390) | `973f8d57` | 中 | 逐项访问长菜单，滚动移除焦点行后仍能用 Escape 退出 |
| [#399](https://github.com/haohaomin/cursor-byok/pull/399) | `e9062476` | 中 | Monaco 初始化前注册 JSON 服务，编辑器可用 |
| [#402](https://github.com/haohaomin/cursor-byok/pull/402) | `0f3f1060` | 中 | 只向辅助技术报告已挂载的高亮项 |
| [#417](https://github.com/haohaomin/cursor-byok/pull/417) | `d6900a40` | 低 | 复合输入框的名称不随帮助文字改变 |
| [#431](https://github.com/haohaomin/cursor-byok/pull/431) | `5f2a12f1` | 低 | 浅色主题下表单说明保持可读 |
| [#434](https://github.com/haohaomin/cursor-byok/pull/434) | `718930e1` | 中 | 切页时关闭 Select，返回不提交旧选择 |
| [#439](https://github.com/haohaomin/cursor-byok/pull/439) | `8ca452db` | 中 | 切页后操作菜单退出，不触发动作 |
| [#448](https://github.com/haohaomin/cursor-byok/pull/448) | `a7ab51b6` | 中 | 离开页面关闭模型列表，返回保留编辑草稿 |
| [#451](https://github.com/haohaomin/cursor-byok/pull/451) | `cbba0097` | 中 | 核对键盘候选的轮廓、读屏提示、重复标签顺序和静止指针 |

#451 由 `e5991ae1` 合入。

### 窗口、导航与弹窗（`dafb4300`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#345](https://github.com/haohaomin/cursor-byok/pull/345) | `a8c13a8d` | 低 | 独立 Web 控制台可打开教程，桌面桥另测 |
| [#346](https://github.com/haohaomin/cursor-byok/pull/346) | `51642c0c` | 中 | 提示的触发器失焦后仍可用 Escape 关闭 |
| [#357](https://github.com/haohaomin/cursor-byok/pull/357) | `2c068c09` | 中 | 叠层对话框只由最上层接收 Tab 和 Escape |
| [#368](https://github.com/haohaomin/cursor-byok/pull/368) | `26311558` | 低 | 侧栏到底后移除渐隐遮罩 |
| [#369](https://github.com/haohaomin/cursor-byok/pull/369) | `7e980dab` | 低 | 窄窗下对话框底部操作仍可触达 |
| [#379](https://github.com/haohaomin/cursor-byok/pull/379) | `ef25e9cf` | 低 | 分组标题在明暗主题下保持可读 |
| [#382](https://github.com/haohaomin/cursor-byok/pull/382) | `96db8d3c` | 低 | 浅色接管徽标在两种状态下均可辨认 |
| [#387](https://github.com/haohaomin/cursor-byok/pull/387) | `20fc1d62` | 低 | 设置导航描述能提示可用更新，未重复通知 |
| [#410](https://github.com/haohaomin/cursor-byok/pull/410) | `f753cd8e` | 中 | 键盘焦点不会落在虚拟页面工具栏下方 |
| [#414](https://github.com/haohaomin/cursor-byok/pull/414) | `bf5d50b4` | 中 | 桌面窗口操作被拒绝时显示反馈 |
| [#423](https://github.com/haohaomin/cursor-byok/pull/423) | `6c3c190c` | 中 | 窄窗下可用鼠标和键盘访问工具栏操作 |
| [#426](https://github.com/haohaomin/cursor-byok/pull/426) | `70b52e7b` | 中 | 被覆盖的对话框不接收焦点，关闭顶层后恢复 |
| [#435](https://github.com/haohaomin/cursor-byok/pull/435) | `64a65e15` | 低 | 长错误消息可在窗口内滚动阅读 |
| [#442](https://github.com/haohaomin/cursor-byok/pull/442) | `7ae83ca5` | 中 | 页面重新激活后提示归属正确，详情目标可区分 |
| [#455](https://github.com/haohaomin/cursor-byok/pull/455) | `71d664bb` | 中 | 鼠标离开旧控件时保留新控件的键盘提示和无障碍描述，概览说明仍能滚动 |

#455 由 `db5eb4fa` 合入。

### 设置与存储（`d5123d4c`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#348](https://github.com/haohaomin/cursor-byok/pull/348) | `0becff7c` | 中 | 保存 App API 期间往返页面，最终值与已确认结果一致 |
| [#350](https://github.com/haohaomin/cursor-byok/pull/350) | `9f43ea53` | 中 | 往返页面保留未保存的 TAB 设置 |
| [#355](https://github.com/haohaomin/cursor-byok/pull/355) | `e0cedb18` | 中 | 压缩设置保留已改字段，未改字段沿用新值 |
| [#361](https://github.com/haohaomin/cursor-byok/pull/361) | `fb36155d` | 中 | 统计数量不可用时显示失败，支持局部重试 |
| [#365](https://github.com/haohaomin/cursor-byok/pull/365) | `d99d620d` | 中 | 设置页保留未提交的外部 API 密钥草稿 |
| [#372](https://github.com/haohaomin/cursor-byok/pull/372) | `e8625d52` | 中 | 原子保存价格时保留刷新后未修改项的新值 |
| [#374](https://github.com/haohaomin/cursor-byok/pull/374) | `96023da6` | 中 | 在编辑器中重试读取压缩提示文件列表 |
| [#378](https://github.com/haohaomin/cursor-byok/pull/378) | `205e1368` | 中 | 返回页面等桌面偏好写入完成后再读取 |
| [#384](https://github.com/haohaomin/cursor-byok/pull/384) | `188f8c81` | 低 | 小窗口中超大提示文档的警告仍可见 |
| [#388](https://github.com/haohaomin/cursor-byok/pull/388) | `e68cf609` | 低 | 窄布局下代理认证控件不越界 |
| [#396](https://github.com/haohaomin/cursor-byok/pull/396) | `cf548665` | 中 | 端口首次读取成功前禁止编辑 |
| [#404](https://github.com/haohaomin/cursor-byok/pull/404) | `ca714d9b` | 中 | 顺序写入 Commit 默认提示语言，防止旧请求覆盖新值 |
| [#409](https://github.com/haohaomin/cursor-byok/pull/409) | `f9ead785` | 中 | 页面重新激活后刷新已确认的 Explore 偏好 |
| [#415](https://github.com/haohaomin/cursor-byok/pull/415) | `c2697794` | 中 | 离开页面后 Cursor 提示编辑器不再遮挡其他页面 |
| [#418](https://github.com/haohaomin/cursor-byok/pull/418) | `3c67659d` | 高 | 清理提交期间保留锁，失败后离页需重确认，留在原页可重试 |
| [#432](https://github.com/haohaomin/cursor-byok/pull/432) | `501bd8c9` | 中 | 切页隐藏 Commit 提示编辑器 |

### 模型与渠道（`d1e6d488`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#344](https://github.com/haohaomin/cursor-byok/pull/344) | `0862a702` | 中 | 关闭自定义请求头后忽略未完成的 JSON 草稿 |
| [#354](https://github.com/haohaomin/cursor-byok/pull/354) | `769704d3` | 中 | 渠道批量编辑器展示受支持的推理选项 |
| [#371](https://github.com/haohaomin/cursor-byok/pull/371) | `a4ca8655` | 中 | 预设批量添加时保留逐模型的名称和上限 |
| [#376](https://github.com/haohaomin/cursor-byok/pull/376) | `23ec272a` | 中 | 单模型取消成功后才反馈取消完成 |
| [#381](https://github.com/haohaomin/cursor-byok/pull/381) | `24c33a86` | 中 | 刷新目录后拖动仍指向原模型组 |
| [#385](https://github.com/haohaomin/cursor-byok/pull/385) | `b6639e3c` | 中 | 显示模型组取消进度，失败后可重试 |
| [#401](https://github.com/haohaomin/cursor-byok/pull/401) | `0e1ccaba` | 中 | 请求头仅 JSON 格式变化时保留发现结果 |
| [#421](https://github.com/haohaomin/cursor-byok/pull/421) | `4ea71da2` | 高 | 切页撤销旧导入预览和执行入口 |
| [#429](https://github.com/haohaomin/cursor-byok/pull/429) | `588b0969` | 高 | 离页后删除模型组被拒，旧确认失效，未离页可重试 |
| [#437](https://github.com/haohaomin/cursor-byok/pull/437) | `90bd0725` | 高 | 切页撤销旧确认，已提交的操作保持锁定，返回后失败也须重新确认 |
| [#438](https://github.com/haohaomin/cursor-byok/pull/438) | `20b13a92` | 中 | 其他页面不显示模型组编辑器，返回保留草稿和忙碌状态 |
| [#445](https://github.com/haohaomin/cursor-byok/pull/445) | `0284cee7` | 高 | 离开页面撤销证书安装提示，未执行系统安装 |
| [#446](https://github.com/haohaomin/cursor-byok/pull/446) | `c15c610d` | 中 | 切页后保留请求头的撤销与重做，取消或后台保存成功后释放草稿 |
| [#453](https://github.com/haohaomin/cursor-byok/pull/453) | `18a2968c` | 中 | 离页移除移动与推理弹窗，返回保留已选项、提交锁和成功或失败结果 |
| [#454](https://github.com/haohaomin/cursor-byok/pull/454) | `42ff5c5c` | 高 | 切页、重排或短暂空表保留手选模型，切换地址或账号后重选，批量请求只写选中项 |
| [#457](https://github.com/haohaomin/cursor-byok/pull/457) | `b01730d5` | 中 | 离开模型页立即关闭目录，短暂切页后需手动打开已返回的结果，长时间隐藏后可重新查询 |
| [#458](https://github.com/haohaomin/cursor-byok/pull/458) | `17af749f` | 高 | 模型组删除被拒后在确认框内提示，重试时清除上次错误，取消后保留原模型组 |
| [#459](https://github.com/haohaomin/cursor-byok/pull/459) | `eb38c88a` | 中 | 渠道保存失败后，即使通知消失或切页也能看到具体原因，重试不覆盖新输入，新草稿不显示旧错误 |

#429 由 `f4aa937c` 合入，#437 由 `fb6747d4` 合入，#453 由 `672038a8` 合入，#454 由 `d86d759d` 合入。#457、#458 和 #459 由 `aa67a361` 合入。

### MCP 网关（`8cd589f0`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#386](https://github.com/haohaomin/cursor-byok/pull/386) | `aae3f256` | 低 | 通过后端名区分开关、编辑和删除操作 |
| [#391](https://github.com/haohaomin/cursor-byok/pull/391) | `bba1337e` | 中 | 离开页面撤销旧网关连接配置展示 |
| [#395](https://github.com/haohaomin/cursor-byok/pull/395) | `c189d689` | 高 | 只删除确认时的后端版本，外部更新后拒绝旧请求 |
| [#397](https://github.com/haohaomin/cursor-byok/pull/397) | `6ec72763` | 高 | 编辑草稿绑定打开时的版本，冲突时保留输入并提示刷新 |
| [#400](https://github.com/haohaomin/cursor-byok/pull/400) | `90bd96a5` | 低 | 窄窗内后端名称及操作可见 |
| [#416](https://github.com/haohaomin/cursor-byok/pull/416) | `9abf8bd4` | 高 | 密钥轮换失败在确认框内提示 |
| [#422](https://github.com/haohaomin/cursor-byok/pull/422) | `0bc6934f` | 高 | 离页作废旧确认，网关操作失败后仅在未离页时允许重试 |
| [#425](https://github.com/haohaomin/cursor-byok/pull/425) | `e1b39a2b` | 中 | 切页隐藏后端编辑器，返回保留草稿 |
| [#430](https://github.com/haohaomin/cursor-byok/pull/430) | `aa25c46d` | 中 | 刷新不覆盖编辑器内保存失败的提示 |

#422 由 `f4aa937c` 合入。

### 插件与授权（`a44ff084`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#352](https://github.com/haohaomin/cursor-byok/pull/352) | `baae9e9b` | 中 | 独立 Web 控制台可导出模拟插件资源 |
| [#360](https://github.com/haohaomin/cursor-byok/pull/360) | `9a71bfe0` | 中 | 授权页打开失败可重试，不重复发起授权 |
| [#392](https://github.com/haohaomin/cursor-byok/pull/392) | `e3bd7b88` | 中 | 模型部分保存失败时同步已保存项并在弹窗内报错 |
| [#407](https://github.com/haohaomin/cursor-byok/pull/407) | `13b637c7` | 中 | 设备码复制成功后才提示，失败时可手动复制 |
| [#412](https://github.com/haohaomin/cursor-byok/pull/412) | `4d263505` | 中 | 删除资源后焦点保留在管理界面 |
| [#420](https://github.com/haohaomin/cursor-byok/pull/420) | `bb598cb1` | 中 | 只显示插件声明支持的添加账号操作 |
| [#427](https://github.com/haohaomin/cursor-byok/pull/427) | `1d7284fc` | 高 | 需要确认的账号操作在用户确认前不发请求 |
| [#433](https://github.com/haohaomin/cursor-byok/pull/433) | `798e59bf` | 高 | 插件重置失败后不再短暂显示旧按钮，重新打开无旧错误 |
| [#436](https://github.com/haohaomin/cursor-byok/pull/436) | `5ccd8790` | 中 | 切页隐藏模型和资源弹窗，返回保留草稿、结果与焦点 |
| [#441](https://github.com/haohaomin/cursor-byok/pull/441) | `52695542` | 高 | 恢复原授权轮询，复用进行中的请求和一次性回复 |
| [#444](https://github.com/haohaomin/cursor-byok/pull/444) | `5fc1a1dd` | 高 | 关闭添加窗口后迟到的授权响应不能再打开页面 |
| [#447](https://github.com/haohaomin/cursor-byok/pull/447) | `9db8c32c` | 高 | 区分多个卡片动作并核对目标，普通动作不显示重置卡提示 |
| [#449](https://github.com/haohaomin/cursor-byok/pull/449) | `612f40e8` | 中 | 关闭子窗口后恢复触发按钮焦点，按钮失效时回到父窗口 |
| [#452](https://github.com/haohaomin/cursor-byok/pull/452) | `998ded17` | 高 | 批量操作逐个核对账号和权限，切页时撤回再恢复也要重开，已发请求正常结算 |
| [#456](https://github.com/haohaomin/cursor-byok/pull/456) | `be1f34fc` | 高 | 离页移除批量弹窗，保留已授权请求和结果，关闭后焦点回到更多按钮 |

#433 由 `639f6e8e` 合入，#452 由 `8d745d39` 合入，#456 由 `db5eb4fa` 合入。

### 数据概览（`d2a065cd`）

| PR | 审查提交 | 风险 | 合并后验证范围 |
| --- | --- | --- | --- |
| [#343](https://github.com/haohaomin/cursor-byok/pull/343) | `6b0d72fd` | 中 | 时间范围选择器关闭后恢复焦点 |
| [#349](https://github.com/haohaomin/cursor-byok/pull/349) | `7b57167b` | 低 | 窄窗下概览指标卡片保持可读 |
| [#358](https://github.com/haohaomin/cursor-byok/pull/358) | `e00efff3` | 低 | 窄窗下全年热力图的日期仍可见 |
| [#362](https://github.com/haohaomin/cursor-byok/pull/362) | `a2b8d917` | 低 | 窄窗下逐模型用量字段可读 |
| [#366](https://github.com/haohaomin/cursor-byok/pull/366) | `74ae7a07` | 中 | 图表悬停提示支持 Escape 关闭 |
| [#370](https://github.com/haohaomin/cursor-byok/pull/370) | `4209b507` | 低 | 首次悬停可显示图表提示 |
| [#375](https://github.com/haohaomin/cursor-byok/pull/375) | `148456a2` | 低 | 低高度窗口仍能操作时间范围 |
| [#380](https://github.com/haohaomin/cursor-byok/pull/380) | `43f79b37` | 低 | 平均值标签保持在画布内 |
| [#393](https://github.com/haohaomin/cursor-byok/pull/393) | `4fdb0262` | 中 | 输入法按 Escape 不丢失日期草稿 |
| [#398](https://github.com/haohaomin/cursor-byok/pull/398) | `53d66ee1` | 中 | 键盘可逐段读取 Token 用量 |
| [#403](https://github.com/haohaomin/cursor-byok/pull/403) | `623e456d` | 低 | 切换地区后全年用量提示采用当前数字格式 |
| [#408](https://github.com/haohaomin/cursor-byok/pull/408) | `56f9251b` | 中 | 已应用模型与统计一致，切换时指标提示不遮挡取消按钮 |
| [#413](https://github.com/haohaomin/cursor-byok/pull/413) | `bd00ed9a` | 中 | 键盘焦点离开后撤销未提交的日期草稿 |
| [#419](https://github.com/haohaomin/cursor-byok/pull/419) | `8f384c05` | 低 | 本地化月份标签在字体变化和缩放后仍在图表内 |
| [#424](https://github.com/haohaomin/cursor-byok/pull/424) | `017d51e8` | 低 | 浅色主题下 Token 用量坐标可读 |
| [#428](https://github.com/haohaomin/cursor-byok/pull/428) | `16d842b7` | 低 | 浅色主题下全年用量文字可读 |
| [#440](https://github.com/haohaomin/cursor-byok/pull/440) | `7c7adb66` | 中 | 文本输入拒绝不存在的日期 |
| [#443](https://github.com/haohaomin/cursor-byok/pull/443) | `a589c803` | 中 | 离开概览页关闭临时模型用量详情 |

## 2026-12-27 上游 PR 复测

当日核对归档上游的 42 个开放 PR，提交号与当时的固定版本索引一致。下表记录本次复测涉及的 8 个 PR。对应的[本地修复与回放结果](issues.md#上游问题复测)基于 `v1.2.71`，未整包合并上游补丁，未发布或改变上游状态。

| 上游 PR 与版本 | 本地处理 |
| --- | --- |
| [#378](https://github.com/leookun/cursor-byok/pull/378) `1b29c79f` | 保留本仓库的摘要发布和检查点恢复逻辑。`d17faaeb` 处理新连接从旧检查点接管排队追问时，追加历史与最近回答不能同时保留的问题。`4be072eb` 补修重发旧输入时首笔写入失败导致的回退。`c13f3dbe` 补齐[摘要检查点省略模式时的重连](issues.md#windows-11-与-wsl-2)。`0ef22a18` 保留同一连接立即追问前刚保存的回答或摘要，未确认的数据仍须补发。`d04aa849` 减少恢复后立即追问时对已确认回合和摘要的重复查询。`ca826031` 和 `385d4542` 让空检查点或只含模式的重连保留摘要归档。 |
| [#484](https://github.com/leookun/cursor-byok/pull/484) `ea5864a2`、[#513](https://github.com/leookun/cursor-byok/pull/513) `87ee81dc`、[#515](https://github.com/leookun/cursor-byok/pull/515) `ef0bd94b` | 保留原有父子关系和重试判断。`f1970390` 单独区分无消息 ID、正文相同但说明 ID 不同的指令。`2235609a` 补齐前置说明的选区和图片。`227496d0` 按选中历史过滤无消息 ID 子任务重连时重复附加的说明。`7eed7862` 让同批重复说明可按摘要补齐正文，不改变子任务重试判断。`7fb4bf72` 跳过已确认的旧气泡。`05913bce` 和 `020b6cb7` 让当前问题、说明和同 ID 副本按原始字节摘要补齐选区与图片。`22aeb677` 处理 Windows 附件路径的等价写法。`fd7dd04d` 补齐重连时仅预取消息而缺少的图片和选区。`6aa6bf04` 让目录统计的编码顺序保持一致，避免重复执行或误取消读取。`d188c5ea` 区分规则作用域、命令和子目录路径的真实变化。`4e4eba83` 和 `5dac01d4` 按完整内容补齐并识别 PR 与差异附件，忽略过期预览。`c27674c9` 和 `d23ee271` 区分 Windows 相对路径与 WSL 文件名。`f75bd164` 允许不同消息按同一字节摘要取回正文。`ca826031` 区分已单独投递的旧消息和当前子任务的说明。`2e7c9f19` 识别带 UTF-8 BOM 的正文在内联和引用之间切换的重试。`6521f912` [从重复或已确认的说明中补齐新消息引用的内容](issues.md#旧消息去重与附件恢复)，不重新投递旧消息。[Windows 回放](issues.md#windows-11-与-wsl-2)确认单换附件会开新回合，内联改为内容相同的引用仍识别为重试。#515 仍不采用，见[重复回合和父任务进度回归](history/pull-requests/2026-10-28-pr515-check.md)。 |
| [#245](https://github.com/leookun/cursor-byok/pull/245) `a29f7190` | 沿用本仓库的后台任务编排和检查点投递。`48a91009` 统一完成通知与等待请求的 ID 处理，重启后过期提问不会再次唤醒父任务。`dfff85bf` 修复[前台等待附件时通知抢先执行并遭取消](issues.md#windows-11-与-wsl-2)。`fadd4ae3` 防止同一后台输出路径换用另一种 Windows 写法时重复唤醒任务。`385d4542` 让只带模式的重连保留本地目标。`5eca431d` 和 `609e7f30` 在接管前核对本次输入和所选回合的模式，保护原任务。 |
| [#498](https://github.com/leookun/cursor-byok/pull/498) `c7114878` | 沿用远程 Agent 经本机推理的设置。`90f0f697` 区分 [WSL 2 NAT、SSH 与远端 MCP](remote-ssh.md)。Windows 上复测 18 种路由和 4 组 WSL 读文件、执行命令的回执。`d5efb133` 修复 Windows 采集时 Python 别名遮住已安装解释器的问题。`e5684e54` 补测同名旧版本在前时选择可用的解释器。`4343417b` 修复带 UTF-8 BOM 的排除规则漏掉首行，PowerShell 与 WSL 采集共 48 组通过。`a612871e` 区分 WSL 共享目录的大小写和 POSIX 根目录，`28f334b2` 修复共享根末尾斜杠导致父规则失效。`ecba9384` 和 `781ad806` 区分 Git 所有权拒绝等采集错误，保留完整的分块结果。见[Windows 采集与检索](issues.md#windows-11-与-wsl-2)。原生 SSH 审批和 WSL 窗口另验。 |
| [#237](https://github.com/leookun/cursor-byok/pull/237) `ef060ea5` | 保留 Rust 的标题接口。在 [Windows 11](issues.md#windows-11-与-wsl-2) 复测 NameTab 以及两个 NameAgent 入口，覆盖附图、手动改名、并行候选和无效输入。窗口数据服务使用替身，待核对原生列表。 |
| [#474](https://github.com/leookun/cursor-byok/pull/474) `2ad92823` | `e6789459` 单独处理 [Windows 代理配置键被移除](issues.md#windows-11-与-wsl-2)的情况。已在隔离的注册表和回环代理上核对四类连接池。保留本仓库的网络实现，未引入上游补丁中的规则和更新源改动。 |

## 2026-12-26 上游 PR 复测

复核 [#345](https://github.com/leookun/cursor-byok/pull/345) 的 `76884f15`。原补丁注入全局规则，未处理客户端同时把不同目录的 AGENTS.md 标为全局的情形。在现有编译路径补上[目录和技能适用条件](issues.md#2026-12-26-本地复测)，保留本仓库的规则同步逻辑。

复核 [#421](https://github.com/leookun/cursor-byok/pull/421) 的 `8c3cedff`。补丁按 Responses 输出项补全正文，未涉及客户端导入历史。保留本仓库已有的正文修复，另为 [#379 的历史工具调用和回执](issues.md#2026-12-26-本地复测)补上导入校验。

复核 [#378](https://github.com/leookun/cursor-byok/pull/378) 的 `1b29c79f`。原补丁关注摘要完成与检查点发布的顺序。另测压缩前的显示状态已经落后一轮的情况，本地独立修复[编辑归档、Review 和待办恢复](issues.md#2026-12-26-本地复测)。保留本仓库每批请求各自超时的设置。未合入冲突补丁。

复查 [#296 关联的 hainuoli/cursor-byok PR #21](https://github.com/hainuoli/cursor-byok/pull/21) `ce803c83`。该补丁处理写入和编辑快照，未处理 Delete 原文。[本地删除回放](issues.md#2026-12-26-本地复测)中无需调整已知原文的识别，也未发现需要另行移植的内容。

复核 [#360](https://github.com/leookun/cursor-byok/pull/360) 的 `1c0a5046`。其 Read 渲染逻辑及基线均只记录行范围，未核对已裁剪文本的上限。按本仓库的协议实现[单独处理超出范围的回执](issues.md#2026-12-26-本地复测)，保留原补丁的拆分审查结论。

[#245](https://github.com/leookun/cursor-byok/pull/245) 的 `a29f7190` 仍不整体合入。复核编排结果交付时，发现父会话运行中收到多条通知，模型历史整批写入，客户端却逐条收到不完整的检查点。[本地独立修复](issues.md#2026-12-26-本地复测)保留活动会话，按提交批次发布，重发不会创建新会话或重复调用模型。测试使用合成客户端通知。

[#227](https://github.com/leookun/cursor-byok/pull/227) 的 `312cc559` 已关闭未合并。旧 Go 补丁中的前台等待和错误报告不覆盖当前执行器回执。保留现有等待和审批逻辑，单独补齐 [#301 排查中发现的 Mini SWE Bash 中断信息](issues.md#2026-12-26-本地复测)，普通 Shell 的过滤结果和超时卡片保持不变。

[#375](https://github.com/leookun/cursor-byok/pull/375) 的 `50620d9a` 处理继续请求，[#513](https://github.com/leookun/cursor-byok/pull/513) 的 `87ee81dc` 处理写入失败后的连接复用。两者均未处理分两次提交的中断回答和继续提示。沿用本仓库的恢复逻辑和连接检查，单独修复[重试写入失败后旧检查点丢失进度](issues.md#2026-12-26-本地复测)。未移植上游补丁。

[#364](https://github.com/leookun/cursor-byok/pull/364) 的 `38654764` 与上游 main 冲突，未见 head 检查。原补丁全局放宽到 256 字符，会影响限制为 64 字节的接口。保留本仓库 [#19](https://github.com/haohaomin/cursor-byok/pull/19) 的 ID 映射，单独修复 [Anthropic 长 ID 调用在签名块之间错位](issues.md#2026-12-26-本地复测)。服务端相关测试 143 项、协议回放 10 组和官方 CLI 回放 5 组通过。未合入原补丁，未验证原代理的 500 报错。

[#354](https://github.com/leookun/cursor-byok/pull/354) 的 `b8c7696c` 和 [#378](https://github.com/leookun/cursor-byok/pull/378) 的 `1b29c79f` 均与上游 main 冲突，未见 head 检查。保留本仓库的重复压缩和检查点发布实现。[复测 #297](issues.md#2026-12-26-本地复测) 时，官方 CLI 分别用模拟 Chat、Responses 连续编辑 20 轮。每种协议均正确记录 12 份摘要归档，后续请求携带上一轮摘要，第 17 轮重启服务后仍可继续。仅验证本地实现，未合并上游补丁，未评估真实模型摘要质量。

沿用本仓库 [#52](https://github.com/haohaomin/cursor-byok/pull/52) 的待办恢复，在 [#444 和 #214 的 65 项清单回放](issues.md#2026-12-26-本地复测)中检验重复压缩与重启。既有检查点保留原文，新的摘要按预算生成待办表。未改变 #354、#378 的采用结论。

## 2026-12-26 本仓库复测

[#130](https://github.com/haohaomin/cursor-byok/pull/130) 的 `e2da9aa6` 已随 `b13b58f0` 合入。复核审查意见中的检查点写入时序，补修[追问回执早于显示状态保存、接管时重复展示](issues.md#2026-12-26-本地复测)。本次证据来自本地回放和集成测试，原 PR 末次提交的检查汇总为失败。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的无效接管请求。在 `110dd3a1` 上，另一个连接缺少用户消息、计划无正文或模型参数、数据块无效，虽然请求报错，原 Read 仍被取消。图片、MCP、上下文和恢复请求也能触发。现先[校验已有输入](../server/src/cursor/compile/run.rs)，再接管和读取客户端数据。Chat、Responses 44 组误取消均已消失，另有 22 组引用及模型对照通过。原任务保留，工具结果只交付一次。含[连续 11 次无效请求](../server/tests/interrupt/received.rs)的中断测试 51 项通过。渠道切换、等待客户端期间的错误另测。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 中接管时使用旧目标检查点的问题。新请求通过前置校验后，先等待原任务完成交接，再恢复目标。未指定分支的普通请求和 Resume 只继承本地目标信息，自动目标唤醒仍按原规则选历史。[24 组接管回放](issues.md#2026-12-26-本地复测)通过。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 中准备失败后的输入去向。补修[普通追问和注入缺少拒绝回执](issues.md#2026-12-26-本地复测)。已进运行队列的后台通知在准备失败、停止和接管时均能转交下一次运行，8 组重发只收到结束信号，未复现注册表卡死。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 时切换模型渠道。`fe73405b` 上另一个连接选了已隐藏的主模型或子代理模型，报错时会取消当前 Read。现[在接管前校验新选择](../server/src/cursor/compile/run.rs)，隐藏渠道下的引用正文先确认是否为 `/summarize`。Chat、Responses 共 18 组覆盖主模型、子代理、执行计划、预传、缓存、客户端补发和内容不符，原任务均能收回一次结果。中断、渠道及子代理等 98 项测试通过，摘要、恢复和后台通知仍可延续原会话。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的接管顺序。`28431107` 上旧请求预传 300 个数据块，新请求已经开始读取正文，旧请求却反过来取消新请求。现[按会话记录准备顺序](../server/src/cursor/conversation/registry.rs)，只在有效前台请求接管时取消更早的准备。Chat、Responses 的 300 和 1,200 块回放中，均只有新正文进入模型。另测无效请求、主动停止、独立会话、后台通知、目标和分支，合计 74 组协议回放、372 项本地测试通过。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 中接管时检查点写入与取消的顺序。旧连接停在首个数据块确认时，[已提交历史和显示状态可能不一致](issues.md#2026-12-26-本地复测)。现[等待已接收的本地写入完成](../server/src/cursor/conversation/output.rs)，取消旧连接的远端等待，保留读取本地数据的能力。未向旧连接发布残缺检查点。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的交接等待。`075c729d` 上，父回合结束后由迟到的输入唤醒续跑，持有数据库写锁时再次接管，2 秒内无法完成。[续跑准备和输入历史读取现响应取消](../server/src/cursor/conversation/runtime/generation.rs)，仍等待前任已提交的检查点写完。保持锁不释放，[新请求接管并继承队列](../server/src/cursor/conversation/runtime/queued_tests.rs)。含三次连续接管、回执、重启和中断等 232 项测试通过。仅覆盖准备等待，数据库实际写入失败另测。

沿着 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的输入交接审查，发现追问后仍在执行的 Task 使用另一条投递路径。父回合结束后，续跑启动失败会丢结果，检查点写入失败会丢卡片。[现让结果和卡片随会话队列一起交接](../server/src/cursor/conversation/registry.rs)，在检查点成功后确认。上游 [#245](https://github.com/leookun/cursor-byok/pull/245) 处理旧版编排，未移植其实现。[回放范围](issues.md#2026-12-26-本地复测)不包含原版桌面或真实模型。

沿 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的交接路径复测父回答后写入 Task 结果失败的情形。现[先保留已完成的回答，再核对恢复分支上已入库的结果和卡片](issues.md#2026-12-26-本地复测)。强停重启后，未收到完成消息的分支不带入新卡片，已收到的分支保留原回合归属。未改动原 PR。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的检查点交接。新连接带有历史时，[接管前只解码一次](../server/src/cursor/compile/run.rs)，等待客户端补发时仍能被后续合法请求取消。未指定历史时保持原交接顺序。另核对了[错误历史、补发和多连接竞争](issues.md#2026-12-26-本地复测)。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的上下文读取时序。模型和历史通过校验后，客户端仍可能拒绝补发规则或技能。现在仅在会话空闲时[提前接收通知](../server/src/cursor/conversation/registry_tests.rs)，完整上下文和 MCP 工具通过校验后才能打断原任务。[双协议回放](issues.md#2026-12-26-本地复测)中损坏数据和拒绝补发均保留原 Read。

复测 [#130](https://github.com/haohaomin/cursor-byok/pull/130) 的正文补发。原任务在新连接取回普通消息和前置消息的全部正文后才会被替换，缺失、摘要不符或中途停止都能保留原任务。补齐后再识别 `/summarize`，避免把后台通知交给只做压缩的任务。[中断回归](../server/tests/interrupt/received.rs)和[本机双协议回放](issues.md#2026-12-26-本地复测)覆盖异常和正常交接。

## 2026-12-24 本仓库复查

[#121](https://github.com/haohaomin/cursor-byok/pull/121) 的 `2837cf50` 已合入 `2a709006`。保留模型读取时的版本记录和整写时的冲突检查。精简成功回执、补齐失败诊断后，官方 CLI 配合两种本地模型协议均拒绝过期写入，重读后成功。[测试范围与限制](issues.md#2026-12-24-本地复测)。

[#68](https://github.com/haohaomin/cursor-byok/pull/68) 的 `84e9b5da` 已合入 `46affbcf`。本地补修[子代理等待空白记录路径、错误说明为空及后台 Shell 执行器异常丢失](issues.md#2026-12-24-本地复测)。保留有效路径，区分执行器失败、取消与数字退出码。相关上游 [#245](https://github.com/leookun/cursor-byok/pull/245) 仍为 `a29f7190`，未合入原补丁。

[#49](https://github.com/haohaomin/cursor-byok/pull/49) 最终提交 `96f9605f` 已合入 `68c4dfbc`，六种模式的终端命名说明与 `4b492356` 一致。本地另补充 [Read 的路径说明和缺失文件提示](issues.md#2026-12-24-本地复测)，不替换用户请求的文件。

[#115](https://github.com/haohaomin/cursor-byok/pull/115) 的 `fbd24b7d` 已合入 `ec19eeae`，保留完整工作区目录和当前目录。本地另补齐[当前和最近浏览文件的工作区显示名](issues.md#2026-12-24-本地复测)。上游 [#484](https://github.com/leookun/cursor-byok/pull/484) 和 [#513](https://github.com/leookun/cursor-byok/pull/513) 涉及的无消息 ID 子任务另测了仅带相对路径的文件切换和重试，未重复移植。

[#133](https://github.com/haohaomin/cursor-byok/pull/133) 的 `35da7bd2` 和 [#135](https://github.com/haohaomin/cursor-byok/pull/135) 的 `f7f832da` 已纳入主线。复核 `7468d625` 的上游连接保留与 `29f12bb2` 的分流日志处理。另在本地修复 [RunSSE 晚于输入校验失败时收到超时](issues.md#2026-12-24-本地复测)。已生成的结束帧由首个订阅读取后计入日志，未订阅的请求按原期限释放。

[#70](https://github.com/haohaomin/cursor-byok/pull/70) 的 `8ef1bb30` 已合入 `e49afaf6`，保留既有计划编辑和完全省略检查点时的本地恢复。[#64](https://github.com/haohaomin/cursor-byok/pull/64) 和 [#113](https://github.com/haohaomin/cursor-byok/pull/113) 分别已合入 `d8422351` 和 `69aa9082`。复测时另修复[选回旧分支与首条消息重发时丢失模式](issues.md#2026-12-24-本地复测)，覆盖自定义子代理、显式切换和批准计划。

[#1](https://github.com/haohaomin/cursor-byok/pull/1) 的 `2cf5113b` 已合入 `1343b8af`。保留原有数据库压缩及 WAL 截断处理。本地另修复[多次清理误删会话缓存](issues.md#2026-12-24-本地复测)，重复使用的内容只存一份。仅在临时库升级和清理，未推断原库的占用来源。

[#51](https://github.com/haohaomin/cursor-byok/pull/51) 的 `ac953e6c` 和 [#52](https://github.com/haohaomin/cursor-byok/pull/52) 的 `ef467255` 分别已合入 `70c3cd3d` 和 `900294e3`。分批摘要与完整待办卡片均已保留。本地另修复[压缩后短任务丢失](issues.md#2026-12-24-本地复测)，按剩余空间保留能完整放下的任务说明。原检查点内容不变。

[#116](https://github.com/haohaomin/cursor-byok/pull/116) 和 [#117](https://github.com/haohaomin/cursor-byok/pull/117) 分别已合入 `b84a7eac` 和 `4900a768`。本地补修默认模型查询失败后无法恢复、保留文件名未拦截。两张同名图片逆序确认及 macOS Tauri 下载通过，详见 [#122 和 #480](issues.md#2026-12-24-本地复测)。服务端 907 项单测和 8 组 330 项集成测试通过。

[#12](https://github.com/haohaomin/cursor-byok/pull/12) 的 `6a490270` 已合入 `21f0b3c0`。复测 [#505 和 #290](issues.md#2026-12-24-本地复测) 时，补修 Anthropic 多段签名、正文和两次 Read 交错时的回放顺序。按[工具调用说明](https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls)核对下一轮请求，检查点恢复及追问均保持原序。

[#57](https://github.com/haohaomin/cursor-byok/pull/57) 原生 Chat 回放已合入。本地补修[插件](../server/src/plugin/sdk/protocol/openai_chat.ts)丢失显式空值和 Responses 最终快照明文的问题。仅实际目标模型 ID 末段以 `deepseek-` 开头时才跨协议回放，所有推理项必须都有完整明文。[8 组转换测试](../server/plugins/build-in/copilot-auth/openai_sse_test.ts)覆盖顺序、模型覆盖、加密项、摘要、空数组和缺少文本。五个内置插件 253 项通过。[外部 API 与原帖核对范围](issues.md#2026-12-24-本地复测)另列。

[#122](https://github.com/haohaomin/cursor-byok/pull/122) 外部 HTTP 接口转发到 Responses WebSocket 时，[协议转换](../server/src/api/byok/protocol.rs)现在保留显式思考强度和 Fast。Chat、Responses 各 4 组真实回环连接，缺省使用配置的 `low` 且不申请 Fast，显式指定时发出 `high` 和 `fast`。外部 API 测试 42 项通过，含 [#348 相关记录复测](issues.md#2026-12-24-本地复测)。

[#3](https://github.com/haohaomin/cursor-byok/pull/3) 原有 Chat 和 Responses 回归已扩展到 Anthropic，覆盖关闭思考时的子代理请求，详见 [#337 和 #346](issues.md#2026-12-24-本地复测)。服务端单测 899 项及 6 组集成测试 101 项通过，包含 30 项子任务准入测试。

与本仓库 [#45](https://github.com/haohaomin/cursor-byok/pull/45) 同属 [#99](issues.md#2026-12-24-本地复测) 的统计问题，本轮补修 Chat 流式用量被空记录覆盖。批量添加模型的功能未改动。

本仓库开放 PR 为 0。[#1](https://github.com/haohaomin/cursor-byok/pull/1) 和 [#2](https://github.com/haohaomin/cursor-byok/pull/2) 早已合入。针对清空统计后仍在运行的请求，以及首条消息经上下文注入重传的情况，分别在 `11294e8a`、`1d0e2524` 本地补修。见 [#511 和 #504 回归](issues.md#2026-12-24-本地复测)。

## 2026-12-22 合并范围

[本仓库](https://github.com/haohaomin/cursor-byok/pulls) 开始审查时有 **209 个开放 PR**（#132 至 #340）。第一批 [91866f34](https://github.com/haohaomin/cursor-byok/commit/91866f34) 纳入 196 个非草稿和 [70 个本地修复提交](https://github.com/haohaomin/cursor-byok/compare/b301e1f4...791d018a)。第二批逐项审查并纳入剩余 13 个草稿。两批合并后，全部 209 个 PR 的末次提交均可从 `a2b519a8` 追溯。

| 本仓库 PR | 处理结果 |
| --- | --- |
| [#131 压缩提示词文件](https://github.com/haohaomin/cursor-byok/pull/131) | 12 月 19 日关闭，未合并。已有[文件选择](https://github.com/haohaomin/cursor-byok/commit/2ed641c5)和[桌面设置](https://github.com/haohaomin/cursor-byok/commit/fcfe41b8)，见[使用指南](compaction-prompts.md)。 |
| [#132 从 Cursor 历史补全调用详情](https://github.com/haohaomin/cursor-byok/pull/132) | `6e204c51` 合入 `e6c342e7`。仅本机管理界面主动查询，已有记录优先。多次尝试或上下文归属不明时不推断回复。用临时数据库测试，未读取真实历史。 |
| [#133](https://github.com/haohaomin/cursor-byok/pull/133) 至 [#190](https://github.com/haohaomin/cursor-byok/pull/190) | 58 个依次依赖的 PR 经 `4021b400` 一次合入 `8366f4db`。保留有作用域的规则，按实际发送位置去重重连时的响应。 |
| [#191](https://github.com/haohaomin/cursor-byok/pull/191) 至 [#340](https://github.com/haohaomin/cursor-byok/pull/340) | 137 个非草稿逐项合并。价格保留显式覆盖，时间筛选保留毫秒精度。以 `30486be2` 统一修正测试、上下文回包顺序与跨平台构建。 |

第一批本地验证通过 Rust 格式检查和严格 Clippy。工作区 77 个测试目标共 1,839 项通过，默认跳过 58 项。另跑插件组 127 项全部通过，包含其中 56 项，余下两项需要真实 Semble 模型。Deno 247 项、前端 203 项、发布脚本 45 项、Docker 辅助脚本 4 项及 5 组浏览器回归通过。已完成 macOS 桌面调试构建。跨平台构建和发布结果见 [Actions](https://github.com/haohaomin/cursor-byok/actions)。

第一批 [CI 通过](https://github.com/haohaomin/cursor-byok/actions/runs/51060087302)。[发布工作流](https://github.com/haohaomin/cursor-byok/actions/runs/51066911326) 未能分配 macOS ARM 运行器，`v1.2.66` 保留为未公开的发布草稿。

### 第二批草稿处理结果

| PR 与审查提交 | 合并后的行为 |
| --- | --- |
| [#197](https://github.com/haohaomin/cursor-byok/pull/197) `18287e4f`、[#206](https://github.com/haohaomin/cursor-byok/pull/206) `d671de23` | 开机启动读取失败可重试，写入后回读确认。批量移动模型时锁定选择，失败后恢复可编辑状态并过滤失效模型。 |
| [#198](https://github.com/haohaomin/cursor-byok/pull/198) `7435a597`、[#314](https://github.com/haohaomin/cursor-byok/pull/314) `244bd395` | 保留时间范围两端的部分统计桶和主线的桶数上限。小窗口可选择预设或重新打开自定义筛选。 |
| [#205](https://github.com/haohaomin/cursor-byok/pull/205) `4f067e65` | 健康检查跟随监听端口，保留 IPv6 支持并在调用 curl 前拒绝无效端口。 |
| [#213](https://github.com/haohaomin/cursor-byok/pull/213) `104d901a`、[#233](https://github.com/haohaomin/cursor-byok/pull/233) `77e23100`、[#241](https://github.com/haohaomin/cursor-byok/pull/241) `edd2c17c`、[#247](https://github.com/haohaomin/cursor-byok/pull/247) `59806706` | 提高主按钮对比度。输入法处理 Escape 或切换缓存页面时保留草稿，保存受阻时标明超限的提示词文档。 |
| [#287](https://github.com/haohaomin/cursor-byok/pull/287) `e12fc067`、[#323](https://github.com/haohaomin/cursor-byok/pull/323) `f30d2aee`、[#338](https://github.com/haohaomin/cursor-byok/pull/338) `4455c498` | 模型组调整优先级后保留键盘焦点。按来源索引查找模型，避免每次输入都扫描整个目录。 |
| [#315](https://github.com/haohaomin/cursor-byok/pull/315) `42e8b3d4` | Semble 在同一目录写入临时文件并原子替换缓存，写入或替换失败时自动清理临时文件。 |

第二批本地验证通过 Rust 格式检查、严格 Clippy、Semble 76 项、概览 9 项、前端 224 项、13 组浏览器回归和 macOS 桌面调试构建。浏览器使用合成数据，概览筛选覆盖 4 种语言及 4 种窗口宽度。Docker 辅助脚本 6 项通过，本机未安装 Docker，未启动真实容器。

[合并前评审](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-17-pr360-131-132.md)记录了 #131 和 #132 的初始风险。[工作状态](work-status.md)保留历史验收范围。正式安装包及时间以 [GitHub Releases](https://github.com/haohaomin/cursor-byok/releases/latest) 为准。

## 已进入主线的相关修复

| 来源 | 已交付的范围 | 验收边界 |
| --- | --- | --- |
| 本仓库 [#130](https://github.com/haohaomin/cursor-byok/pull/130) | 12 月 10 日合入 [b13b58f0](https://github.com/haohaomin/cursor-byok/commit/b13b58f0)，跨连接接管保留已接受输入。后续 [恢复修复](https://github.com/haohaomin/cursor-byok/commit/b8a918ad)覆盖重传和摘要交接。 | 已随 v1.2.67 发布，真实断网和客户端崩溃待验。 |
| 上游 [#245](https://github.com/leookun/cursor-byok/pull/245)、[#375](https://github.com/leookun/cursor-byok/pull/375)、[#424](https://github.com/leookun/cursor-byok/pull/424) | 独立补齐角色目录、任务状态、停止后的结果和旧检查点恢复。 | 本地 CLI 父子双向发信已复测，桌面、云端和完整项目编排待验。 |
| 上游 [#378](https://github.com/leookun/cursor-byok/pull/378)、[#354](https://github.com/leookun/cursor-byok/pull/354) | 压缩时保留任务、计划、实时输入和最新上下文，限制跨批重试。 | 原账号的长会话和摘要质量待验。 |
| 上游 [#421](https://github.com/leookun/cursor-byok/pull/421)、[#423](https://github.com/leookun/cursor-byok/pull/423) | 续修 Responses 多段输出和工具参数配对、Anthropic 拒绝与截断处理。 | [协议回归](https://github.com/haohaomin/cursor-byok/commit/fd387753)已合入，原网关行为仍需样本。 |

## 上游变更

[上游仓库](https://github.com/leookun/cursor-byok)已归档。2026-12-26 通过 GitHub GraphQL 核对上游 105 条开放 Issue 和 **42 个开放 PR**，编号与清单一致，PR 最新提交均与当日索引相同，无草稿。本仓库有两条开放致谢，无开放 PR。

### 2026-12-26 本地复测

- [#484](https://github.com/leookun/cursor-byok/pull/484) 的 `ea5864a2`、[#513](https://github.com/leookun/cursor-byok/pull/513) 的 `87ee81dc` 和 [#515](https://github.com/leookun/cursor-byok/pull/515) 的 `ef0bd94b` 均未覆盖[从队列投递无消息 ID 的子代理追问](issues.md#2026-12-26-本地复测)。本地独立补齐。首条指令在启动与运行时的标识不同，重发时以原始消息的保存结果为准。原补丁未合入。 三个 head 均无检查记录，上游均显示可合并。本地另补齐回合结束后的重传识别和重连附件。模拟客户端已验证单个父工具调用头、独立投递确认和同文新轮次，原 Windows 客户端仍待验证。

队列追问修复的 1,319 项测试通过。回合结束后的重传另通过 1,211 项测试。格式检查和 Clippy 通过。

### 2026-12-25 本地复测

- 针对 [#484](https://github.com/leookun/cursor-byok/pull/484) 和 [#513](https://github.com/leookun/cursor-byok/pull/513) 涉及的无消息 ID 子任务，本地补修[同一轮结束后换方式重发附件](issues.md#2026-12-25-本地复测)，未合入上游补丁。16 组回放均在重启后核对了下一次模型请求的历史前缀。另测 Chat 和 Responses 各一组图片数据与 ID 不符的输入，均报告校验错误，未再次调用模型。去重时不向客户端请求数据块，只有 ID 时按原始字节的摘要比较，无法识别数据块内部的编码差异。

947 项服务端单测和 8 组集成测试共 1,274 项通过，格式检查与 Clippy 通过。

### 2026-12-24 本地复测

- 复核 [#484](https://github.com/leookun/cursor-byok/pull/484) 和 [#513](https://github.com/leookun/cursor-byok/pull/513) 的无消息 ID 场景，补齐[子代理结束后通过同一连接重发](issues.md#2026-12-24-本地复测)。已结束的轮次没有实时消息接收端。服务端比较本轮已接收的指令和正文数据块 ID，无需向客户端重新请求正文。本地独立修复，未合入原补丁。945 项单测和 8 组集成测试共 1,272 项通过，格式检查和 Clippy 通过。

- 上游 [#484](https://github.com/leookun/cursor-byok/pull/484) 的 `ea5864a2` 和 [#513](https://github.com/leookun/cursor-byok/pull/513) 的 `87ee81dc` 仍开放。本地沿用 [#2](https://github.com/haohaomin/cursor-byok/pull/2) 在中断工具前识别重发的处理，补齐[无消息 ID 的子代理首条指令跨入口重发](issues.md#2026-12-24-本地复测)。只在本轮比较实时消息 ID，保留原检查点和已有的选区、附件判断。未移植上游补丁。8 组集成测试共 324 项通过。Semble 搜索样例放在仓库的 `target/` 下时少一次文件收集，改用系统临时目录后重跑 944 项单测全部通过。格式检查和 Clippy 通过。

- [#421](https://github.com/leookun/cursor-byok/pull/421) 涉及的 Responses 路径另补[工具与正文或推理共用输出项 ID 的回归](issues.md#2026-12-24-本地复测)。原生接口与插件均保留合法的 `call_id` 配对。三组协议测试共 69 项、五个内置插件共 261 项通过。

- [#375](https://github.com/leookun/cursor-byok/pull/375) 的 `50620d9a` 仍开放。沿用本仓库 #20 已合入的继续提示，本地补修[旧检查点的工具全部恢复后跳过继续提示](issues.md#2026-12-24-本地复测)。[重启回归](../server/tests/issue172_repro/disconnect.rs)验证提示归当前请求，工具结果只保留一次。与 #378、#460 合测了压缩后失败再继续待办的 6 组场景。服务端单测和 18 组集成测试共 1,455 项通过，格式检查与 Clippy 通过。

- [#460](https://github.com/leookun/cursor-byok/pull/460) 的 `98d57a0a` 仍开放。沿用成功结束且缺少用量时才估算的规则。本地另补修[流内报错漏计实际用量](issues.md#2026-12-24-本地复测)，保留失败分类和自动重试。未重复合入上游补丁。
  另修复[客户端传入零窗口](issues.md#2026-12-24-本地复测)导致模型调用前压缩失败的问题。200K 仅作缺少有效容量时的检查点显示值。

- [#293](https://github.com/leookun/cursor-byok/pull/293) 面向上游 main，已关闭未合并。GitHub 报告的 `b7da7cc0` 仍无法取得，提交接口返回 422，未见可核对的 CI。实际 Git 引用仍为 `e3f26f8f`，4 个文件全在已移除的 Go 后端。当前 Rust 服务使用官方 CLI 的 ACP 模式和模拟 Chat、Responses，命令等待设置为 1 秒，审批停留 4 秒后分别允许、取消或拒绝。6 组均未提前续答。允许时只写入一次标记，拒绝时只返回一次拒绝结果，取消时没有继续调用模型。各组重启后追问均未重跑，模型历史前缀一致。与 [#155 的实机和长时验证](issues.md#完整清单)范围分开，不移植旧计时逻辑。

- [#484](https://github.com/leookun/cursor-byok/pull/484) 的 `ea5864a2` 和 [#513](https://github.com/leookun/cursor-byok/pull/513) 的 `87ee81dc` 均面向上游 main，仍开放，未见当前提交的 CI 结果。前者有一项批准，按原始消息计算 ID，内联文本和数据块引用会得到不同 ID。后者未见评审，计算 ID 时没有包含选区，换附件可能被当成重试。保留本仓库的父请求头处理和连接回收，按模型收到的[附件文本识别重试](issues.md#2026-12-24-本地复测)。切换传输方式 6 组、清理后重发 8 组通过，未重复合入补丁。
  复核 #513 对运行中追问的处理，在本地复现[子代理追问缺少消息 ID 时整轮中止](issues.md#2026-12-24-本地复测)。仅为子代理补 ID，沿用首条输入识别正文、选区和附件的方法。同轮重传只交付一次，新一轮仍可再次发送相同内容。普通会话保留原校验。服务端单测与 22 组集成测试共 1,560 项通过，格式检查和 Clippy 通过。

- [#378](https://github.com/leookun/cursor-byok/pull/378) 的 `1b29c79f` 仍开放，未见评审及 CI 结果。与 [#373](issues.md#2026-12-24-本地复测) 合测压缩后立即报错再恢复待办。两种协议、两种任务状态、带或不带客户端检查点，共 8 组通过。保留本仓库摘要失败时不覆盖原历史的处理，未合入原补丁。

- [#296 关联的 hainuoli/cursor-byok PR #21](https://github.com/hainuoli/cursor-byok/pull/21) 的 `ce803c83` 已在该仓库合入 `0865ab87`，共 7 个文件，检查通过。该补丁在限制卡片大小前保存完整文件。本仓库已有独立的[快照记录](../server/src/cursor/checkpoint/files.rs)，未重复移植。本地另修复[大文件历史卡片漏显示、空差异误报、跨文件快照错配和同批写删乱序](issues.md#2026-12-24-本地复测)。快照格式不变，客户端未返回有效路径时，模型和卡片均显示请求路径。
- [#354](https://github.com/leookun/cursor-byok/pull/354) 的 `b8c7696c` 仍开放，无审查意见和 CI 结果。继续沿用[完成时限制工具结果的方案](history/pull-requests/2026-11-29-pr354-current-review.md)。本地独立补修 [EditNotebook 回执](issues.md#2026-12-24-本地复测)，保留 Review 的文件快照。仅影响之后成功的笔记本编辑，不重新截断已存历史，未合入原补丁。
- [#512](https://github.com/leookun/cursor-byok/pull/512) 的 `08f5c335` 仍开放，本仓库 [#103](https://github.com/haohaomin/cursor-byok/pull/103) 已在 `b4076482` 合入独立实现。补修[网页请求的中断处理](issues.md#2026-12-24-本地复测)。[模拟自动审批](../server/src/cursor/tools/auto_review/tests.rs)放行 WebFetch 后仍等待客户端回执，确认后成功读取当前对话缓存。
- [#378](https://github.com/leookun/cursor-byok/pull/378) 和 [#510](https://github.com/leookun/cursor-byok/pull/510) 相关复测。[Copilot 插件](../server/plugins/build-in/copilot-auth/copilot_test.ts)将流内失败交给宿主，原有 HTTP 建连重试不变。[Codex WebSocket](../server/plugins/build-in/codex-auth/websocket_test.ts) 区分超限、401、普通 429 和额度耗尽，保留重置时间。内置 Codex 插件版本调整为 0.1.15，旧缓存会在安装时更新。五个内置插件 261 项、服务端单测 907 项、9 组集成测试 195 项通过。见 [#373 和 #174](issues.md#2026-12-24-本地复测)。
- 上游 [#237](https://github.com/leookun/cursor-byok/pull/237) 的 `ef060ea5` 仍开放。本仓库 [#24](https://github.com/haohaomin/cursor-byok/pull/24) 已在 `4e90dce8` 合入独立实现。本轮补修模型选择期间超时失效、普通标题请求等待插件加载。见 [#223 本地复测](issues.md#2026-12-24-本地复测)。
- [#423](https://github.com/leookun/cursor-byok/pull/423)（`ba7bf466`）在本地补测工具块内混入签名、迟到签名、重复索引和重复开始四种异常。分别搭配普通工具完成、拒绝、长度截断，[12 组回放](../server/tests/anthropic_refusal.rs)均不交付工具，保留用量。服务端 902 项单测与 11 组集成测试 296 项通过。
- [#437](https://github.com/leookun/cursor-byok/pull/437)、[#466](https://github.com/leookun/cursor-byok/pull/466)、[#497](https://github.com/leookun/cursor-byok/pull/497) 相关的[旧安装刷新测试](../server/src/plugin/builtin.rs)已覆盖主线缓存版本。Google、Codex、Grok 的内置插件版本分别更新为 `0.1.15`、`0.1.14`、`0.1.10`。本轮服务端单测 902 项、10 组集成测试 192 项和 5 个插件 260 项通过，未发布。
- [#437](https://github.com/leookun/cursor-byok/pull/437) 的 Google 插件复测扩展到 [#126、#470、#440 和 #99](issues.md#2026-12-24-本地复测)。按 [Google 返回字段说明](https://ai.google.dev/api/generate-content)区分拒绝、模型工具错误、长度截断和正常完成，保留分帧用量。另按[并行工具规则](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/thought-signatures)核对签名和调用结果顺序。20 项插件调用测试、9 项宿主 Google 测试通过。没有调用真实账号。
- [#421](https://github.com/leookun/cursor-byok/pull/421) 追加 Responses 工具与未完成正文、推理混排的回归。即使顶层状态为完成，仍核对各项状态，插件对矛盾回包不确认 WebSocket 续接。见 [#379 和 #102](issues.md#2026-12-24-本地复测)。
- [#514](https://github.com/leookun/cursor-byok/pull/514) 补测 Responses WebSocket 模型连通性。控制服务发送的首帧未携带缓存键，非空指令和独立请求也已核对，见 [#88](issues.md)。
- [#423](https://github.com/leookun/cursor-byok/pull/423) 复测覆盖拒绝后不执行工具、保留已收到的用量。另补修同一流中后到的缓存计数，见 [#99 统计回归](issues.md#2026-12-24-本地复测)。仅用模拟 Anthropic 服务。
- #360 单实例再次启动还覆盖了退出期间的行为。服务已开始关闭时，第二次启动和托盘打开均不再创建窗口。见 [#314 原生菜单复测](issues.md#2026-12-24-本地复测)。
- [#420](https://github.com/leookun/cursor-byok/pull/420) 和 [#447](https://github.com/leookun/cursor-byok/pull/447) 的 MCP 参数部分沿用主线实现。[整数约束](../server/src/cursor/compile/context.rs)和 [#199 空 required](../server/src/cursor/compile/tool_schema_tests.rs)在本地复测通过。另为 [#482](issues.md#2026-12-24-本地复测) 补充流式错误中的工具名。模型接口、工具声明、错误处理及后台任务相关测试共 242 项通过，包含与 #421 重叠的协议测试。未验证原网关。
- [#421](https://github.com/leookun/cursor-byok/pull/421) 分段正文补全。插件在正文仅由 `response.content_part.done` 补齐时，预期“甲一乙二”只收到“甲”。[插件 SDK](../server/src/plugin/sdk/protocol/openai_responses.ts)现与服务端按输出位置和分段位置补齐，重复回包不重发，推理内容不进入正文。另补 [#379 冲突回归](issues.md#2026-12-24-本地复测)。五个内置插件共 248 项 Deno 测试、127 项宿主插件测试和 65 项 Responses 测试通过。未连接真实供应商。
- [#484](https://github.com/leookun/cursor-byok/pull/484) 的父请求头不完整和子任务缺消息 ID 已有处理。本轮另复现 [#477 正文丢失](issues.md#2026-12-24-本地复测)，本地按实际正文识别重试。模拟客户端回传数据时，[缺失或内容不符](../server/tests/user_hook_context/live/startup_failure.rs)均在调用模型前终止，[新连接替换旧请求](../server/tests/user_hook_context/live/handoff.rs)后仅新请求进入模型。未移植原补丁，未验证原帖 Windows 窗口。
- [#345](https://github.com/leookun/cursor-byok/pull/345) 的全局规则在 `211205a2` 补修同文技能遮挡，见 [#55](issues.md#2026-12-24-本地复测)。另在[临时规则目录](../server/src/cursor/services/knowledge/mod.rs)复现上游限量返回 1 条导致本地 2 条变 1 条。修后依次请求完整列表、1 条和 0 条，重新打开目录仍有 2 条，返回的正文可更新。只有完整列表才清理缺失的已同步记录。[存储测试](../server/src/cursor/services/knowledge/store.rs)核对手写文件、同名冲突、本地临时规则和 Git 来源保留，已删除的远端记录可清理。仅用模拟上游，未操作正式规则目录。
- [#474](https://github.com/leookun/cursor-byok/pull/474) 的定时代理检查还需要覆盖两次检查之间新建的连接池。本地在 [HTTP 客户端](../server/src/network.rs)和 [WebSocket 客户端](../server/src/network/websocket.rs)共用创建时的代理核对逻辑，已有连接仍按两秒间隔复查。[#508 回归](issues.md#2026-12-24-本地复测)使用子进程环境变量和两个本机代理。
- [#360](https://github.com/leookun/cursor-byok/pull/360) 再次核对时，Git 引用和 GitHub API 均指向 [`1c0a5046`](https://github.com/komeadanagito/cursor-byok/commit/1c0a50469e894b6eb444270677a70cad51d0c48f)。它和[前次记录](https://github.com/komeadanagito/cursor-byok/commit/dc728a0a58c65f5c13935857de8d8c388a002e52)的提交历史分叉，两端的文件树均为 `18d5234e702a4aae3f1587368ee2fc70330343a2`。未发现新的代码差异。最新提交没有可见的 CI 结果，保留已复测的范围。

- [#360 前次对照新增 26 个提交](https://github.com/leookun/cursor-byok/compare/9685250645e82543d30c149609dd9c0e4ac5d40a...dc728a0a58c65f5c13935857de8d8c388a002e52)。本轮复测单实例启动和列表排序。[桌面入口](../apps/desktop/src-tauri/src/desktop.rs)在 `1429611e` 将窗口查询和创建安排到主线程执行，避免与初始化并发。未移植整包，未验证其他平台或低内存白屏。
- macOS ARM 调试版使用独立应用标识和数据目录。开启静默启动，持有 SQLite 写锁，等单实例监听建立后再次启动，再释放锁。按主进程统计可见窗口，修前在服务就绪后仍为 0，需再手动打开。修后提前手动打开一次（重复测两组）或连续打开两次，均为 1。纯静默和重复自启动均为 0。五组在就绪后再手动打开均为 1。
- #360 的 `a187c205` 涉及行高重测。[渠道排序回归](../apps/desktop/tests/browser/channel-row-order.check.js)用 512 个模拟模型，在 820、1080、1350 像素宽度下移动模型。基线 `313c90e4` 上未移动渠道的间距从 16 像素变为 27、56、56 像素。[虚拟列表](../apps/desktop/src/shared/virtual/VirtualListEngine.tsx)在行顺序或预估高度变化时重新测量已挂载行，键盘移动和拖放还原后均保持 16 像素。未调整窗口尺寸。
- [#245](https://github.com/leookun/cursor-byok/pull/245) 的 `a29f7190` 仍开放，目标分支为 main，未见评审和 CI 结果。现有 Rust 实现在 `8b532029` 补修 Shell 等待及 CLI 续发回执。本轮另修复[运行中追问丢失追加历史](issues.md#2026-12-24-本地复测)，重传与重启后不重复执行旧工具。另补修 [CLI 子任务回执](../server/src/cursor/tools/await_task/cli.rs)，双协议 8 组 ACP 复测通过。复用调用 ID 的两组另核对[参数错误卡片](../server/tests/tool_round/task.rs)与原任务回执互不覆盖。未移植旧版编排补丁。现按 Cursor 3.34.8 的卡片协议，独立实现 [CLI 父会话给运行中的后台子代理发信](../server/src/cursor/tools/send_to_agent.rs)。[16 组 ACP 回放](issues.md#2026-12-24-本地复测)覆盖读取期间排队、跨会话拒绝、只读角色和复用调用 ID 连续发信。另补齐[本地后台子代理向父会话汇报](../server/src/store/cli_reports.rs)，双协议 14 组 ACP 固定回包通过，覆盖等待和生成期间投递、重启后按序读取及发送失败后继续执行。另修复[子代理早于父任务回执连接时无法汇报](issues.md#2026-12-24-本地复测)，双协议 10 组回放通过。回执延迟 3 秒时仍只投递一次，前台强制发送被拒绝。仍未验收桌面或云端 Projects。
- [#466](https://github.com/leookun/cursor-byok/pull/466) 和 [#497](https://github.com/leookun/cursor-byok/pull/497) 相关额度展示复测发现 Google 窗口取整过早、Codex 重置时间可能无法反序列化。`6b9be848` 本地修复并核对持久化及四种语言的展示，见 [#191 回归](issues.md#2026-12-24-本地复测)。未操作真实账号或重置卡。

## 历史评审

下方按日期保留历史评审，原有 CI、冲突判断和合并建议只适用于记录中的版本。对比基线见 [10 月 27 日快照](history/pull-requests/2026-10-27.snapshot.json)。

> 之前投稿的 #487、#500、#501 因用户要求删除源分支而关闭，均未合入上游；修复提交保留在本 fork main。评论尝试被归档只读的 403 拒绝，见 [回复记录](history/pull-requests/2026-10-27-community-replies.md)。

## 2026-12-04 上游 PR #193：网络组合补丁审查

原函数隔离探针 1 通过、2 失败：带端口的 IPv6 回环地址误判、普通 Responses 输出预算被删除。旧统计 JSON 路径已被当前 SQLite 替代；不原样采用组合补丁。原生 Responses WebSocket 已在独立分支实现，1024 项工作区及外部 API 补修后的 52 项入口回归、前端/桌面和浏览器通过，最终分支/PR/主线 CI 全部通过，PR #122 已合入，v1.2.59 已发布并完成 20 项资产、7 份签名和三个更新清单核验；Codex/ChatGPT 插件 WebSocket 已经 PR #124 合入并随 v1.2.61 发布，最终跨平台 CI、20 项资产、7 份签名和三个更新清单核验通过；[插件续修](history/pull-requests/2026-12-04-pr193-plugin-websocket.md)。MCP 网关已由 PR #125 独立实现并合入，15 项 MCP 回归、1045 项本地全工作区、十组浏览器与最终分支/PR/主线/Docker CI 通过，v1.2.62 四平台发布及资产/签名/清单已核验；[网关实现](history/pull-requests/2026-12-05-pr193-mcp-gateway.md)。原组件的 Origin/Host 缺口已有隔离复现；[MCP 采用复核](history/pull-requests/2026-12-05-pr193-mcp-audit.md)。当前客户端动态 MCP 不能代替后者。[原生 WS 实现](history/pull-requests/2026-12-04-pr193-responses-websocket.md)。[逐项采用决定](history/pull-requests/2026-12-04-pr193-network-audit.md)。

## 2026-12-04 上游 PR #194：渠道管理与模型发现

模型发现边界已由 PR #119 / v1.2.56 交付；渠道身份、空渠道、发布选择、排序/移动、批量推理、目录测速和版本 2 备份已由 [PR #120](https://github.com/haohaomin/cursor-byok/pull/120) 独立实现并随 v1.2.57 发布。已补修缺字段备份重置选择和缓存子代理选择校验；最终分支/PR/主线 CI、四平台发布及 20 项资产、7 份签名、三个更新清单通过。旧 Go/Vue 补丁不整体采用，真实 Cursor/供应商未验收。[发现边界](history/pull-requests/2026-12-04-pr194-discovery-bounds.md) · [渠道实现与证据](history/pull-requests/2026-12-04-pr194-channel-management.md)。

## 2026-12-04 上游 PR #492：辅助请求日志隔离

Claude 订阅 OAuth 插件不采用；当前官方认证规则限制第三方应用提供此类登录及凭据转接。通用宿主缺陷已独立复现并修复：普通辅助请求不再抢占模型记录或保存令牌正文，模型流仍按原契约记录。两项基线失败已转绿，970 项工作区、49 项额外插件生命周期、Clippy 与格式检查通过；最终跨平台 CI 通过，PR #118 已合入，v1.2.55 已发布并完成 20 项资产、7 份签名与三个清单核验。[采用范围与证据](history/pull-requests/2026-12-04-pr492-auxiliary-recording.md)。

## 2026-12-04 上游 PR #196 / Issue #36：Ctrl+K 入口

固定 head `f5c76d330068d` 不采用：当前 Cursor 3.31.15 已把编辑器/终端 Ctrl/Cmd+K 和旧生成命令重定向到 Agent，补齐旧 Go/Vue RPC 不能单独恢复独立快改界面。两个原生包的 12 项隔离函数探针和两项选区传输合成测试通过；真实快捷键、选区插入和模型处理尚未验收。原独立行内快改、终端生成及专用模型选择器仍未提供，#36 保持未完成；本轮没有生产代码改动。[采用决策与证据](history/pull-requests/2026-12-04-pr196-current-cmdk.md)。

## 2026-12-04 上游 PR #483 CodeBuddy CN

已按当前 API 2 适配插件并独立实现宿主动作认证恢复、每日调度及批量 UI；原补丁新增三项提示词/输出预算失败已修复，四条轮换后故障路径验证新凭据保留。33 项 CodeBuddy Deno、113 项宿主和八组浏览器回归通过；最终主线 Linux 工作区 924 项通过；[PR #111](https://github.com/haohaomin/cursor-byok/pull/111) 和 [PR #112](https://github.com/haohaomin/cursor-byok/pull/112) 已通过完整 CI 并合入，随 v1.2.49 发布核验，桌面构建和真实账号验收状态见 [最新记录](history/pull-requests/2026-12-04-pr483-codebuddy.md)。

## 2026-12-04 上游 PR #208：逐模型系统提示词

已按当前架构独立实现，通过 [PR #110](https://github.com/haohaomin/cursor-byok/pull/110) 合入并随 v1.2.48 发布。最终 CI、四平台产物及资产/更新签名核验通过；真实 Cursor/供应商验收仍待完成。[实现与验证](history/pull-requests/2026-12-04-pr208-model-system-prompts.md)。

## 2026-12-03 上游 PR #343：运行时压缩提示词续修

按维护者最终四文件范围复核，自动创建文件和配置 UI 不属于待办。当前 fork 的可选文件覆盖已由 #17 发布；本轮补修自动压缩未使用编译器文件来源、未替换模型名占位符，保留各路径既有默认提示词。审查补齐读取失败时已接收消息的保存，908 项工作区回归、Clippy 与格式检查通过，最终分支/PR CI 与主线 CI 全部通过，#108/#109 已合入并随 v1.2.47 发布，20 项资产、7 份签名和三个更新清单核验通过；真实 Cursor/供应商未验收。[续修与范围更正](history/pull-requests/2026-12-03-pr343-compaction-runtime.md)。

## 2026-12-03 上游 PR #353：自动压缩预留设置

保留 10% 自动默认值，新增精确固定预留和清空恢复；每个新 Run 固定设置，保留实际输出预算，超限时明确报错并保留历史。独立实现由 [PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 合入，904 项本地工作区回归、浏览器十组、最终 PR/主线 CI 通过；v1.2.46 已发布并完成资产、签名和更新清单核验。真实 Cursor/供应商仍待验收。[实现与证据](history/pull-requests/2026-12-03-pr353-compaction-reserve.md)。

## 2026-12-03 上游 PR #510：GitHub Copilot 内置插件

固定 head `2d882ea88e8e` 已按当前 API 2 独立移植 Copilot 设备码 OAuth、模型发现、Responses/Chat 路由、token 续期、重试和额度冷却；补充 `model_max_prompt_tokens_exceeded` 到现有自动压缩识别。原补丁不直接应用，旧压缩上下文已由当前主线覆盖。24 项 Deno、内置插件发布式加载和 18 项压缩回归通过；本 fork [PR #105](https://github.com/haohaomin/cursor-byok/pull/105) 已合入，主线 CI 和自动发布均成功，v1.2.44 的 20 项资产、7 份签名及三个更新清单已核验。真实 GitHub/Copilot 账号、Cursor UI、付费模型和安装包交互仍未验收。[实现与证据](history/pull-requests/2026-12-03-pr510-copilot.md) · [结构化证据](history/pull-requests/2026-12-03-pr510-copilot-evidence.json) · [发布证据](history/releases/2026-12-03-v1.2.44-evidence.json)。

## 2026-12-03 上游 PR #491：本机 Agent 管理接口

固定 head `c6373fcc30a6` 不原样采用；按当前路由和持久化架构独立实现默认关闭的应用 API，保留回环限制、密钥验证和原生插件安装审批。9 项新增回归、858 项工作区回归及合成浏览器检查通过；已由本 fork [PR #104](https://github.com/haohaomin/cursor-byok/pull/104) 合入，完整分支和主线 CI 通过；v1.2.43 已发布并完成资产/签名/清单核验。[实现与边界](history/pull-requests/2026-12-03-pr491-app-api.md) · [使用说明](app-api.md)。

## 2026-12-03 上游 PR #512 / Issue #389 自动审批

固定 head `08f5c335c6a0` 已完成隔离审查：原 12 项测试通过，新增契约检查 1 通过、6 失败，复现动作截短、异常结束仍放行和审批请求早于卡片三类问题。**不原样采用。独立实现已由本 fork PR #103 合入，849 项本地回归、Clippy 和最终分支/PR/主线 CI 全部通过；v1.2.42 已发布并完成资产/签名/清单核验，真实 Cursor 仍待验收。** [实现与限制](history/issues/2026-12-03-issue389-auto-review.md)。 [审查与复现](history/pull-requests/2026-12-03-pr512-auto-review-audit.md)。

当前 Cursor 3.31.15 的只读静态核对已补齐双开关、实际沙箱策略、阻止后明确重试人工审批、Ask 只读和强制提示 Hook 的约束。Exec 分类消息存在不等于 BYOK 有可用分类后端；[静态契约与证据](history/pull-requests/2026-12-03-pr512-native-contract.md)。

## 2026-12-03 上游 PR #497 续修

#90–#96 已随 v1.2.36–38 发布核验；#97 管理页刷新、#98 发布流程修复和 #99 最近重置卡到期展示已随 v1.2.40 发布。#99 主线 CI `46934260764` 通过；发布 `46938015164` 在 macOS ARM 运行器容量问题后仅重跑失败作业，attempt 2 成功。20 项资产、7 份签名和三个更新清单实际核验通过，该次核验版本为 v1.2.40。[发布证据](history/releases/2026-12-03-v1.2.40-evidence.json)。

持久化当前账号和输出前自动切换已由 [PR #100](https://github.com/haohaomin/cursor-byok/pull/100) 合入 main（`295f5d1`），本地 826 项工作区回归、100 项 Deno 宿主测试（与工作区重叠）、前端和桌面构建通过，最终 PR/主线 CI 通过，v1.2.41 已发布并完成 20 项资产、7 份更新签名和三个更新清单核验；真实账号与原生 Cursor 验收仍待完成。该功能不包含在 v1.2.40 中。[实现与证据](history/pull-requests/2026-12-03-pr497-account-choice.md)。

## 2026-12-02 上游 PR #466 额度窗口

在当前 API 2 独立实现 5 小时/每周窗口，保留零值、未知窗口及重置时间；刷新错误不覆盖额度，额度刷新和令牌轮换不提前解除推理冷却。53 项 Google、75 项宿主插件、类型和 Clippy 检查通过。PR #89 已合入（`c8891e0`），审查补齐部分窗口、禁用状态和登录/导入取消；最终分支/PR/主线跨平台 CI 通过，v1.2.35 已发布并核验全部资产，真实 Google 账号和 UI 未验收。[实现与证据](history/pull-requests/2026-12-02-pr466-quota-buckets.md)。

## 2026-12-02 上游 PR #378：采用范围收尾

当前 main 的 49 项压缩、预算及重复压缩回归通过。检查点发布、跨 Run 用量和输出预算已由 PR #71/#72/#73 独立修复并发布；其他适用行为已有实现。固定参数和有损摘录兜底不采用，不再重复移植旧架构补丁。Issue #373 保留真实 Cursor/供应商验收项，本轮只有文档变更。[逐项对照与证据](history/pull-requests/2026-12-02-pr378-current-audit.md)。

## 2026-12-02 本 fork PR #88：Hook 附加上下文交付

客户端已发送的 Hook 附加上下文原先被结果编解码丢弃，Shell 在退出事件后也可能在 StreamClose 前发送尾部通知。PR #88（`5066957`）按 Exec 生命周期收集、去重并交付上下文，跨编辑读写、错误、取消、检查点和图片结果保持一致；已随 v1.2.34 发布。806 项本地回归、分支/PR/主线跨平台 CI 和 Codex 审查通过，20 项资产、7 份签名和 3 个更新清单核验通过。真实 Cursor Hook、Agent Store 冲突生成和 UI 仍未验收。[记录](history/issues/2026-12-01-issue244-hook-context.md) · [发布证据](history/releases/2026-12-02-v1.2.34-evidence.json)。

## 2026-12-01 Issue #244 Agent Store 挂载上下文

当前客户端报告的挂载路径、类别、别名和只读属性原先被上下文编译丢弃；新增 request-context 投影及重启、前缀、卸载和自动压缩回归。PR #87 已合入（`f5718e5`），主线 CI 1068 passed / 31 ignored，随 v1.2.33 发布；真实挂载、权限/冲突执行和云端跨代理仍待实现。[记录](history/issues/2026-12-01-issue244-agent-stores.md)。

## 2026-12-01 上游 PR #293 审批等待

当前 Rust 链路未复现旧 Go 审批计时问题，不采用原补丁。新增六项协议回归通过，相关工具/transport 共 55 项通过，PR #86 已合入，最终分支/PR CI 与 Codex 审查通过（工作区 785 passed / 31 ignored）；主线 CI 和 v1.2.32 发布资产核验通过；等待不提前完成，拒绝、取消及明确断流只处理一次。API head 与实际 PR Git ref 不一致，审查绑定可取得的 `e3f26f8`；2026-12-05 已用真实 Cursor UI + 本地脚本 Provider 补齐短时等待、批准和拒绝；取消/断流仍只有协议证据，#155 的摘要重叠故障继续保留。[协议证据](history/pull-requests/2026-12-01-pr293-shell-approval.md) · [实机续验](history/issues/2026-12-05-issue155-real-approval.md)。

## 2026-11-30 上游 PR #360 OAuth 轮询

新增四项合成响应回归：当前 fork 的明确拒绝和 HTTP 错误 token 处理三项失败；原候选还在取消后重试，四项失败。当前 API 2 已独立修复并由 PR #85 合入 main，26 项 Codex 测试、完整 PR CI 和 Codex 审查通过；重复分支 macOS 检查因运行器容量不足取消，主线 CI 已在重跑未获运行器的 macOS 任务后通过，v1.2.31 已发布并完成全部资产核验；未进行真实账号/宿主请求验收。[证据与边界](history/pull-requests/2026-11-30-pr360-oauth-boundaries.md)。

## 2026-11-30 上游 PR #360 连接复用

已复现当前插件逐请求新建连接，以及候选缓存漏掉环境代理变化；按现有 NetworkClients 独立实现。72 项插件、2 项代理集成、9 项网络专项及工作区 Clippy 通过；PR #84 已合入，最终分支/PR/主线 CI 与 Codex 审查通过，v1.2.30 已发布并完成全部资产核验；真实 OAuth/UI 和性能基准未验收。[修复与边界](history/pull-requests/2026-11-30-pr360-plugin-pooling.md)。

## 2026-11-30 上游 PR #447 / #483

#447 的首次路由等待修复经本 fork [PR #81](https://github.com/haohaomin/cursor-byok/pull/81) 合入并随 v1.2.27 发布；最终 CI/复审和全部资产核验通过，真实客户端待验收。[记录](history/pull-requests/2026-11-30-pr447-bidi-startup.md)。#483 当前固定 head 的 25 项原测试通过，新增三项失败回归复现轮换凭据在后续 503 时不返回保存；宿主调度、API 2 适配及真实账号尚未完成，不原样采用。[审查](history/pull-requests/2026-11-30-pr483-credential-failure.md)。

## 2026-11-30 上游 PR #479 与历史状态复核

#479 的免费服务不采用；通用无账号插件管理修复已由本 fork [PR #80](https://github.com/haohaomin/cursor-byok/pull/80) 合入，随 v1.2.26 发布并完成资产核验。[审查与边界](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)。#343/#345 当前已有实现，分别通过 PR #17/#22 合入并随 v1.2.1 发布；四项提示词与五项规则回归通过，无需重复移植。

## 2026-11-30 上游 PR #495 自定义插件安装

本 fork [PR #79](https://github.com/haohaomin/cursor-byok/pull/79) 已合入 main（`b5408cb8`），并随 v1.2.25 发布。68 项插件专项、771 项工作区回归、Clippy、前端检查、macOS debug 构建、分支/PR/主线跨平台 CI 通过；Codex 最终复审无未解决发现。20 项资产、7 份签名与三个更新清单已下载核验；原生目录选择与第三方真实账号尚未验收。原共享暂存目录补丁不采用，在当前 API 2 独立实现；[记录](history/pull-requests/2026-11-29-pr495-custom-plugin-install.md)。

## 2026-11-29 上游 PR #466 账号与限流部分

限流时间及端点重试已另行复现和修复，26 项 Google 插件测试、53 项宿主插件测试（含内置安装/升级加载）、Clippy 通过，[PR #76](https://github.com/haohaomin/cursor-byok/pull/76) 最终分支/PR CI 与 Codex 复审通过，已合入 main（`5458edd`），已随 v1.2.23 发布，主线 CI 和资产/签名/更新清单核验通过；[续修记录](history/pull-requests/2026-11-29-pr466-google-retry.md)。五小时/每周配额桶在 2026-12-02 已由 PR #89 合入并随 v1.2.35 发布核验，真实账号验收仍未完成，见上方续修记录。

基于来源 head `1cfcf4a994f357f27426387344efc0c795dcc6dd` 选择性重实现：宿主启停独立于健康状态，无可用账号时拒绝调用，刷新中的停用不丢失轮换凭据。三项基线失败已转绿；768 项工作区、52 项插件专项、Clippy、前端和桌面构建通过。浏览器合成接口启停及管理入口已核验；[PR #75](https://github.com/haohaomin/cursor-byok/pull/75) 已合入（`efa6ce2`）并随 v1.2.22 发布，跨平台 CI 及全部资产/签名/清单核验通过；Google 配额桶和真实账号验收仍未完成。[记录](history/pull-requests/2026-11-29-pr466-account-availability.md)。

## 2026-11-29 个人维护 PR #73

[PR #73](https://github.com/haohaomin/cursor-byok/pull/73) 已提交并推送：普通调用先解析默认/配置/JSON/插件元数据，再预留输出预算；保护摘要上限和配置失败/取消时的输入。760 项本地工作区回归、Clippy、格式检查通过；最终分支/PR CI 全部通过，已合入 main（`c581c5e`）；主线 CI 和 v1.2.21 发布通过，全部资产/签名/更新清单核验完成，真实 Cursor/供应商未验收。[记录](history/pull-requests/2026-11-29-pr378-output-budget-investigation.md)。

## 2026-11-29 个人维护 PR #72

[PR #72](https://github.com/haohaomin/cursor-byok/pull/72) 已合入 main（`7290180`）：将压缩用量绑定到模型/提示词/消息前缀，阻止恢复时误用摘要用量，并独立于可清理的统计持久化。746 项工作区、Clippy、最终分支/PR/主线 CI 通过，Codex 审查无发现；v1.2.20 已发布并完成 20 项资产、7 份签名与三个更新清单核验，真实 UI/供应商未验收。[记录](history/pull-requests/2026-11-29-pr378-context-usage.md)。

## 2026-11-29 个人维护 PR #70

[PR #70](https://github.com/haohaomin/cursor-byok/pull/70) 已合入 main（`e49afaf`）：Plan 模式编辑已有计划，写入模式标记与客户端路径校验，补齐大小写 file URI 的拒绝边界。740 项本地工作区、Clippy、最终分支/PR/主线 CI 通过；v1.2.19 已发布核验。12-05 四项真实 Cursor UI/文件场景通过（脚本 Provider），真实模型、Build/ExecutePlan 和文件审批待验。[修复](history/issues/2026-11-28-issue139-plan-fix.md) · [实机验收](history/issues/2026-12-05-issue139-real-plan.md)。

## 2026-11-29 上游 PR #378 补修

自动压缩检查点原先只构建而未在模型继续前发布；新增立即失败回归复现，选择性修复及 4 项恢复回归通过。PR #71 已合并并随 v1.2.18 发布核验；旧超时/摘录方案不重新采用。跨 Run 用量已独立复现并补修，[用量记录](history/pull-requests/2026-11-29-pr378-context-usage.md)；普通模型输出预算已在独立分支修复并通过 760 项回归及 Clippy，[预算记录](history/pull-requests/2026-11-29-pr378-output-budget-investigation.md)；已由 PR #73 合入并随 v1.2.21 发布核验。检查点修复见 [记录](history/pull-requests/2026-11-29-pr378-checkpoint-publication.md)。

## 2026-11-28 个人维护 PR #69

[PR #69](https://github.com/haohaomin/cursor-byok/pull/69) 补齐根项目 SendMessage、身份和消息步骤索引，保留重启、压缩及续跑后的呈现。PR #69 已合入 main（`c512727`）；最终提交 `78d3d5e` 的分支、PR 与主线 CI 全部通过，Codex 审查无发现。v1.2.17 已发布，20 项资产、7 份签名和三个更新清单实际下载核验通过。718 项工作区回归、Clippy 和格式检查通过；Sourcery 配额跳过。真实项目 UI/路由、SendToAgent 和 Agent Store 仍待完成。[记录](history/issues/2026-11-28-issue244-project-messages-check.md)。

## 2026-11-28 个人维护 PR #68

[PR #68](https://github.com/haohaomin/cursor-byok/pull/68) 补齐现代 Await：等待已有 Shell、子代理或仅计时，支持取消、断流及正确的原生错误卡片。PR #68 已合入 main（`46affbc`）；最终提交 `84e9b5d` 的分支、PR 与主线 CI 全部通过。v1.2.16 已发布，20 项资产、7 份签名与三个更新清单实际下载核验通过。707 项工作区回归、Clippy 与格式检查通过；Codex 的卡片校验问题已修复并解决审查，Sourcery 配额跳过；真实 Cursor/完整 #244 待验收。[记录](history/issues/2026-11-28-issue244-await-fix.md)。

## 2026-11-28 个人维护 PR #67

[PR #67](https://github.com/haohaomin/cursor-byok/pull/67) 修复子代理完成/待操作状态保存、旧历史分支覆盖及父任务正常结束、取消、失败时的状态补发。PR #67 已合入 main（`a8037b0`），最终提交 `dbbede7` 的分支、PR 与主线 CI 全部通过；v1.2.15 已发布，20 项资产、7 份签名与三个更新清单实际下载核验通过。34 项通知、688 项工作区回归和 Clippy 通过；自动审查提出的跨项目消息误改本地运行问题已修复并经独立复核，Sourcery 配额跳过。[验证与边界](history/issues/2026-11-27-issue244-subagent-state-fix.md)。

## 2026-11-27 上游 PR #245

[#245](https://github.com/leookun/cursor-byok/pull/245) 固定 head `a29f7190b2cd` 已完成源码审查，**不采用原补丁**：create-agent 只发转后台控制请求，Projects 提示依赖未提供的 send_message，旧 Proto 声明未接线；当前 Cursor 已无旧 AgentMode=6。当时 Task 的两项协议探针和 59 项相关回归通过。后续已独立合入 Await（#68）、项目根会话 SendMessage（#69）和 Agent Store 挂载上下文（#87）。完整 Projects 工作流及真实挂载仍待验收。[逐项范围与证据](history/issues/2026-11-27-issue244-orchestration-check.md)。

## 2026-11-27 本 fork PR #66

[#66](https://github.com/haohaomin/cursor-byok/pull/66) 已合入 main（`568999b`），最终 head `8d9cec7`；修复当前 Cursor 新子代理通知拒绝、record-only 误唤醒、消息去重与批次顺序，并保留用户操作所有权。25 项通知、671 项工作区回归、Clippy 和最终跨平台 CI 通过。v1.2.14 已发布，20 项资产、7 份签名和三个更新清单核验通过；Intel Mac 首次 npm 下载超时，失败任务重试后通过。Codex 首版无 findings，最终小修订经独立静态复核；Sourcery 配额跳过。完整 #244 及真实 Cursor 仍未验收。[记录](history/issues/2026-11-27-issue244-notifications-fix.md)。

## 2026-11-27 本 fork PR #65

[#65](https://github.com/haohaomin/cursor-byok/pull/65) 已合入 main：补齐目标工具、状态保存和客户端续跑动作，处理暂停/恢复/清除、并发与延迟通知。最终 head `2229484`、合并 `c7e532e`；664 项工作区回归、Clippy、最终 PR 与主线跨平台 CI 通过，v1.2.13 已发布并完成 20 项资产、7 份签名及三个更新清单核验。Codex 初审的旧计数覆盖问题已复现并补齐；Sourcery 因额度跳过。真实 Cursor/供应商尚未验收，Issue #327 保持部分完成。[完整记录](history/issues/2026-11-27-issue327-goal-mode.md)。

## 2026-11-27 本 fork PR #64

[#64](https://github.com/haohaomin/cursor-byok/pull/64) 已合入 main：选中自定义子代理的角色正文投影，角色清除时明确撤销旧指令。最终 head `ce5d9e4`、合并 `d842235`；650 项工作区回归、Clippy 和跨平台 CI 通过，已随 v1.2.12 发布并完成全部资产、签名和更新清单核验。Codex 初审意见已补齐；Sourcery 因额度跳过。真实 Cursor/模型与 #251 的提示词编辑面板仍待处理。[完整记录](history/issues/2026-11-27-issue251-custom-subagent-role.md)。

## 2026-11-27 本 fork PR #63

[#63](https://github.com/haohaomin/cursor-byok/pull/63) 已合入 main 并随 v1.2.11 发布：限制 Cursor 请求体和 HTTP 解压大小，保留探针及流式传输。最终 head `60dbe97`、合并 `845a3ac`；645 项回归、Clippy、跨平台 CI、发布资产及签名核验通过。初版审查的两个建议已补齐，最终 Sourcery 复审跳过；真实 Cursor 超限 UI 待验收。[完整记录](history/issues/2026-11-27-cursor-request-body-limit.md)。

## 2026-11-27 本 fork PR #61

[#61](https://github.com/haohaomin/cursor-byok/pull/61)，head `f41c4966ff71215a6ebe502412504f32c160b99c`：摘要输出上限可配置，截断时有限重试。经 [PR #62](https://github.com/haohaomin/cursor-byok/pull/62) 合入 main，原 #61 已标记合并。补齐模型上限、输入预算、跨批次重试、并发设置和 UI 保存问题；635 项回归及最终跨平台 CI 通过，v1.2.10 已发布核验；详见 [验证记录](history/pull-requests/2026-11-27-pr61-compaction-output-cap.md)。真实 Cursor/原网关未验收。

## 2026-11-27 本 fork PR #56

| PR / 来源 head | 解决目标与采用范围 | 验证与边界 |
| --- | --- | --- |
| [#56](https://github.com/haohaomin/cursor-byok/pull/56) / `b3af330db541` | 自动压缩时限设置，默认 180 秒、范围 30–3600；已补齐存储边界、演示接口、保存竞态及本地管理监听边界 | 经 PR #60 合入 main；本地工作区 629 项、跨平台 CI 与 Codex 云端审查通过，v1.2.9 已发布核验，真实 Cursor/供应商待验收；[记录](history/pull-requests/2026-11-27-pr56-compaction-timeout.md) |

## 2026-11-26 本 fork PR #55

| PR / 来源 head | 解决目标与采用范围 | 验证与边界 |
| --- | --- | --- |
| [#55](https://github.com/haohaomin/cursor-byok/pull/55) / `26fa33de2c8d` | 经 [#59](https://github.com/haohaomin/cursor-byok/pull/59) 合入并随 v1.2.8 发布核验；接收二进制 Agent 消息，拒绝双字段歧义；压缩超时由 #56 单独评估 | 基线 HTTP 400 与原补丁双字段误接受已复现；560 项服务端回归、Clippy 和最终跨平台 CI 通过。真实 Cursor UI 待复测；[完整记录](history/pull-requests/2026-11-26-pr55-binary-append.md)。 |

## 2026-11-23 发布状态核对

2026-11-19 已依次合入以下八项；当时 main 为 `68c4dfb`，本 fork 开放 PR 数为 0。2026-11-23 已随 v1.2.1 发布，[四平台资产与更新清单核验](history/releases.md#v121)通过。下列旧日期的候选 head 和测试描述仅表示当时证据，不能再据此判断为“未合并”。

| PR | 内容 | 合并提交 |
| --- | --- | --- |
| [#13](https://github.com/haohaomin/cursor-byok/pull/13) | 远程 Semble 独立终端审批卡片 | `d3fdc07` |
| [#43](https://github.com/haohaomin/cursor-byok/pull/43) | Windows 当前用户 CA 存储 | `8dbc901` |
| [#44](https://github.com/haohaomin/cursor-byok/pull/44) | 模型 JSON 配置备份 | `0f841a7` |
| [#45](https://github.com/haohaomin/cursor-byok/pull/45) | 发现并批量添加模型 | `5f93840` |
| [#46](https://github.com/haohaomin/cursor-byok/pull/46) | Linux 安装说明 | `d51570d` |
| [#47](https://github.com/haohaomin/cursor-byok/pull/47) | CA 与外部 API 说明 | `2e4e305` |
| [#48](https://github.com/haohaomin/cursor-byok/pull/48) | 模型上下文上限 | `6906b1e` |
| [#49](https://github.com/haohaomin/cursor-byok/pull/49) | 终端输出文件的 .txt 后缀 | `68c4dfb` |

合并回归：18 项控制 API 测试通过；最终服务端单元测试 301 通过、0 失败、14 忽略；前端检查、四语言扫描和 macOS Tauri debug/no-bundle 构建通过。SQLx 动态库错误使用已有的本机构建参数解除，未修改项目构建配置。这些结果不代替真实客户端、供应商和 Windows 交互验收。PR #43 的 [有效 CA 后续验证](history/issues/2026-11-23-windows-ca-valid-check.md) 已在 Windows 普通用户下通过五种生产状态、安装后的 Ready/系统信任 HTTPS、错误主机名拒绝及移除后拒绝连接；真实 BYOK 安装包的 CA 初始化与 Cursor 接管 UI 已通过，完整 Agent 请求仍待验收，见 [验收记录](history/issues/2026-11-23-windows-cursor-agent-acceptance.md)。

## 2026-11-13 Issue #302 候选

| PR / head | 解决目标与范围 | 验证边界 |
| --- | --- | --- |
| [#49](https://github.com/haohaomin/cursor-byok/pull/49) / `4b49235` | 在六个内置 Cursor 模式的终端文件提示中明确 `<shell_id>.txt` 命名，避免模型读取裸 Shell ID 路径 | 格式、差异检查、6/6 嵌入提示回归、远程 Linux 定向测试和 Clippy 通过；macOS Rust 测试受现有 SQLx 动态库装载错误阻断；真实 Cursor UI 尚未验收。详见 [Issue #302 记录](history/issues/2026-11-13-issue302-terminal-file-suffix.md)。[运行时完整路径](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue301-shell.md)在 macOS 完成独立回放。 |

## 2026-11-13 上游 PR #427 的独立实现

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#48](https://github.com/haohaomin/cursor-byok/pull/48) / `c60a9e5` | `AvailableModels` 返回内置模型的上下文 token 上限 | 补齐 protobuf 字段 15、16，保留插件模型为空并增加溢出保护；macOS 格式检查、Linux ARM64 定向单测通过。真实 Cursor UI/provider 尚未验收；详见[验证记录](history/pull-requests/2026-11-13-pr427-context-token-limit.md)。 |

## 2026-11-13 本 fork PR #47

| PR / head | 解决目标与范围 | 验证边界 |
| --- | --- | --- |
| #47 / `docs/certificates.md` | 说明 Cursor 接管需要本地 CA，以及企业禁止安装证书时使用本机外部 API 的替代路径 | 文档相对链接、差异格式和外部 API 本机地址/鉴权实现已核对；企业策略设备和旧版本长期兼容性尚未实测。 |

## 2026-11-13 本 fork PR #46

| PR / head | 解决目标与范围 | 验证边界 |
| --- | --- | --- |
| [#46](https://github.com/haohaomin/cursor-byok/pull/46) / `8704198` | 补充 Linux RPM、DEB 和 AppImage 的依赖说明与发行版兼容边界，记录 Rocky/RHEL/Fedora 尚未进入发布矩阵 | 5 个 Markdown 文件的相对链接检查通过，`git diff --check` 通过，并核对 release workflow 的 Ubuntu 22.04/WebKitGTK 4.1 构建依赖；Sourcery 复审通过。真实 Rocky/RHEL/Fedora 安装、启动和托盘验收尚未完成。详见 [Issue #486](https://github.com/leookun/cursor-byok/issues/486)。 |

## 2026-11-13 本 fork PR #45

| PR / head | 解决目标与范围 | 验证状态与边界 |
| --- | --- | --- |
| [#45](https://github.com/haohaomin/cursor-byok/pull/45) / `11e40c9` | Issue #99：发现供应商模型列表后多选并批量添加；Token 用量统计沿用已合入的 #107/#150 | macOS 与 Oracle Linux 9.8 ARM64 的格式检查和控制 API 批量回归均通过；Oracle Linux Clippy 通过。桌面检查、四语言扫描和 Tauri debug/no-bundle 构建也已通过；当前没有 GitHub Actions 检查。真实供应商 `/models` 返回及已安装应用 UI 待手工验收。 |

## 2026-11-13 本 fork PR #44

| PR / head | 解决目标与范围 | 验证边界 |
| --- | --- | --- |
| [#44](https://github.com/haohaomin/cursor-byok/pull/44) / `64104cf` | 为模型设置增加内置模型 JSON 配置备份导出/导入；导入按模型哈希跳过重复项，并补齐排序、并发刷新、导出 URL 和大请求体边界 | 原始提交工作区 Rust 293 项通过、14 项忽略；修复后新增排序/大请求体回归，前端检查、四语言扫描、Clippy 和 Tauri debug 构建通过；Oracle Linux 9.8 ARM64 上 fmt、4 项导入回归和 Clippy 通过；Sourcery 复审通过，但该分支没有 GitHub Actions 运行记录。真实安装包文件选择器和跨电脑导入尚待人工验收。详见 [Issue #471 记录](history/issues/2026-11-13-issue471-model-backup.md)。 |

## 模型用量与计价

[PR #34](https://github.com/haohaomin/cursor-byok/pull/34) 将按模型展示用量的功能合入主线。[PR #35](https://github.com/haohaomin/cursor-byok/pull/35) 合入当时的用量分支，主线随后通过 [e53e97ef](https://github.com/haohaomin/cursor-byok/commit/e53e97ef) 恢复按模型设置和计算价格。后续定价改动保留用户显式设置的价格，即使它与全局单价相同。

## 2026-11-06 已合并 PR 的测试状态

本 fork 最近合并的 #12、#14、#15、#16、#17、#18、#19、#20、#21、#22、#23，最终 PR 提交的 Frontend、Rust Linux、Desktop Rust Windows/macOS 检查均通过。合并后 main `b6936e885db61` 的 [CI](https://github.com/haohaomin/cursor-byok/actions/runs/42147293009) 也全部通过。

组合测试发现 #16 新增的自定义上下文说明在 #18 缺少俄语译文。补齐 `ae48333d3301c608` 后，四语言检查、类型检查和桌面生产构建通过。服务端库测试 276 项通过、14 项忽略，集成测试全部通过。

真实 Cursor UI、真实 provider 账号、远程 SSH、审批交互仍以各项独立验收记录为准，不能由绿色 CI 推断完成。远程审批 [PR #13](https://github.com/haohaomin/cursor-byok/pull/13) 当时尚未合并，后于 11 月 19 日合入并随 v1.2.1 发布。

## 2026-11-06 上游 PR #237 的独立实现

本地标题生成与元数据保存已通过 [PR #24](https://github.com/haohaomin/cursor-byok/pull/24) 合入 main（`4e90dce`）。新增 9 项回归、工作区全量 563 项测试、Clippy 和 PR 四组 CI 通过；本地跳过 13 项需 Deno 的插件测试与 1 项需缓存 Semble 模型的测试。真实 Cursor 自动改名尚未验收。来源、数据库升级和请求隔离边界见[验证记录](history/pull-requests/2026-11-06-pr237-conversation-title.md)。

## 2026-11-06 上游 PR #211 的选择性实现

当前 Rust 已保留 Grep 正文；本轮只修复仍丢失的分页、总量与工作区信息。新测试修复前 4 项失败，修复后 5 项通过；完整服务端 503 项测试、Clippy 与格式检查通过，14 项环境测试按原配置忽略。当前 head 与历史快照不同；来源、执行路径及 Ls 未移植的边界见[验证记录](history/pull-requests/2026-11-06-pr211-grep-result-context.md)。

## 2026-11-04 本 fork PR #10

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#10](https://github.com/haohaomin/cursor-byok/pull/10) / `042bd8c2cc51` | Statsig 禁用不支持的本地 Agent 循环；解码失败诊断 | 选择性采用门控与测试；日志只保留元数据。未采用 README 和原始 payload 日志。原 PR 已关闭、未合并；本地整合及隔离验证见[记录](history/pull-requests/2026-11-04-pr10-check.md)。11 月 4 日用户操作真实 Cursor，隔离库记录同一会话 4 轮、7 次模型请求均完成，工具往返及无需重读的续答通过。旧版报错未复现，缺少故障前后对照。 |

## 2026-11-06 本 fork PR #18

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#18](https://github.com/haohaomin/cursor-byok/pull/18) / `08bf3ba` | 增加俄语桌面本地化 | 按当前 fork 的 source 词条重新生成并补译 `ru-RU`，接入系统语言解析、设置选择器和 i18n 校验；本地检查与四组 CI 通过，已合入 main。真实安装包 UI 切换仍待实机复核。 |

## 2026-11-06 本 fork PR #23

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#23](https://github.com/haohaomin/cursor-byok/pull/23) / `dfea8ef` | 自动压缩摘要模型永久挂起后无法继续 | 保留现有压缩屏障、重复压缩和回退摘要，只加入 30 秒 deadline 与超时回退；定向、完整服务端测试、Clippy、格式检查和四平台 CI 通过。真实 Cursor UI/账号/远程 SSH 未验收；详见[移植记录](history/pull-requests/2026-11-06-pr378-compaction-timeout.md)。 |

## 2026-11-06 本 fork PR #17

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#17](https://github.com/haohaomin/cursor-byok/pull/17) / `b0a8e50` | 运行时覆盖手动和自动压缩提示词 | 选择性实现当前 Rust 架构的服务端路径；本地 `cursor-server` 全部测试 255✓、14 个忽略，Clippy/格式检查通过；PR CI 的 Frontend、Linux、Windows、macOS 全部通过。上游最终范围不包含桌面 Config 页面；2026-12-03 另补修自动提示词来源与占位符，详细边界见[验证记录](history/pull-requests/2026-11-06-pr343-runtime-compaction.md)。 |

## 2026-11-06 本 fork PR #21

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#21](https://github.com/haohaomin/cursor-byok/pull/21) / `3b5ce52` | 提示词正文中的结构标签注入防护 | 按当前 Rust `cursor/compile` 路径重实现；库测试、全部目标测试、定向回归、Clippy、格式检查和四平台 CI 通过。真实 Cursor UI/账号未验收；详见[验证记录](history/pull-requests/2026-11-06-pr229-prompt-injection.md)。 |

## 2026-11-06 本 fork PR #22

| PR / head | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| [#22](https://github.com/haohaomin/cursor-byok/pull/22) / `7dda5f1` | 全局 Cursor 规则的本地相关规则协议入口 | 复用现有规则存储、同步和上下文合并，只补 `FetchRelevantKnowledgeForConversation` 路由与代理分流；定向、完整服务端测试、Clippy、格式检查和四平台 CI 通过。真实 Cursor UI/账号/远程 SSH 未验收；详见[移植记录](history/pull-requests/2026-11-06-pr345-global-rules-relevance.md)。 |

## 2026-11-06 上游 PR #375 的选择性实现

| 上游 PR / 本 fork 分支 | 解决目标与范围 | 采用方式与验证边界 |
| --- | --- | --- |
| 上游 [#375](https://github.com/leookun/cursor-byok/pull/375) / 本 fork [PR #20](https://github.com/haohaomin/cursor-byok/pull/20) / `codex/issue375-resume-progress` | ResumeAction 上下文和无进展恢复 | 不直接采用旧 `request/` 路径；迁移到当前 `compile/` 路径，服务端全量目标测试、Clippy、格式检查通过。PR #20 已于 2026-11-06 合入（`66c7aeb`），已包含于 v1.2.0 及后续标签，真实 Cursor UI 未验收。详见[验证记录](history/pull-requests/2026-11-06-pr375-resume-progress.md)。 |

## 2026-10-27 新增候选

下表以每项最新记录为准；仅标为初筛的条目不表示已逐行审计或验证作者的测试声明。#514 读取了固定 head 的完整 diff、讨论、reviews 和 checks；后三者均为空，无可用上游 CI 结论。#513、#498 的后续处理分别链接到独立证据。

| PR | head | 文件数 | 本轮结论与下一步 |
| --- | --- | ---: | --- |
| [#493](https://github.com/leookun/cursor-byok/pull/493) Keep HTTP/2 when takeover relays Cursor streaming calls | `7ae7b030a07f` | 93 | 已复现出站缺少 HTTP/2/ALPN 及响应取消后上传未释放，独立实现已通过 fork PR #50 合入并随 v1.2.3 发布，跨平台 CI 通过；93 文件的 head 已无正文所称 vendoring，不能整体采用。测试与采用范围见 [复核记录](history/pull-requests/2026-11-24-pr493-http2-relay.md)。开发版已独立实现[双向 Agent Run](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr493-agent-run.md)，11 项回归、四组服务回放及[跨连接重传与关闭](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue337-transports.md)通过。真实语音与网络诊断待验。 |
| [#484](https://github.com/leookun/cursor-byok/pull/484) fix: accept incomplete Cursor subagent run protocol (parent headers, message id) | `ea5864a20e4d` | 5 | 对应入口修复已有 #477 覆盖，保留现有父子关系与幂等语义。[父子任务停止与恢复](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue172-stop.md)共 12 组通过。[8 组准入重试与任务卡片验证](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue244-attention.md)通过，原作者环境待验。 |
| [#510](https://github.com/leookun/cursor-byok/pull/510) feat(plugins): add GitHub Copilot (copilot-auth) built-in provider plugin | `2d882ea88e8e` | 14 | 设备授权等已由 [#105](https://github.com/haohaomin/cursor-byok/pull/105) 交付。开发版补修错误响应误用令牌，28 项通过，真实账号待验。[复核](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr360-474-510.md) |
| [#515](https://github.com/leookun/cursor-byok/pull/515) fix: accept Cursor subagent runs with empty message_id | `ef0bd94b8681` | 6 | 不采用。主线准入 8 项通过；移植内容身份/丢弃单父头后 3 项回归，重复轮次历史缩短且父任务进度丢失，见 [复核](history/pull-requests/2026-10-28-pr515-check.md)。 |
| [#514](https://github.com/leookun/cursor-byok/pull/514) fix: 修复提示缓存键固定值，并在模型测试中省略缓存键 | `bf4fab373aae` | 10 | 已复现并移植，补真实连通性入口测试；源码修复，已随 v1.1.0 发布。 |
| [#513](https://github.com/leookun/cursor-byok/pull/513) fix: keep sessions running after failed writes and incomplete subagent requests | `87ee81dced16` | 17 | [通知写入失败回放](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue244-visible.md)确认自动回滚和提交失败后均可继续投递。已独立修复可复现的连接池污染；使用 SQLx 归还检查，保留正常回滚连接，未导入 WriteSession 或重复子代理补丁。7 项定向与 446 项工作区回归通过，[证据](history/pull-requests/2026-10-27-pr513-recovery.md)；已随 v1.1.0 发布。 |
| [#512](https://github.com/leookun/cursor-byok/pull/512) feat(auto-review): review Shell, WebFetch and MCP calls when Auto-review is on | `08f5c335c6a0` | 12 | **不原样采用：**新增 6 项失败复现截短动作、异常审查流放行及消息顺序问题；独立实现已由本 fork PR #103 合入，最终分支/PR/主线 CI 通过；v1.2.42 已发布并完成资产/签名/清单核验，原生验收仍待完成。[实现](history/issues/2026-12-03-issue389-auto-review.md) · [审查](history/pull-requests/2026-12-03-pr512-auto-review-audit.md)。 |
| [#485](https://github.com/leookun/cursor-byok/pull/485) [codex] Fix BYOK Agent tools, subagents and native todos | `49e29e3756e1` | 12 | Todo 完整列表与压缩后恢复已通过 fork #52 合入并随 v1.2.5 发布核验；团队配置接口已由 fork #53 合入并随 v1.2.6 发布核验；DeepSeek 跨 Responses/Chat 续写已通过 fork #57 合入并随 v1.2.7 发布核验，隔离 HTTP、SQLite/检查点、全量服务端和跨平台 CI 均通过，[记录](history/pull-requests/2026-11-24-pr485-deepseek-review.md)。[子代理消息 ID 复核](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr485-identity.md)已完成，保留本地实现。上游已于 2026-12-10 关闭，未合并。 |
| [#498](https://github.com/leookun/cursor-byok/pull/498) fix(remote-ssh): restore BYOK for Cursor 3.21+ SSH (#469) | `c7114878c330` | 35 | 选择性采用，未整体合入。配置指南与 WebFetch 分页已有 [真实 SSH 验证](history/issues/2026-10-27-issue469-webfetch-fix.md)；早期快照候选的 [启动/忽略/身份缺陷](history/issues/2026-10-27-issue469-semble-check.md)有独立失败证据。重写的采集及分页实现已通过 fork PR #8 合入 main，采集实现已随 v1.1.0 发布，审批修复已通过 #13 合入并随 v1.2.1 发布；真实批准/拒绝待验收，见 [工作状态](work-status.md)。 |
| [#497](https://github.com/leookun/cursor-byok/pull/497) CODEX ACCOUNTS: choose one Codex account and show remaining quota | `a4199525ab82` | 40 | **部分覆盖：**#90–#99 已合入并随 v1.2.36–40 发布核验。账号偏好与自动切换已由 #100 合入，最终 PR/主线 CI 通过，已随 v1.2.41 发布核验；真实账号未验收。[采用表](history/pull-requests/2026-12-02-pr497-current-audit.md)。 |
| [#496](https://github.com/leookun/cursor-byok/pull/496) ALIAS MODELS: create model groups that fail over by priority | `fda59c5157a0` | 100 | **独立实现已交付：**原补丁跨连接竞态已复现，不原样采用。完整模型组目标由 [PR #106](https://github.com/haohaomin/cursor-byok/pull/106) 合入，最终分支/PR/主线 CI 和浏览器 15 组通过，v1.2.45 已发布并完成资产/签名/清单核验；真实 Cursor/供应商与原生桌面待验收。[证据与进度](history/pull-requests/2026-12-03-pr496-alias-audit.md)。[12 月 15 日补修](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue53-stream-errors.md)保留流内错误分类，已验证错误参数不切换、首段输出前限流可切换、部分输出后不切换。 |
| [#495](https://github.com/leookun/cursor-byok/pull/495) ADD CUSTOM PLUGINS: install a plugin from a chosen directory | `0a8cece13535` | 18 | 不采用共享暂存目录的原补丁，已按 API 2 独立实现安装/确认替换、账号保留与生命周期互斥；原生目录选择器签发短期服务端票据，HTTP 请求不能凭空指定路径；68 项插件测试、前端与桌面构建通过；[本 fork PR #79](https://github.com/haohaomin/cursor-byok/pull/79) 已合入并随 v1.2.25 发布，最终 CI/审查和资产核验通过；原生选目录和真实账号未验收。[记录](history/pull-requests/2026-11-29-pr495-custom-plugin-install.md)。 |
| [#491](https://github.com/leookun/cursor-byok/pull/491) AGENT MANAGEMENT: feat(control): let a local agent manage the app | `c6373fcc30a6` | 16 | **独立实现已合入：**默认关闭、回环监听、所选请求头鉴权、密钥脱敏与原生安装授权回归通过；858 项工作区和合成浏览器检查通过；本 fork PR #104 已合入，完整分支和主线 CI 通过，v1.2.43 已发布并完成资产/签名/清单核验。[记录](history/pull-requests/2026-12-03-pr491-app-api.md)。 |
| [#494](https://github.com/leookun/cursor-byok/pull/494) LANGUAGE: add Russian (ru-RU) localization | `d44e5fe92451` | 9 | 2026-11-29 复核：已由本 fork PR #18 合入（`b6936e8`），进入 v1.2.0；当前 514 个词条及占位符校验通过，不重复合入。已安装包系统语言验收仍待完成。[记录](history/pull-requests/2026-11-06-pr494-russian-locale.md)。 |
| [#492](https://github.com/leookun/cursor-byok/pull/492) PLUGIN: Claude OAuth — complete subscription connection | `5fff04775a17` | 17 | 订阅 OAuth 不采用；通用宿主日志隔离已独立复现两项失败并本地修复，970 项工作区、49 项额外插件生命周期及 Clippy 通过；PR #118 已合入，最终 CI 与 v1.2.55 发布、资产/签名/清单核验通过。[记录](history/pull-requests/2026-12-04-pr492-auxiliary-recording.md)。 |

## 已完成与开发中

#424、#423、#421 的本地修复和既有发布记录见 [维护状态](maintenance-status.md)；它们的旧“待 UI / 待合入”过程描述不再作为待办。上游 #420 的完整 schema 修复已进 main，但 v1.0.17 不包含后续补修。

远程 Semble（fork PR #8）、Grok（#4）和 GPT/Google OAuth（#6）均已于 2026-11-04 合入 main；已随 v1.1.0 发布。Semble 审批补丁已于 2026-11-19 通过 #13 合入，并随 v1.2.1 发布；真实账号与客户端审批仍待验收，见 [工作状态](work-status.md)。

## 2026-09-28 初筛的基线与方法

- 上游：[leookun/cursor-byok](https://github.com/leookun/cursor-byok)，`main=2068ab20513288e6a0289d33febe872a30608610`。
- 当时的改版：[renhao12356578/cursor-byok](https://github.com/renhao12356578/cursor-byok)，`main=973fca3efe3c0aae11b84faf57b01405138a430b`。`git log HEAD..upstream/main` 为空：当时上游主分支没有该改版未包含的提交，未合并 PR 是另一回事。
- 读取所有 open PR 的描述、文件清单、可见 CI、review 和行内评论；原 36 项另读取了讨论区评论。最终复查新增 #483，补充了其文件和关键宿主改动分析。
- 对每个 PR head 执行 `git merge-tree --write-tree --name-only <fork-head> <pr-head>`；**10 项无文本冲突，27 项有冲突**。这只验证 Git 可合并性，不代表编译、运行或功能正确。
- 深入核对近期小修复及关键风险路径；旧 Go/Vue 和超大 PR 以架构、范围及冲突筛查为主，**不声称完成所有变更的逐行审计**。API 省略的 patch 不视为已审完。
- CI 栏“4✓”表示查询时 GitHub 显示 Linux Rust、Frontend、Windows Rust、macOS Rust 全部成功；“未见”表示没有可见检查结果，**不等于失败，也不等于通过**。作者在正文自报的测试不当作本次验证。
- 判定针对表中固定 head SHA。合入其他 PR、上游继续提交或 PR 更新后，需要重新计算冲突并验证。

## 完整清单

本表保留早期 37 项审查，其中 28 项仍在 12 月 16 日的开放列表。另 14 项见上方新增候选，候选表中已关闭的 #485 单独保留。当前开放项见[上游 PR 当前结论](#上游-pr-当前结论)和[固定版本索引](#固定版本索引)。

“可合并性”均针对上节注明的历史基线；“冲突 N”表示 N 个冲突文件。规模为 GitHub 返回的文件数和增删行数，包含测试、生成文件及空行。

| PR | 内容 | 分级 | 规模（文件；+/-） | CI | 可合并性 | 判断依据与下一步 |
| --- | --- | --- | --- | --- | --- | --- |
| [#424](https://github.com/leookun/cursor-byok/pull/424) | ✅ 已解决：消息中断后保留 Task 输出 | A（已完成） | 1；+58/-1（原 PR） | 4✓（原 PR） | 已以完整修复合入个人 fork | **2026-09-30：已修复、实机验证、合入并发布 v1.0.4。** 完整方案补齐迟到结果交付和界面完成状态；独立提交上游 [#487](https://github.com/leookun/cursor-byok/pull/487)。无需再单独合入原 #424。[手动停止时的 Task 最终结果](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue172-stop.md)在两种协议下均通过重启恢复。另验[分支启动后未收到结果](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-16-issue244-fork-disconnect.md)。 |
| [#423](https://github.com/leookun/cursor-byok/pull/423) | ✅ 已完成：Anthropic 拒绝不执行工具、不重试 | A（已完成，v1.0.5） | 原 PR 1；+78/-15；完整修复 7 个生产文件 | 原 PR 4✓；本地 270 测试✓ | 修复 `89d90c6`，已合入 main（分支末端 `6402ef7`） | 明确拒绝类型贯穿运行层和 Cursor 协议；请求 1 次、执行消息 0 条、客户端不可重试。详见 [修复记录](history/pull-requests/2026-09-30-pr423-fix-result.md)。 |
| [#421](https://github.com/leookun/cursor-byok/pull/421) | ✅ 已完成：Responses 按输出项补全文本 | A（已完成，v1.0.6） | 原 PR 1；+79/-0 | 原 PR 4✓；组合 287 测试✓；CI 全✓ | 已合入个人 fork main（`e08cab5`） | 原 PR 的 3 个失败场景已补齐；真实 UI 验证通过，Skipped 独立修复一并发布。详见 [发布记录](history/releases.md#v106)。 |
| [#479](https://github.com/leookun/cursor-byok/pull/479) | OpenCode 免费模型插件 | D（原服务不采用；UI 独立修复） | 12；+1211/-121 | 未见 | 历史无文本冲突；当前 API 1 不兼容 | 2026-11-30：官方明确限制免费层第三方访问；普通请求返回 429，原 15 项通过但新增三个工具/请求标识契约用例失败。不采用免费服务与客户端伪装；通用界面由本 fork PR #80 合入并随 v1.2.26 发布核验，[审查与验证](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)。 |
| [#466](https://github.com/leookun/cursor-byok/pull/466) | Antigravity 额度与账号启停 | B | 15；+649/-119 | 未见 | 选择性重实现 | 2026-11-29 账号启停、冷却/失效准入及并发轮换保护已由本 fork PR #75 合入并随 v1.2.22 发布核验；不采用覆盖健康状态和提前选择冷却账号的原方案。限流时间已由 PR #76 合入并随 v1.2.23 发布核验。2026-12-02 配额桶独立实现，53 项 Google 和 75 项宿主插件测试通过。PR #89 已合入，v1.2.35 已发布核验。**下一步：**真实账号与 UI 验收。[额度窗口记录](history/pull-requests/2026-12-02-pr466-quota-buckets.md)。[记录](history/pull-requests/2026-11-29-pr466-account-availability.md)。 |
| [#460](https://github.com/leookun/cursor-byok/pull/460) | 缺失 usage 时估算上下文 | B | 5；+306/-2 | 4✓ | 无文本冲突 | 本 fork 已在 `origin/main` 上选择性重实现并补集成回归；未知模型窗口默认 200k，真实 usage 保留，失败/取消不生成成功用量。实现与边界见[验证记录](history/pull-requests/2026-11-06-pr460-context-usage.md)。 |
| [#459](https://github.com/leookun/cursor-byok/pull/459) | Grok OAuth 自动续期与思考强度 | B | 17；+1073/-59 | 未见 | 现版冲突已适配并补全 | [现版验证](history/issues/2026-10-27-issue445-check.md) 已复现并修复 #445；排除独立 reasoning 改动，补齐重置、模型取消与手动刷新。Grok 23 项脚本、最新 Linux/macOS 宿主各 37 项与 Windows 38 项通过；四组 CI 全通过，真实账号仍待验收。个人 fork PR #4 已合入 main，已随 v1.1.0 发布。 |
| [#420](https://github.com/leookun/cursor-byok/pull/420) | MCP schema 整数约束规范化 | B（本地已合入） | 原 PR：1；+182/-31 | 本轮服务端 387 测试及 Clippy 通过 | 已合入并推送 main（`e2f17e0`） | 已补齐原补丁的大整数精度缺陷；合并保留空 schema、properties 和 required 修复，新增组合回归。v1.1.0 已包含该合入，未新增真实 UI 验证；上游仍 OPEN、仓库已归档。见 [合并记录](history/pull-requests/2026-10-19-branch-integration.md)。 |
| [#483](https://github.com/leookun/cursor-byok/pull/483) | CodeBuddy CN 与后台自动签到 | C → 已适配并交付 | 35；+5072/-211（来源） | 原上游未见 | API 2 适配，已发布核验 | 2026-12-04：固定 head `122a4b3071b8`，保留作者信息；宿主先保存凭据再调用业务，修复指令与输出预算丢失，新增每日调度及批量操作。33 项 CodeBuddy Deno、113 项宿主和八组浏览器流程通过，最终主线 Linux 工作区 924 项通过；PR #111/#112 已合入并随 v1.2.49 发布核验，真实账号未验收。[记录](history/pull-requests/2026-12-04-pr483-codebuddy.md)。 |
| [#474](https://github.com/leookun/cursor-byok/pull/474) | 代理刷新、规则过滤和更新源 | C | 51，+83612/-8760 | 未见 | 保留现有网络实现 | `2ad92823908e` 仍含规则日志和删除，另改更新源。#508 六次模型测试均按预期切换路由。[复核](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr360-474-510.md) |
| [#458](https://github.com/leookun/cursor-byok/pull/458) | Windows cmd 转义及 CA 信任范围 | C（已分项采用） | 3；+7/-8 | 未见 | 历史基线无文本冲突 | cmd 参数修复由 fork PR #14 合入；CurrentUser 安装与检测由 #43 合入，均已随 v1.2.1 发布。普通用户有效 CA 的安装、Ready、系统信任 HTTPS 与移除闭环已通过；真实安装包按钮及 Cursor 接管仍待验收，见 [Windows 记录](history/issues/2026-11-23-windows-ca-valid-check.md)。 |
| [#447](https://github.com/leookun/cursor-byok/pull/447) | Agent 路由、模型别名与 CLI 启动器 | C（部分重实现） | 19；+1120/-2 | 原上游未见 | 不整体合入 | 2026-11-30 已复现首次上传被后续心跳超越时误报 400；选择性加入最多 30 秒的路由等待，五项专项、776 项工作区与 Clippy 通过，本 fork PR #81 已合入，最终 CI/复审及 v1.2.27 发布核验完成。已有 schema/团队元数据不重复导入；模型别名和 CLI 新启动器未采用，真实客户端待验收。[修复记录](history/pull-requests/2026-11-30-pr447-bidi-startup.md)。 |
| [#437](https://github.com/leookun/cursor-byok/pull/437) | Antigravity 模型和额度管理大改 | C（目录独立重实现） | 60；+2847/-1037 | 原上游未见 | 不整体合入 | 2026-11-30 新增两项回归证明原补丁丢失明确限流处理、吞掉额度查询 401；当前同用例通过。另复现目录静态补录三项失败并独立修复，38 项 Google、70 项宿主插件测试及 Clippy 通过，PR #83 已合入，最终分支/PR/主线 CI 和 Codex 审查通过；v1.2.29 已发布并完成 20 项资产、7 份签名及三个更新清单核验。思考档位路由、额度桶和真实账号仍待验证。[记录](history/pull-requests/2026-11-30-pr437-account-regressions.md)。 |
| [#433](https://github.com/leookun/cursor-byok/pull/433) | 所有 Cursor 请求经本地代理 | C | 2；+72/-4（上游） | 上游无可用 checks | 选择性重实现 | 本 fork 只采用非 Tab Cursor 请求进入本地路由、CONNECT 不重写两项；明确舍弃硬编码 400/404 短路和 `custom-protocol` feature。4 项代理单元测试、Clippy、桌面检查和全工作区回归通过；真实代理网络与 Cursor UI 待验，见[验证记录](history/pull-requests/2026-11-13-pr433-proxy-routing.md)。 |
| [#378](https://github.com/leookun/cursor-byok/pull/378) | 自动压缩持久化和恢复 | C | 8；+1082/-58 | 未见 | 冲突 3 | 2026-11-29 已复现并选择性修复检查点未及时发布，恢复组 4 项通过；原超时/摘录方案不原样采用；检查点和用量依据分别随 v1.2.18/v1.2.20 发布，输出预算已由本 fork PR #73 合入，跨平台 CI 通过，已随 v1.2.21 发布核验。见 [记录](history/pull-requests/2026-11-29-pr378-checkpoint-publication.md)。2026-12-15 开发版补修[结构化超限和摘要失败时的追问交付](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr378-compaction.md)，8 组回环验证通过。 |
| [#375](https://github.com/leookun/cursor-byok/pull/375) | ResumeAction 上下文与继续执行 | C | 5；+295/-18 | 未见 | 冲突 3 | 2026-11-29 复核：已选择性重实现并通过本 fork PR #20 合入，v1.2.0 起包含；现有 compile/恢复回归仍在。[旧检查点续验](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue172-stop.md)另修复已停止调用被重派。无需重复移植，剩余真实 Cursor/供应商验收；[记录](history/pull-requests/2026-11-06-pr375-resume-progress.md)。 |
| [#364](https://github.com/leookun/cursor-byok/pull/364) | 工具调用 ID 上限 64→256 | C（选择性重实现） | 1 个生产文件；新增 4 项回归 | 本 fork 本地全目标通过；[PR #19](https://github.com/haohaomin/cursor-byok/pull/19) CI 全平台通过 | 冲突 1 | 不采用全局 256；保留 provider 的 64 字节边界，长 ID 用完整 SHA-256 十六进制值稳定映射，避免截断碰撞。实现与测试见[记录](history/pull-requests/2026-11-06-pr364-tool-call-id.md)。 |
| [#354](https://github.com/leookun/cursor-byok/pull/354) | 重复自动压缩与工具输出截断 | C | 6；+505/-77 | 未见 | 冲突 5 | [2026-12-16 补修 Shell 命令正文](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-16-issue301-direct.md)。2026-11-29 复核：重复压缩、唯一事件 ID 及两次 4 MiB Read 回归已覆盖，本轮 760 项工作区通过。保留完成边界的按工具限制，不重复采用投影截断；完整原始结果存储未采用，真实 UI 未验收。[复核记录](history/pull-requests/2026-11-29-pr354-current-review.md)。 |
| [#353](https://github.com/leookun/cursor-byok/pull/353) | 压缩保留空间可配置 | C | 11；+433/-64 | 未见 | 冲突 10 | 2026-12-03 已按当前架构独立实现固定预留、自动值恢复、每 Run 固定预算及窗口错误保护；22 项定向、904 项工作区回归、浏览器 10 组、Clippy、前端与桌面构建通过，[PR #107](https://github.com/haohaomin/cursor-byok/pull/107) 已合入，最终 PR/主线 CI、v1.2.46 发布与全部资产核验通过。默认仍为 10% 加有效输出预算，原补丁不采用；真实 Cursor/供应商待验。[实现与验证](history/pull-requests/2026-12-03-pr353-compaction-reserve.md)。 |
| [#350](https://github.com/leookun/cursor-byok/pull/350) | ✅ 已选择性实现：自定义上下文窗口优先 | C | 7；+69/-38（上游）；本 fork 9 个文件 | 上游未见；本地 255 单元测试及集成测试✓，桌面检查✓；个人 fork PR #16 CI 全✓ | 已提交个人 fork [PR #16](https://github.com/haohaomin/cursor-byok/pull/16) | 已按当前 `cursor/services/model_catalog` 和 `ModelConfig` 路径重实现；配置上下文排在第一项并成为默认变体，真实上下文选择不会覆盖保存值。未导入旧 protobuf 字段和无关刷新改动。详见[验证记录](history/pull-requests/2026-11-06-pr350-context-priority.md)。 |
| [#345](https://github.com/leookun/cursor-byok/pull/345) | 全局 Cursor 规则持久化和注入 | C（已选择性实现） | 7；+527/-8 | 原上游未见 | 当前功能已覆盖 | 2026-11-30 复核：本 fork PR #22 已合入（`af8e1a0f`），v1.2.1 起包含；使用现有 KnowledgeService/请求上下文合并，已补相关规则查询入口。三项协议集成与两项合并单测通过，不重复移植旧存储/提示词实现；真实客户端待验收。[记录](history/pull-requests/2026-11-06-pr345-global-rules-relevance.md)。 |
| [#343](https://github.com/leookun/cursor-byok/pull/343) | 运行时覆盖压缩提示词 | C（已选择性实现） | 4；+63/-9 | 原上游未见 | 当前功能已覆盖 | 2026-12-03：本 fork PR #17 已合入（`6b49bad5`），v1.2.1 起发布。默认文件创建和配置 UI 已被上游维护者从最终范围移除；自动路径/模型名占位符另行复现并补修，读取失败时排队消息保存也已补修，908 项工作区回归与 Clippy 通过，最终分支/PR CI 与主线 CI 全部通过，#108/#109 已合入并随 v1.2.47 发布，20 项资产、7 份签名和三个更新清单核验通过，真实 Cursor/供应商待验收。[续修](history/pull-requests/2026-12-03-pr343-compaction-runtime.md)。 |
| [#360](https://github.com/leookun/cursor-byok/pull/360) | 多账号管理、插件、代理与会话同步 | D | 1071，+179560/-12566 | 无 head 检查 | 拆分审查 | `1c0a50469e89` 与前次文件树相同，仅[本地复测启动与行高](#2026-12-24-本地复测)，未采用整包。[前次评审](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-17-pr360-131-132.md) |
| [#312](https://github.com/leookun/cursor-byok/pull/312) | Windows/macOS 发布签名旧构建 | D | 5；+127/-7 | 未见 | 冲突 5 | 高：Wails/Taskfile 方案与现有 Tauri Actions 发布流程不匹配。 **下一步：**不直接合并；沿用现有独立签名与更新源。 |
| [#293](https://github.com/leookun/cursor-byok/pull/293) | Shell 审批恢复等待 | D | 固定 Git ref：4；+484/-1 | 新增 6、相关 55 项通过 | 原补丁不采用 | 当前 Rust 无旧前台恢复计时。[双向 Run 六组复查](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue301-shell.md)均未提前恢复。[桌面短时审批](history/issues/2026-12-05-issue155-real-approval.md)及[官方 CLI 等待、取消、拒绝和重启](#2026-12-24-本地复测)已验证。桌面取消与断流仍待验。API head 与 Git ref 不一致，见[审查](history/pull-requests/2026-12-01-pr293-shell-approval.md)。 |
| [#245](https://github.com/leookun/cursor-byok/pull/245) | 编排工具、Projects 与协议同步 | D | 26；+2872/-212 | 无 head 检查 | 不采用原补丁；旧冲突数不作现版依据 | 已审查：创建请求未发送、项目用户通信工具缺失、Proto 仅孤立声明；当前客户端已移除旧模式 6。现有 Task 与 Await 已有独立实现。[本地分支与续跑](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue244-fork.md)通过前后台及停止恢复回放。[断线重传](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-16-issue244-fork-disconnect.md)四组未重复创建已确认的分支。[未知退出码处理](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue300-unknown.md)通过两种协议共 16 组回放。[过期问题过滤](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue244-visible.md)通过两种协议回放。[12 月 15 日复核](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue244-corrections.md)补修父对话覆盖后台更正，跨代理发信与完整项目编排仍待验。[早期记录](history/issues/2026-11-27-issue244-orchestration-check.md)。 |
| [#237](https://github.com/leookun/cursor-byok/pull/237) | 会话标题生成和持久化 | D（Rust 独立实现） | 原 PR：9；+331/-9 | 原 PR 未见；本地 563 项测试通过 | 不直接移植旧 Go 路径 | 补齐本地 NameTab 和早到元数据保存；新增 9 项回归，数据库升级和公共路由已验证，真实 Cursor UI 待验收。见[记录](history/pull-requests/2026-11-06-pr237-conversation-title.md)。 |
| [#229](https://github.com/leookun/cursor-byok/pull/229) | 提示词结构标签处理 | D（Rust 独立实现，空白边界补修） | 原 PR：3；+166/-8 | 原上游未见 | 不移植旧 Go 路径 | PR #21 已合入并自 v1.2.0 发布；2026-11-30 复核发现前置判断跳过空白闭合标签，三项基线失败转绿，779 项工作区回归及 Clippy 通过，补修 PR #82 已合入，最终分支/PR/主线 CI 与 Codex 审查通过，v1.2.28 已发布并完成 20 项资产、7 份签名及三个更新清单核验。[补修记录](history/pull-requests/2026-11-30-pr229-whitespace-tags.md)。 |
| [#227](https://github.com/leookun/cursor-byok/pull/227) | Shell 前台超时和错误报告 | D | 5；+14/-10 | 未见 | 冲突 5 | 2026-11-29 复核：上游已关闭未合并；当前 30 秒为转后台等待，56 项现有回归通过。[开发版另补退出码、超时和异常关流输出](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/issues/2026-12-15-issue301-shell.md)。不采用旧 Go 补丁及夹带的 90 秒 HTTP/禁用 HTTP2 改动；真实 UI 未验收。[记录](history/pull-requests/2026-11-29-pr227-shell-timeout.md)。 |
| [#216](https://github.com/leookun/cursor-byok/pull/216) | 思考链、AOS、代理和 UI 综合增强 | D | 423；+61346/-14030 | 未见 | 冲突 109 | 极高：423 文件；上游作者已要求拆分，含旧构建、后端、前端与证书路径。 **下一步：**拒绝整体合入；按单一功能重做，不导入证书材料。 |
| [#211](https://github.com/leookun/cursor-byok/pull/211)（草稿，已关闭未合并） | 保留 grep/ls 结果 | D（Rust 选择性实现） | 原 PR：2；+304/-3 | 原 PR 未见；本地服务端 503 项通过 | 不直接移植旧 Go 路径 | 当前正文与大小限制已有；补齐分页、计数和范围标签，旧 Ls 不移植。最新 head `d280adae51f69`，详见[复现与验证](history/pull-requests/2026-11-06-pr211-grep-result-context.md)。 |
| [#210](https://github.com/leookun/cursor-byok/pull/210)（草稿） | 临时过载流式重试 | D（原补丁不采用） | 7；+311/-16 | 上游未见 | 当前 Rust 已有对应能力，策略不同 | 2026-12-04 固定 head `f9792dc1fb88` 复核：同一 Run 内已有有限重试、取消/新输入处理和部分输出检查点保存，现有回归通过；不移植旧 Go 的零输出三次重试层。仅更正文档状态，未新增生产修复或真实供应商/UI 验收。[当前对照](history/pull-requests/2026-12-04-pr210-current-review.md)。 |
| [#208](https://github.com/leookun/cursor-byok/pull/208) | 逐模型系统提示词 | C（独立实现，已发布） | 15；+486/-9 | 上游未见 | 旧 Go/Vue 补丁不采用 | 2026-12-04：当前 fork 复现前置/后置配置失效，按当前架构实现存储、协议投影、模型组预算、检查点及 React 编辑入口；同一 Run 固定配置，新 Run 重读。本地 924 项工作区回归、25 项前端测试、11 组浏览器流程、Clippy 与桌面构建通过，最终分支/PR/主线 CI 通过，PR #110 已合入并随 v1.2.48 发布，20 项资产、7 份签名和三个更新清单核验通过；真实 Cursor/供应商待验收。[实现记录](history/pull-requests/2026-12-04-pr208-model-system-prompts.md)。 |
| [#198](https://github.com/leookun/cursor-byok/pull/198) | 工程审计加桌宠 | D | 154；+16830/-4072 | 未见 | 冲突 72 | 极高：154 文件、多功能混合；作者明确无法评估副作用；触及旧广告组件。 **下一步：**拒绝整体合入，按独立问题提取。 |
| [#196](https://github.com/leookun/cursor-byok/pull/196) | CmdK 和终端生成 | D | 21；+1908/-52 | 上游无；本地 12 项隔离函数、2 项选区合成通过 | 15 个旧路径不存在 | 不采用旧 Vue/Go 补丁；Cursor 3.31.15 已将入口重定向到 Agent。独立快改功能未提供，真实快捷键待验，不将 #36 标为完成。[当前对照](history/pull-requests/2026-12-04-pr196-current-cmdk.md)。 |
| [#194](https://github.com/leookun/cursor-byok/pull/194) | 渠道分组和模型发现 | D（独立实现，已发布） | 34；+3507/-606 | 未见 | 冲突 18 | 模型发现边界由 PR #119 / v1.2.56 交付；独立渠道、空渠道、发布选择、排序/移动、批量推理、目录测速及版本 2 备份由 PR #120 / v1.2.57 交付。最终 CI、发布和全部资产/签名/清单核验通过；真实 Cursor/供应商未验收。旧 Go/Vue、广告和 AGENTS 改动不采用。[记录](history/pull-requests/2026-12-04-pr194-channel-management.md)。 |
| [#193](https://github.com/leookun/cursor-byok/pull/193) | WebSocket Fast、MCP hub、统计修复 | D | 29；+2008/-11 | 未见 | 冲突 23 | 固定 head 原函数隔离复现 IPv6 回环识别和普通 Responses 预算删除两项失败，不采用组合补丁；当前 SQLite 无旧 usage.json 写入路径。当前代理 IPv4/IPv6 HTTP 流与 CONNECT 两项探针通过；原生 Responses WS 已独立实现，最终交付状态见[本轮记录](history/pull-requests/2026-12-04-pr193-responses-websocket.md)；插件 WS 已随 v1.2.61 发布，验证见[插件续修](history/pull-requests/2026-12-04-pr193-plugin-websocket.md)；MCP 网关由 PR #125 独立实现并合入，最终 CI 和 v1.2.62 四平台发布及资产核验通过；真实 Cursor/供应商/MCP 与端口转发未验收。[记录](history/pull-requests/2026-12-04-pr193-network-audit.md)。 |

## 需要特别注意的证据

### #474 旧版 `24316e9642a8` 的风险记录

[规则入口](https://github.com/leookun/cursor-byok/blob/24316e9642a8e6c3e048bb70a255c8200fe4f130/server/src/cursor/services/knowledge/mod.rs#L135) 在普通 add/update 路径以 info 级别记录完整规则正文；命中 `.blocklist` 时，add 返回成功和 `id="blocked"`，update 删除旧规则且忽略删除结果。[规则存储](https://github.com/leookun/cursor-byok/blob/24316e9642a8e6c3e048bb70a255c8200fe4f130/server/src/cursor/services/knowledge/store.rs#L145) 也会清理已落盘内容。这会造成规则内容进入日志，以及用户看到成功但数据未保存/被删除。**不建议整项合并。2026-10-27 已独立实现代理缓存修复并补齐隔离 HTTP 验证；源码已随 v1.1.0 发布，系统 UI 切换待验，见[处理记录](history/issues/2026-10-27-issue508-fix.md)。** 没有 `.blocklist` 时不触发黑名单删除，但正文日志仍存在。

### #433：硬编码拒绝请求早于正常分流

[本地代理](https://github.com/leookun/cursor-byok/blob/a5b1ce085d6a48e9fa83866f49dbb198ae753c70/server/src/local_app/proxy.rs#L134) 在检查 Cursor host、TAB Direct 分流之前匹配 `local_stub_status`，对 FileSync、BackgroundComposer 等接口直接返回 400/404；未检查账号是否真的没有这些功能。对依赖这些接口的用户会改变行为，不能视为纯粹的出站代理修复。Cargo 同时强制开启 `custom-protocol`，需要独立验证开发运行模式。

### #458：cmd 与用户级证书改动均已采用

[证书安装](https://github.com/leookun/cursor-byok/blob/5b63b8586a22975114e955933022b1f3c64a9de4/server/src/local_app/ca/mod.rs#L91) 与 Windows 检测改为 CurrentUser。cmd 参数部分由 fork PR #14 合入，证书范围部分已于 2026-11-19 通过 #43 合入，两者均已随 v1.2.1 发布；先前“暂不采用”的评审结论已被后续实现取代。当前检测使用 Windows 的 CurrentUser Root **逻辑存储**，不能仅据枚举位置推断所有已有机器级证书都会失去信任，也未覆盖企业组策略环境。普通用户存储生命周期和有效证书实测分别见 [初测](history/issues/2026-11-21-windows-ca-check.md)、[后续验证](history/issues/2026-11-23-windows-ca-valid-check.md)；保留真实安装包 UI 的验收边界。

### #437 / #483：插件标题下还有共享基础设施改动

#437 新增 `0010_add_model_enabled.sql`；2026-11-30 复核时当前迁移已到 0014，其中 0010 已由 `0010_add_model_strip_images.sql` 占用。原补丁不能直接追加，未尝试旧库升级；本轮目录修复不需要迁移。其 [release workflow](https://github.com/leookun/cursor-byok/blob/c5d5de08ff922977ecf023d81ee3534d1454157b/.github/workflows/release.yml#L20) 加入贡献者仓库/分支发布逻辑，以及 Actions 版本、构建和更新包生成方式变化，不能直接套用到个人 fork。

#483 的 [App 生命周期](https://github.com/leookun/cursor-byok/blob/c0f89f8be3f79ffed57141a0c68d5fdb523d3a12/server/src/app.rs#L140) 启动后台调度并在退出时等待；同时更改共享插件锁、资源数据更新、网络敏感标记和导出政策。这些是需要专项验证的风险面，**并非已证明的故障**。作者说明未做真实流式聊天验证。

### 旧评论需与当前代码核对

#479 旧 review 中的三项意见，当前 head 已分别加入 Responses 路由、稳定 session 派生和阻止付费模型联网的断言，不能继续当作当前未修复缺陷。2026-11-30 追加验证发现占位工具和多轮请求 ID 问题，官方亦明确限制免费层第三方调用；原服务不采用，通用 UI 单独修复，见 [后续审查](history/pull-requests/2026-11-30-pr479-resource-free-plugins.md)。

#343 正文仍描述自动创建配置和配置 UI，但维护者后续说明明确移除了这两项，当前 head 只有 4 文件的可选 `prompts/compaction.md` 实现；以最终范围和实际 diff 为准，不将已移除功能列作待办。

#364 上游作者明确指出“某些 provider 校验了 tools 的最长为 64”；#447 作者建议官方 `agent -e` 入口并拒绝维护另一套 launcher；#216/#198 作者要求拆分或表示无法评估副作用。原讨论链接保存在 snapshot 中。这些意见是评估依据，不等于 GitHub 已关闭或正式拒绝 PR。

## 三个优先候选的验证记录

用当前 fork 的 `git archive HEAD` 建立 `/tmp` 隔离副本，分别取 #424、#423、#421 与 fork 的无冲突合并树中变动的单个文件；核对每项只改变其声明的那个文件。组合副本包含三项修复，未切换主工作区分支。

执行：

```bash
CARGO_TARGET_DIR=$REPO/target \
  cargo test --locked \
  --manifest-path /tmp/cursor-byok-pr-review-20260928/candidate/Cargo.toml \
  -p cursor-server --lib
```

结果：退出码 101，停在 `sqlx` 编译时加载 `libsqlx_macros-*.dylib`，错误为 **`mis-aligned LINKEDIT string pool`**。清理并重建该依赖包缓存后重试仍相同。**尚无本地测试通过结论，不能把此环境阻塞算成这三个 PR 的回归失败或成功。** 未启动真实应用、读取真实账号凭据或修改用户数据库；Deno、Windows/macOS 桌面端到端及真实 provider 测试未运行。

原建议按 #424 → #423 → #421 验证和整合。截至 9 月 30 日，#424 和 #423 均已修复、验证、合入并发布，本次 #421 已在独立分支补齐并通过服务端验证（`a5de72d`），尚未真实 UI 测试、合入或发布，完成数保持 2 项。#423 原补丁的重试及客户端错误展示问题已补齐；无需再单独合入原 #423。此处的完成标记指个人 fork 中的问题已解决，不代表上游 PR 已合并。

## 重叠改动与定制保护

| PR 组 | 共同影响 | 整合建议 |
| --- | --- | --- |
| #420 / #447 | MCP schema 规范化 | 选择一份实现，避免重复修改 |
| #437 / #466 | Antigravity 额度、账号及插件 UI | 先比较能力，再处理互相覆盖的状态与翻译 |
| #459 / #483 | 插件凭据生命周期与共享 SDK、registry、state | 联合检查刷新、锁和失败恢复，不能只逐个看是否有文本冲突 |
| #479 / #483 / #437 / #466 | 插件管理 UI | 合入后一律回归原有插件；翻译冲突通过扫描生成解决 |
| #378 / #354 / #353 / #460 | 自动压缩与使用量阈值 | 统一 token 依据、重复压缩和 checkpoint 发布时序 |
| #345 / #474 | 本地规则存储及注入 | 保留现有规则，不引入重复注入或无提示删除 |
| #447 / #433 | Cursor 本地代理路由 | 分开验证 bidi/CLI 与通用转发、TAB、云端请求 |

本次没有修改下面这些目录；后续实际合入时必须保护：

```text
apps/desktop/
├── src/shell/                 # 保留无广告布局，不恢复已删除的 ads 模块
└── src-tauri/
    ├── tauri.conf.json        # 保留个人 fork 更新地址和已有公钥
    └── src/update/mod.rs      # 保留 Windows portable 更新源
server/
├── src/control/              # 不恢复广告接口
├── src/cursor/services/       # 保留规则与公益 TAB 服务行为
├── src/plugin/               # 账号和凭据生命周期，验证并发与持久化
└── migrations/               # 仅按迁移规则升级，以数据库副本验证
.github/workflows/release.yml  # 保留个人发布、签名和更新清单流程
.tauri/                       # 忽略的签名密钥目录，不读取或提交私钥
```

公益 TAB 地址 `https://tab.leokun.cn` 与广告分离，不因“无广告”而删除。此清单中的目录说明是后续核对范围，不表示每个 PR 都改到了它们。

## 后续维护

1. 同步最新 open PR 清单和各 head SHA；新增/变更 PR 重新审查，关闭/已合并项注明状态，不沿用旧结论。
2. 从当时的 fork HEAD 重新运行 merge-tree；此表的冲突结果不能永久沿用。
3. 真正合入前在隔离分支解决冲突、完成对应测试，确认无广告、更新源、签名和 TAB 定制。
4. 实际合入、发版与安装分别记录。该评估文档本身不表示已执行这些操作。

## 固定版本索引

2026-12-30 核对的上游 41 个开放 PR。逐项处理范围见[当前结论](#上游-pr-当前结论)。

| PR | 最新提交 SHA |
| --- | --- |
| [#515](https://github.com/leookun/cursor-byok/pull/515) | `ef0bd94b86818de726008189141773c7b880eaa1` |
| [#514](https://github.com/leookun/cursor-byok/pull/514) | `bf4fab373aaee7cb86c900788cf841f85af09a42` |
| [#513](https://github.com/leookun/cursor-byok/pull/513) | `87ee81dced16f0342b610e0a47d4f9b8e2515db8` |
| [#512](https://github.com/leookun/cursor-byok/pull/512) | `08f5c335c6a00271aa58b8a35bf4f97f68ab27d6` |
| [#510](https://github.com/leookun/cursor-byok/pull/510) | `2d882ea88e8ed6478390b31f8ee912dd07c7f2f7` |
| [#498](https://github.com/leookun/cursor-byok/pull/498) | `c7114878c33076340c0c2f1e77ce4e7512d1960e` |
| [#497](https://github.com/leookun/cursor-byok/pull/497) | `a4199525ab82802d4ed2ac47c2e655bfed04b765` |
| [#496](https://github.com/leookun/cursor-byok/pull/496) | `fda59c5157a057b9f7b603cfafb88d93faba8d1e` |
| [#495](https://github.com/leookun/cursor-byok/pull/495) | `0a8cece135351f9000afe5d7bdd354636b55c68a` |
| [#494](https://github.com/leookun/cursor-byok/pull/494) | `d44e5fe92451ce136018506f079488e90548a1fa` |
| [#493](https://github.com/leookun/cursor-byok/pull/493) | `7ae7b030a07f6e3b65652b932d3e008f70ed892f` |
| [#492](https://github.com/leookun/cursor-byok/pull/492) | `5fff04775a174ba4ba3a1bffe130335fb6883fb0` |
| [#491](https://github.com/leookun/cursor-byok/pull/491) | `c6373fcc30a6153610878247fb8fefb2b2efffc8` |
| [#484](https://github.com/leookun/cursor-byok/pull/484) | `ea5864a20e4de0a830e53e27c37e0b285caeb21f` |
| [#483](https://github.com/leookun/cursor-byok/pull/483) | `122a4b3071b8c90c82985df46e55433c21b56845` |
| [#479](https://github.com/leookun/cursor-byok/pull/479) | `fa3fe67a3ddfa4619d7ee6bc6af1f0e78c702153` |
| [#474](https://github.com/leookun/cursor-byok/pull/474) | `2ad92823908e028f6a342af2e80e7be1725b2ca8` |
| [#466](https://github.com/leookun/cursor-byok/pull/466) | `1cfcf4a994f357f27426387344efc0c795dcc6dd` |
| [#460](https://github.com/leookun/cursor-byok/pull/460) | `98d57a0a605843a9f7d1a8af441772935520d831` |
| [#459](https://github.com/leookun/cursor-byok/pull/459) | `c751da4cf087af3de4cd53a2464d545035961be4` |
| [#458](https://github.com/leookun/cursor-byok/pull/458) | `5b63b8586a22975114e955933022b1f3c64a9de4` |
| [#437](https://github.com/leookun/cursor-byok/pull/437) | `c5d5de08ff922977ecf023d81ee3534d1454157b` |
| [#424](https://github.com/leookun/cursor-byok/pull/424) | `9def2906ee87baa3c127662c560044bb40e480d7` |
| [#423](https://github.com/leookun/cursor-byok/pull/423) | `ba7bf466b3855c26b7c0afa84a5030f97c005a6d` |
| [#421](https://github.com/leookun/cursor-byok/pull/421) | `8c3cedff1a615b16ac963601b8bb964090056104` |
| [#378](https://github.com/leookun/cursor-byok/pull/378) | `1b29c79f1baac8295141f7e96e429b803980d2a1` |
| [#375](https://github.com/leookun/cursor-byok/pull/375) | `50620d9ac5f31b8d57c4e56a05e4f7bfe88c0df8` |
| [#364](https://github.com/leookun/cursor-byok/pull/364) | `386547647f31c16e48f09cbd887898f0294c0a8e` |
| [#360](https://github.com/leookun/cursor-byok/pull/360) | `1c0a50469e894b6eb444270677a70cad51d0c48f` |
| [#354](https://github.com/leookun/cursor-byok/pull/354) | `b8c7696c7514286dce17cf0eb5a1457a4aecce94` |
| [#353](https://github.com/leookun/cursor-byok/pull/353) | `1583059aa177dcf1ce15e674c0b8791bb288afd3` |
| [#350](https://github.com/leookun/cursor-byok/pull/350) | `c3b2cc54e9705594fff917e755a5eb7d7caa766b` |
| [#345](https://github.com/leookun/cursor-byok/pull/345) | `76884f15e9c9e9c3ced0039761fa17fd0d8bdac2` |
| [#343](https://github.com/leookun/cursor-byok/pull/343) | `cfc333dde4643d1285a402dfbc42cb6e9ddcd13c` |
| [#312](https://github.com/leookun/cursor-byok/pull/312) | `0185d15a93b95b1113d155116bca4fd4b413dbe6` |
| [#245](https://github.com/leookun/cursor-byok/pull/245) | `a29f7190b2cdc724515cfe55c3ee481b41cc321c` |
| [#237](https://github.com/leookun/cursor-byok/pull/237) | `ef060ea576d798d8de1cb6d5ab2776853ba1aa36` |
| [#229](https://github.com/leookun/cursor-byok/pull/229) | `9e1a27fe8d8de804bc7c4a48baefa3dde96117e7` |
| [#196](https://github.com/leookun/cursor-byok/pull/196) | `f5c76d330068d5907c04eb0b9efc63a587009592` |
| [#194](https://github.com/leookun/cursor-byok/pull/194) | `4dff94b95b7132311119cc0e1b0fe7fd0766e2b3` |
| [#193](https://github.com/leookun/cursor-byok/pull/193) | `3e5e035043bb8b04393c10a8f93ad82e687214cf` |

### 历史评估版本

#360 在 [12 月 15 日复核](https://github.com/haohaomin/cursor-byok/blob/89af331fae94f4664dad85b028980950133acb61/docs/history/pull-requests/2026-12-15-pr360-474-510.md)时的 head 为 `054e2cc143d3d22928010abae79b95b668ae1a58`。以下十项已不在本次开放列表。#433 于 2026-12-29 关闭，未合并，保留[当时的路由评审](#433硬编码拒绝请求早于正常分流)。早期文件、检查、冲突和评论链接见 [9 月 28 日快照](history/pull-requests/2026-09-28.snapshot.json)。

| PR | 历史 head SHA |
| --- | --- |
| [#433](https://github.com/leookun/cursor-byok/pull/433) | `a5b1ce085d6a48e9fa83866f49dbb198ae753c70` |
| [#447](https://github.com/leookun/cursor-byok/pull/447) | `4dfabeeadd0c4e01fa6cb7761cbcb8d74b7dc6ae` |
| [#420](https://github.com/leookun/cursor-byok/pull/420) | `4d51f9714057f83c347877e436ebc5c7190f4da6` |
| [#293](https://github.com/leookun/cursor-byok/pull/293) | `e3f26f8fec05dbd40153494783aa261d9016d823` |
| [#227](https://github.com/leookun/cursor-byok/pull/227) | `312cc559dd40ff5a64f3d5afbb5dba5eb9a93e06` |
| [#216](https://github.com/leookun/cursor-byok/pull/216) | `d763b179563ec1fe603c650e8c9291dcaaf8e1f2` |
| [#211](https://github.com/leookun/cursor-byok/pull/211) | `d280adae51f691aaa1eb44240416f55d90084d05` |
| [#210](https://github.com/leookun/cursor-byok/pull/210) | `f9792dc1fb88b50c2557a89d84a62cbe2c03a5a1` |
| [#208](https://github.com/leookun/cursor-byok/pull/208) | `0a3c5ffd21c9a3ff12bfeb334f6e576773ccaaa4` |
| [#198](https://github.com/leookun/cursor-byok/pull/198) | `6b1bca7efc308b28276af0ecfab8cd4524f141f7` |
