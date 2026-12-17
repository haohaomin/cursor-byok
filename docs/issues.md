# Issue 清单

2026-12-17 [#251 Task 固定枚举](history/issues/2026-12-17-issue251-task-schema.md)已补修，三种协议各四轮角色切换通过。

2026-12-17 [#251、#244 只读角色重启及重传](history/issues/2026-12-17-issue251-restart.md)修复省略角色目录、同 ID 重传和跨摘要分支权限丢失。

2026-12-17 [#477、#172 子代理跨连接恢复](history/issues/2026-12-17-issue477-transport.md)新增 16 组验证，三次恢复仅第一次重新派发。

2026-12-17 [#126 与 #110 的 Anthropic 输入检查](history/issues/2026-12-17-issue126-anthropic.md)修复首帧参数丢失和冲突派发，79 组回放通过。原始渠道仍待复现。

2026-12-17 [#110 关联的 Anthropic 截断回放](history/issues/2026-12-17-pr423-truncation.md) 旧实现会让后续结束信号覆盖截断，已独立补修。

2026-12-17 [#300 执行器直接结束时误读终端输出](history/issues/2026-12-17-issue300-stdout.md) 补修无日期及过期记录，双协议 24 组回放通过。

2026-12-17 [#444、#214 压缩后可见的待办](history/issues/2026-12-17-issue444-checklist.md) 修复摘要遗漏任务 ID 和正文。随机 ID 与分支回放 20 组、48 次重启通过。

2026-12-17 [#379、#102、#214 工具参数结束](history/issues/2026-12-17-issue379-arguments.md) 复现 5 种错误调用落库，修复后 26 组分帧回放通过。

2026-12-17 [#327 目标结束后收到旧暂停通知](history/issues/2026-12-17-issue327-late-pause.md) 复现并修复完成或清除后重启目标。双协议 18 组、36 次重启通过。

2026-12-17 [#504、#337、#172 已送达追问跨摘要重传](history/issues/2026-12-17-issue504-receipts.md)修复重复追加、额外模型调用和误取消当前工具。

2026-12-17 [#123 Debug 配置在提示词中的处理](history/issues/2026-12-17-pr229-runtime.md)已补齐，原日志服务和客户端验收状态保持。

2026-12-17 [#139、#373 压缩后继续对话](history/issues/2026-12-17-issue139-compaction.md)补修计划引用丢失。切回旧分支后继续使用原计划。

2026-12-17 [#296、#341、#464 跨摘要选择旧编辑分支](history/issues/2026-12-17-issue296-summary.md)的 12 组重传和重开均保留所选版本。

2026-12-17 [#244、#251 运行中追问](history/issues/2026-12-17-issue244-live-role.md)修复角色错用、提醒缺失和前置文字换行。

2026-12-17 [#477 子代理重启后收到新输入](history/issues/2026-12-17-issue477-identity.md)修复空 ID 且省略快照时丢掉上一轮的问题。原客户端待复测。

2026-12-17 [#337、#172 摘要交付时停止并重发追问](history/issues/2026-12-17-issue337-summary.md)24 组回放通过，取消与重启分别核对。原生队列仍待验。

2026-12-17 [#214 待办更新失败](history/issues/2026-12-17-issue214-invalid-todo.md)修复错误操作被记为成功后整轮中断的问题。两种协议的纠正、自动压缩和分帧共 39 组通过，原模型仍待验证。

2026-12-17 [#244、#373、#444 通知等待写锁](history/issues/2026-12-17-issue244-summary-race.md)解决预检后摘要切换导致的文件审阅和存档丢失。新增四组交错回放通过。

2026-12-17 [#473 分段读取及 #300 终端等待](history/issues/2026-12-17-issue473-window.md)补修返回范围不足、终端文本缺尾时误报成功的问题。两种协议各九次调用通过。

2026-12-17 [#192、#473 和 #296 的文件基线](history/issues/2026-12-17-issue192-partial.md)补修未标记截断却少于声明行数的读取。三种编辑工具都不再据此请求整文件覆盖。

2026-12-17 [#373、#444 压缩提交后异常退出](history/issues/2026-12-17-issue373-commit-gap.md)修复重启丢失审阅和历史回合、#244 状态通知先到只保留任务卡片的问题。20 组回放通过。

2026-12-17 [#244、#504 迟到通知与历史回退](history/issues/2026-12-17-issue244-archive.md)补修省略客户端快照时的空存档和历史 JSON 重新编码导致的错位。24 组回放均通过。

2026-12-17 [#244 后台任务状态归属](history/issues/2026-12-17-issue244-reused-call.md)修复两个子代理复用工具调用 ID 时的旧状态覆盖。父任务自动压缩后重传的前台和后台路径均通过。

2026-12-17 [#444、#373 相关的压缩提示词切换](history/pull-requests/2026-12-17-pr360-131-132.md)现已覆盖目录超过 256 项及运行中改选。#445 的 Grok 续期判断未因上游 #360 新增提交而改变。

2026-12-17 [#172、#504、#373、#444 压缩后恢复](history/issues/2026-12-17-issue504-compaction.md)修复旧检查点重复派发写入、界面遗失摘要，以及手动压缩重试时 Hook 身份变化。原报告环境待验。

2026-12-16 [#504、#379 写入调用](history/issues/2026-12-16-issue504-write.md)修复了缺参调用污染历史，以及失败响应仍派发写入的问题。原帖触发条件待验。

2026-12-16 [#373、#444 压缩前的追问](history/issues/2026-12-16-issue444-live.md)修复已送达要求在摘要后消失、存档引用指向用户输入的问题。连续压缩后仍保留两条新要求。

2026-12-16 [#244、#504 同文分支](history/issues/2026-12-16-issue244-branch.md)已修复后台通知继承另一分支回复的问题。[#192、#473 编辑预读](history/issues/2026-12-16-issue192-redacted.md)遇到脱敏回执时停止写入。两项均为独立复现，原帖原因仍待验。

2026-12-16 [#244、#504 迟到子代理](history/issues/2026-12-16-issue244-late-child.md)恢复时不再重复创建。另在 Desktop 和 Glass 的隔离方法里验证了 [#155 摘要收尾后的通知重查](history/issues/2026-12-16-issue155-recheck.md)，实际窗口触发条件待验。

2026-12-16 [#379、#102 和 #126 的 Responses 工具调用](history/issues/2026-12-16-issue379-output.md)已补修同一输出项重复执行、工具与文本互换后仍执行以及首帧参数丢失。原始报告仍待验。

2026-12-16 [#172、#504 连续断线及取消卡片](history/issues/2026-12-16-issue172-resume-disconnect.md)修复首个检查点缺少待执行工具、交替重传重复派发，以及取消后工具被标成不支持的问题。

2026-12-16 [#172 跨两次运行结算的工具](history/issues/2026-12-16-issue172-split-batch.md)在停止后追问时保留完整结果与取消信息，修复先前只检查最后一次运行的问题。

2026-12-16 [#172、#504 恢复时附带新上下文](history/issues/2026-12-16-issue172-resume-context.md)修复连续重传旧批次时重复派发 Shell 和 Read。

2026-12-16 [#244、#504 接管后再次中断](history/issues/2026-12-16-issue244-takeover.md)补齐接管后、下一批次开始前的缺失回执落库。已登记且可唯一核对的子任务重启后不会重派。

2026-12-16 [#251、#244 只读角色](history/issues/2026-12-16-issue251-readonly.md)修正 Task 派发和子运行的直接文件限制，验证大小写不同的自定义角色、内置 cursor-guide 与普通角色。

2026-12-16 [#139、#296 模式切换](history/issues/2026-12-16-issue139-retry.md)修复跨分支重试误用 Agent、Ask 下直接编辑文件和运行中追问未更新保存模式。两种协议共 18 组回放通过。

2026-12-16 [#244 后台通知](history/issues/2026-12-16-issue244-identity.md)修复关联 ID 首尾空白导致的重复唤醒。重启、同批重传与不同线程对照共六组通过。

2026-12-16 [#337 停止前后的队列回执](history/issues/2026-12-16-issue337-late.md)补齐原运行停止后同批到达的追问。16 组服务回放均能在新连接重试，原生自动发送仍待核对。

2026-12-16 [#301 一次性 Shell 回执](history/issues/2026-12-16-issue301-direct.md)修复合并正文丢失、终态无正文时漏掉流式片段以及普通 JSON 被二次截断。原生空白气泡待验。

2026-12-16 [#172、#244 转后台与换连接追问](history/issues/2026-12-16-issue172-background.md)已补修。另修复 [#172、#473 图片确认和停止同批到达](history/issues/2026-12-16-issue172-image.md)时丢失已确认图片的问题。原环境仍待验收。

2026-12-16 关联 #444、#373 的[压缩文件选择](history/pull-requests/2026-12-16-pr131-prompt-files.md)已核对两种协议和四语言设置页。原帖的摘要质量与真实客户端验收仍保留。

2026-12-16 [#444、#373 压缩累计重试与恢复](history/issues/2026-12-16-issue444-retry-budget.md)已复现并修复，六组独立服务回放通过。[预热与拒绝重试](history/pull-requests/2026-12-16-pr360-131-132.md)补齐连接和错误提示，原帖环境待验。

2026-12-16 [#379、#102 的 Responses 输出项错配](history/issues/2026-12-16-issue379-item-id.md)已独立复现并修复。回环 WebSocket 重新建连、待办重试及工具配对通过，原报告仍待验。

2026-12-16 [#296、#341、#464 输入重传的编辑分支](history/issues/2026-12-16-issue296-anchor.md)独立复现并修复。十组服务回放核对模型历史、编辑卡片和 Review 文件版本，原生按钮待验。

2026-12-16 [#244、#504 进程异常退出](history/issues/2026-12-16-issue244-fork-restart.md)已补修。恢复时核对未结算分支及同批 Read，确保只补发尚未完成的读取。

2026-12-16 [#244、#504 断线重派分支](history/issues/2026-12-16-issue244-fork-disconnect.md)已独立复现并修复。父任务结算时已确认唯一子对话，重启后不重派。原生窗口和原报告现场待验。

2026-12-15 开发版补齐 [#244 本地 Task 分支](history/issues/2026-12-15-issue244-fork.md)。父对话历史与模型参数可交给新子代理，重启后按子代理 ID 续跑。跨代理发信和原生界面待验。

2026-12-15 [#301、#302、#155 的 Shell 结果与路径](history/issues/2026-12-15-issue301-shell.md)修复异常关流丢失文字、退出原因与输出文件位置缺失。两种协议 32 组回放通过，原生气泡和模型自主选路待验。

2026-12-15 开发版修复 [#300、#244 未知退出码误报完成](history/issues/2026-12-15-issue300-unknown.md)。另验证 [#477 子任务完成时停止父对话](history/issues/2026-12-15-issue172-stop.md)，4 组重启均未重派。

2026-12-15 开发版修复 [#337 停止时丢失排队追问回执](history/issues/2026-12-15-issue337-stop.md)。4 组重启与重发验证通过，原帖自动发送现场待验。

2026-12-15 开发版修复 [#172 停止后丢结果和恢复时重派](history/issues/2026-12-15-issue172-stop.md)。两种协议 18 组停止回放、4 组 #174 故障重试通过。#504 原始对话待验。

2026-12-15 [#341 本地回滚](history/issues/2026-12-15-issue341-checkout.md)复现原文件登记或目标检查点缺失时消息切回但文件未保存。两种协议合计 26 组验证通过。原帖根因与真实按钮待验。

2026-12-15 开发版修复 [#244 过期问题唤醒父对话](history/issues/2026-12-15-issue244-visible.md)。两种协议均验证重启、乱序和重传，独立任务仍可提问。完整编排待验。

2026-12-15 开发版修复 [#244 提醒覆盖任务结果和新问题](history/issues/2026-12-15-issue244-attention.md)。31 项定向通过，另按 #477 的卡片路径验证两种协议共 14 个检查点。原帖卡住原因待验。

2026-12-15 开发版修复 [#327 目标续跑与 #244 后台通知恢复](history/issues/2026-12-15-issue327-checkpoint.md)。42 项定向测试通过。空缓存恢复、压缩交接和迟到通知已回放，真实客户端待验。

2026-12-15 开发版补齐 [#296、#464 历史卡片和 #473 已完成 Read 图片](history/issues/2026-12-15-issue296-turns.md)。空缓存客户端可直接解码恢复内容。原生界面待验。

2026-12-15 开发版修复 [#126、#389 的 MCP 参数和目录刷新](history/issues/2026-12-15-issue126-mcp.md)。四组回放覆盖模拟认证后调用、失败纠正和新运行隔离。原报告仍待复现。

2026-12-15 开发版修复 [#373、#444 自动压缩和失败恢复](history/pull-requests/2026-12-15-pr378-compaction.md)。仅错误码提示超限时也会启动压缩，替换校验失败仍保存已接收的追问。两种协议验证重启续答和分批保留工具内容，真实客户端和原供应商待验。

2026-12-15 开发版补修 [#53、#174 流内错误、账号冷却及模型组重试](history/issues/2026-12-15-issue53-stream-errors.md)。八组回环通过。四类校验错误只请求一次，部分输出后只在原模型继续。真实 Cursor 操作和原供应商待验。

2026-12-15 开发版修复 [#379、#102 核查中发现的 Chat 工具名称和调用 ID 分帧截断](history/issues/2026-12-15-issue379-tool-identity.md)。内置 Chat 与插件两条路径均已回归，原报告中的 Responses 错误尚未复现。

2026-12-15 开发版修复 [#244 后台任务更正被父对话旧检查点覆盖](history/issues/2026-12-15-issue244-corrections.md)。正常结束、取消及服务重启回归通过，真实工作台发出更正的场景待验。

2026-12-15 [#473 Read 图片交付及 #508 代理切换](history/pull-requests/2026-12-15-pr360-474-510.md)。开发版已修复 Read 完成卡片引用未同步图片、完整图超限误报和断线恢复。两种模型协议及管理接口代理切换已验证。原报告环境仍待验。

2026-12-14 开发版修复 [#467 编辑器扩展经接管端口绕过系统代理](history/issues/2026-12-14-issue467-extension-proxy.md)。HTTPS 隧道和普通 HTTP 已在本地验证，原 V2EX 插件与 Clash 组合待验。

2026-12-14 开发版修复 [#337、#461 乱序追问丢失、首包缺号无限等待和下一轮首条追问未确认](history/issues/2026-12-14-issue337-gap.md)。延迟三秒补包后正常续跑，永久缺号约 30 秒后明确报错。原环境仍待验。

2026-12-14 开发版修复 [#337、#172 恢复准备期上下文丢失和普通消息再次提交](history/issues/2026-12-14-issue337-resume.md)。40 组回环验证通过，其中 32 组普通消息回放到 Desktop 方法后未重发。原帖派发路径待验。

2026-12-14 开发版修复 [#337、#172 跨连接重传重复调用模型和误开回合](history/issues/2026-12-14-issue337-replay.md)。两种协议共 32 组进程重启验证通过。#337 原帖所述客户端队列卡住及思考档位仍待验。

2026-12-14 开发版修复 [#172、#244、#337 中断时丢失工具结果、追问合并和跨入口重传](history/issues/2026-12-14-issue172-steering-results.md)。Chat 和 Responses 均验证四次追问形成四个新回合，模拟模型可从输入历史找回中断前两段随机码，包括手动停止后携带旧检查点的场景。原生界面待验。

2026-12-14 开发版修复 [#244、#300 的 Await 异常回包和超时](history/issues/2026-12-14-issue244-await-delivery.md)。补读失败保留子代理状态，未获状态时明确报错。两种协议都已验证等待期间收到通知的处理。

2026-12-14 开发版修复 [#244 后台通知跨线程误去重和历史合并](history/issues/2026-12-14-issue244-notification-threads.md)。不同线程的同文消息分别显示，原样重传不重复唤醒模型。真实项目 UI 待验。

2026-12-14 开发版修复 [#296、#464 编辑卡片换行误报](history/issues/2026-12-14-issue296-line-endings.md)。另核对 [#415 User 技能的远程打开位置](history/issues/2026-12-14-issue415-uris.md)。三项均缺原环境验收。

2026-12-14 开发版修复 [#477 子代理首包被拒后仍占用连接](history/issues/2026-12-14-issue477-admission.md)。四种父请求头组合均能在有效重试后恢复父任务。原帖卡住时的请求仍缺失。

2026-12-14 开发版修复 [#473 Read 截断和空文件误判](history/issues/2026-12-14-issue473-output.md)。模拟 Chat 和 Responses 均可收到截断提示并按指定范围重读。缺原帖工具调用，保留未完成。

2026-12-14 开发版修复 [#300、#244 后台 Shell 等待](history/issues/2026-12-14-issue300-await.md)。执行器异常和中止可及时结束等待，运行中的相似输出不再触发提前完成。原生界面延迟待验。

2026-12-14 开发版修复 [Chat 插件误判结束和工具截断后重试](history/issues/2026-12-14-issue379-chat.md)。#379 原帖所述后台回调缺 ID 仍未复现。

2026-12-14 开发版修复 [Responses 末帧漏掉工具调用与截断误报完成](history/issues/2026-12-14-issue214-responses.md)。两次 TodoWrite 已按序执行，原 #214 模型和 #102 旧历史仍待验。

2026-12-14 开发版修复 [#104 多根工作区附件丢失](history/issues/2026-12-14-issue104-attachments.md)。另从原图确认 [#133 编辑器选区连接错误](history/issues/2026-12-14-issue133-open-chat.md)，现版交接条件已隔离验证。两项均待原生验收。

2026-12-14 开发版修复 [#337 已到达服务端的排队消息丢失、取消和重传问题](history/issues/2026-12-14-issue155-337-turn-end.md)。新增五项回归和两组本地 HTTP 验证通过。原帖仍缺同次客户端发送记录。

2026-12-14 开发版已修复 [#346 模型目录默认 High 覆盖已保存的强度](history/issues/2026-12-14-issue346-subagent-parameters.md)。Desktop 和 Glass 的隔离解析各 288 组通过，原生卡片和实际供应商仍待验。

2026-12-14 开发版修复 [#45 混合路径与损坏缓存恢复](history/issues/2026-12-14-issue45-indexing-analysis.md)。隔离服务中 16 次截断缓存后均可直接搜索，真实 Cursor 界面待验。

2026-12-14 开发版修复 [#172 断线后的工具展示、#244 后台状态、#199 嵌套 MCP 声明和 #294 工具图片过滤](history/issues/2026-12-14-issue172-tool-cards.md)。均为本地回归，原报告环境待验。

2026-12-14 开发版补齐 [Task 占位卡片索引、选中子代理和选区位置](history/issues/2026-12-14-issue244-task-dispatch.md)。另在 Cursor 3.34.8 隔离复现[摘要后通知滞留和用户消息交接失败](history/issues/2026-12-14-issue155-337-turn-end.md)。原帖状态不变。

2026-12-14 开发版修复 [#317 本地模型目录被上游阻塞](history/issues/2026-12-12-issue317-catalog-route.md)、[#473 读取范围](history/issues/2026-12-04-issue473-read-check.md)及 [#192 局部读取后误写全文](history/issues/2026-12-04-issue192-tool-choice-check.md)。均为本地独立复现，原帖原因仍待核实。

2026-12-14 补充 [#301 Shell 事件顺序和回放](history/issues/2026-10-09-issue301-check.md)、[#254 自定义 HTTPS TAB 服务](history/issues/2026-11-06-issue254-tab-baseurl-check.md)及 [#126 Google 插件工具参数](history/issues/2026-12-14-issue470-google-models.md)。原生客户端和原报告环境仍待验收。

2026-12-14 [#470、#440 内置 Google 插件](history/issues/2026-12-14-issue470-google-models.md)已在开发版修正模型 ID、输出上限、项目缺失和断流处理。隔离测试通过，原账号错误仍未复现，主表统计不变。

2026-12-14 开发版修复 [#121 模型组误转发](history/issues/2026-12-14-issue121-model-routes.md)和 [#461、#442 排查中复现的连接问题](history/issues/2026-12-14-issue461-transport.md)。已区分 [#476 两种远程入口](history/issues/2026-12-14-issue476-remote-control.md)，原帖入口待确认。主表仍为 **100 项，13 已完成、57 部分完成、30 未完成**。

2026-12-14 [#346、#118 子任务参数传递](history/issues/2026-12-14-issue346-subagent-parameters.md)已复现并在本地补修，两项调整为部分完成。当前主表 **100 项，13 已完成、57 部分完成、30 未完成**。

2026-12-14 开发版新增 [#122 对话图片与原图下载](history/issues/2026-12-14-issue122-gallery.md)和 [#311 Explore 按单价选模型](history/issues/2026-12-14-issue311-explore.md)，两个开关均默认关闭。两项仍为部分完成，主表统计不变。

2026-12-14 #45 接入本地 RepositoryService，完成上传、增量索引与协议检索，原生 Cursor UI 未验收，调整为部分完成。主表逐行复算为 **100 项，13 已完成、55 部分完成、32 未完成**，补充表仍为 6 项。B 级小计为 **3 / 28 / 18**，C 级为 **4 / 18 / 2**。更早统计保留为历史快照。[实现与边界](history/issues/2026-12-14-issue45-indexing-analysis.md)。

2026-12-12 清单状态复核：确认 #472 评论者与原作者为同一账号；原作者称升级 Cursor 后运行中断已恢复，但未给升级前后版本、模型和请求记录。将 #472 从未完成调整为部分完成，不归因于 BYOK 修复；主表现为 **100 项：13 已完成、50 部分完成、37 未完成**，B 级小计相应为 **3 / 27 / 19**。其余状态未改。

2026-12-12 #155 服务端交接续修：复现连续摘要替换时第二次摘要继承并消费待续答通知，以及通知过滤后回退旧摘要检查点；现仅实际继承的输入参与基点选择，完成通知留给普通 Run，续答使用最新成功摘要。新增 4 项，完整服务端 1111 通过、0 失败、51 忽略，Clippy/格式通过；一次既有 #172 顺序断言全量首跑失败、单项与完整复跑通过，保留该边界。#155 仍部分完成，真实 Cursor 自动派发未解决。[交接修复与验证](history/issues/2026-12-12-issue155-summary-handoff.md)。未推送、触发 Actions 或发布。

2026-12-12 #155 服务端续修：独立复现后台完成通知在手动摘要期间已入库却没有模型续答，现等待摘要收尾后由普通 Run 认领并续答。新增 6 项回归通过，服务端全目标 **1107 通过、0 失败、51 既有忽略**，Clippy/格式通过。Cursor 尚未派发通知的客户端故障仍独立未解决，#155 保持部分完成；主表仍为 **13 / 49 / 38**。未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-12-issue155-summary-followup.md)。

2026-12-12 清单盘点：主表 **100 个唯一 Issue：13 已完成、49 部分完成、38 未完成**，另有 **6 项补充记录**。本轮未改变完成状态；补齐上一轮 #444 的 58 项验证记录，并纠正 #55 测试基线与 #111 源码检查/HTTP 验证边界。#314 保持“当前隔离构建未复现”，不视为原报告已修复。仅本地文档收尾，未推送、触发 Actions 或发布。

2026-12-12 #444 摘要与实时上下文复核：压缩 56 项、摘要期间中断 1 项、手动摘要保留最新上下文 1 项，共 **58 项通过、0 失败**；未发现当前修复回归。真实 Grok/Cursor 摘要质量仍待验收，保持部分完成。[当前复核](history/issues/2026-12-12-issue444-rerun.md)。未推送、触发 Actions 或发布。

2026-12-12 #327 目标生命周期复核：目标工具专项 16 项、子代理通知续跑 9 项，共 **25 项通过、0 失败**；覆盖迟到清除、新目标归属、暂停/恢复、压缩/重开、并发唤醒和通知状态。真实 Cursor 目标 UI/自动通知仍待验收，保持部分完成。[当前复核](history/issues/2026-12-12-issue327-rerun.md)。未推送、触发 Actions 或发布。

2026-12-12 #55 规则作用域复核：当前专项库测试 9 项、本地规则集成 2 项，共 **11 项通过、0 失败**；覆盖同正文全局/目录规则保留、重复规则去重、来源与作用域及实际请求上下文。原 UI/模型轨迹仍未验收，保持部分完成。[当前复核](history/issues/2026-12-12-issue55-rerun.md)。未推送、触发 Actions 或发布。

2026-12-12 #296 / #464 当前复跑：编辑、检查点、压缩、写入保护、计划和提示词相关套件共 **683 项通过、0 失败、51 忽略**；Review 文件状态、未知删除基线、断线恢复和摘要边界继续通过。真实 Cursor Review/回滚、原作者环境及原文恢复仍待验，保持部分完成；未推送、触发 Actions 或发布。[当前复核](history/issues/2026-12-12-issue296-rerun.md)。

2026-12-11 #323 导入失败续验：字段校验失败、第二条数据库写入失败均未留下部分导入，已有配置及源 YAML 不变；SQLite 重开后可重试并保持幂等。导入专项 **3 项通过**，定向 Clippy/格式检查通过，未发现新生产缺陷；原 beta 版本及旧文件来源仍未知，保持未完成。主表复算 **13 / 49 / 38** 不变，未推送、触发 Actions 或发布。[验证与边界](history/issues/2026-12-11-issue323-import-atomicity.md)。

2026-12-11 #436 / #256 平台边界核查：Fedora 当前代码已设置 AppIndicator 菜单，补齐桌面会话/托盘宿主/依赖的只读排查；Windows 原闪退栈来自旧 Wails，不能把关联框架 Issue 关闭当现版修复。两项均保持未完成，主表 **13 / 49 / 38** 不变；#192 / #102 无新增原始故障信息。仅文档更新，未改生产代码、推送、触发 Actions 或发布。[核查记录](history/issues/2026-12-11-issue436-256-platform-boundaries.md)。

2026-12-11 #172 / #244 交接输出续验：新增流式文字中途交接、成功 Read 后另一 Read 等待时交接两项回归；旧连接停止确认后，新连接及 SQLite 重开恢复仍保留已输出文字、成功结果和历史前缀，只有等待工具被取消，不重执行工具。相关 **68 项通过**，定向 Clippy/格式检查通过，未发现新生产缺陷；两项保持部分完成，主表 **13 / 49 / 38** 不变。仅本地测试与证据，未推送、触发 Actions 或发布。[验证与边界](history/issues/2026-12-11-issue172-handoff-output.md)。

2026-12-11 #172 实时中断续修：独立复现普通补充消息和 InjectContext 打断时丢失已输出文字，现先持久化文字并确认检查点，再追加新指令。两条失败回归转绿，覆盖数据库重开、连续恢复、历史前缀和工具不重执行；服务端全量 **1094 通过、0 失败、51 项既有忽略**，全目标 Clippy/格式检查通过。真实 Cursor UI、外部供应商和显式旧检查点仍待验收，保持部分完成；主表重新逐行核对为 **100 项：13 已完成、49 部分完成、38 未完成**。新增修复仅本地，未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue172-live-steering.md)。

2026-12-11 #244 启动失败续修：独立复现 Run 数据库认领/首次输入提交失败后继承输入丢失，现保留当前 Run 的待确认副本，提交成功才移除，失败交还下一连接。两条失败回归转绿，新增所有权/顺序控制通过；服务端全目标 **1092 通过、0 失败、51 既有忽略**，Clippy/格式通过。真实 Cursor/供应商和完整编排仍待验，保持部分完成及主表 **13 / 49 / 38**；未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue244-startup-failure.md)。

2026-12-11 #119 原生续验：无签名独立 macOS 应用 + 临时 HOME 实测同版本提醒记录仅领取一次，阻塞原管理端口后换端口重启仍去重，新版本继续提醒，HTTP 204 不提醒，手动检查仍展示可安装版本。4 次功能验收通过，另一次启动取消；5 次运行均退出码 0，SQLite 记录和时间戳经重启保持；真实签名更新包/下载/安装及其他平台未验，保持部分完成。未操作安装版，未推送、触发 Actions 或发布。[原生验收与边界](history/issues/2026-12-11-issue119-native-update.md)。

2026-12-11 #174 HTTP 恢复续验：新增有/无客户端检查点两项回归，实际 HTTP 九次残缺 SSE 重试耗尽后关闭重开 SQLite，再 Resume；已输出文字与 Read 结果各保留一次，模式提示和历史前缀稳定。合计 619 项通过、0 失败、51 项既有忽略，Clippy/格式通过；未复现新生产缺陷，原供应商与真实 Cursor UI 仍待验，保持部分完成及主表 **13 / 49 / 38**。未推送、触发 Actions 或发布。[验证与边界](history/issues/2026-12-11-issue174-http-recovery.md)。

2026-12-11 #371 原生续修：独立 macOS 应用复现端口变化后 localStorage 主题选择丢失，现改用已有设置表持久化并在 React 前加载主题。修复后 55284 → 57367 原生重启保留浅色；前端 33 项、完整工作区 1151 项通过（0 失败、51 既有忽略），Clippy/构建通过。系统实时变化与 Windows/Linux 原生仍待验，保持部分完成，主表 **13 / 49 / 38** 不变。补丁仅本地，未推送、触发 Actions 或发布。[复现、修复与边界](history/issues/2026-12-11-issue371-native-theme.md)。

2026-12-11 #172 普通工具断线续验：新增 Read / Shell 成功后、检查点 KV 确认前断线回归；重开 SQLite 并连续恢复两次，完整结果和历史前缀保留，工具不重复执行。相关 55 项通过，Clippy/格式通过；未复现新生产缺陷，真实 Cursor 与卡片重放仍待验，保持部分完成及主表 **13 / 49 / 38**。未推送、触发 Actions 或发布。[验证与边界](history/issues/2026-12-11-issue172-tool-disconnect.md)。

2026-12-11 #444 摘要期间输入续验：新增普通/中断输入 × 摘要成功/失败四项回归，确认恰好一次提交、上下文顺序及 SQLite 重连恢复；压缩 56 项、中断 24 项通过，Clippy/格式通过。未发现新生产缺口，并纠正前轮“压缩前输入”与“摘要期间输入”的时序表述。真实 Grok/Cursor 仍待验，主表 **13 / 49 / 38** 不变；未推送、触发 Actions 或发布。[证据与边界](history/issues/2026-12-11-issue444-summary-input.md)。

2026-12-11 #370 原生续验：隔离 macOS 应用加载 120 个合成模型，滚轮双向移动、滚动条首尾拖动、固定标题/底栏及取消/Esc 焦点恢复通过；原作者环境及 Windows/Linux 原生仍待验，保持部分完成。主表复算为 **13 已完成 / 49 部分完成 / 38 未完成**（100 个唯一 Issue）。[验收与截图](history/issues/2026-12-11-issue370-native-scroll.md)。同时更正 #244 全目标计数为 1,078 项，538 仅为单元测试数；未推送、触发 Actions 或发布。

2026-12-11 #244 运行时动作错误边界：独立复现运行中未知 `ConversationAction` 只记录 warning、客户端收不到结果的缺口；现已返回带动作名称的 `invalid_argument` 结束帧。中断套件 24 项、cursor-server 全目标 1,078 项（538 单元 + 540 集成）、Clippy 与格式通过；跨代理投递、完整协调器和真实 Cursor UI 仍待验，保持部分完成。[修复与边界](history/issues/2026-12-11-issue244-runtime-actions.md)。未推送、触发 Actions 或发布。

2026-12-12 #477 当前提交复核：上游 Issue 与修复 PR #484 仍 OPEN；当前 checkout `0e7743d3` 的 `subagent_admission` 专项 **13 项全部通过**，覆盖父请求/工具头单独缺省、空头拒绝、缺省 `message_id`、重试幂等及角色持久化。原作者未确认日志与该错误相符，Windows 客户端和真实 Agent UI 仍待验，保持部分完成。[当前复核](history/issues/2026-12-12-issue477-recheck.md)。未推送、触发 Actions 或发布。

2026-12-12 A 级环境复核：#482 仍 OPEN 且无评论，本机无 LM Studio、`lms` 或 1234 端口服务；#469 仍 OPEN，正文已确认 Cursor 3.21.16 与本地代理 `127.0.0.1:64674`，评论另报 TLS 证书错误，但仍没有目标主机、完整证书链或可用 Remote SSH Agent 会话。两项均保持既有部分完成状态，见 [#482 复核](history/issues/2026-12-10-issue482-recheck.md) 与 [#469 复核](history/issues/2026-12-10-issue469-recheck.md)。未推送、触发 Actions 或发布。

2026-12-11 #444 压缩中上下文续修：独立复现同一 Run 先收到新上下文、随后摘要时会把启动时旧 `request-context` 一并恢复；已修复为只保留最新实时上下文，新增失败回归转绿。压缩 52 项、中断 24 项及 cursor-server 全目标测试通过（其中单元测试 538 项），Clippy/格式通过；真实 Grok/Cursor 摘要质量仍未验，保持部分完成。[修复与边界](history/issues/2026-12-11-issue444-live-context.md)。未推送、触发 Actions 或发布。

2026-12-11 #471 原生备份续验：当前源码 macOS 独立应用已完成菜单导出、另一个空 HOME 中的原生文件选择器导入和重复导入；2 个模型、2 个渠道（含空渠道）、成员及发布范围恢复，重复导入无新增。未发现需修正的生产代码；另一台机器及 Windows/Linux 原生选择器仍待验，保持部分完成。主表仍为 **13 / 49 / 38**；安装版未动，未推送、触发 Actions 或发布。[实测与边界](history/issues/2026-12-11-issue471-native-backup.md)。

2026-12-11 #104 运行中环境续修：独立复现并修正切换后工具仍使用旧工作区、终端目录及 Plan cwd 的三处遗漏；三个新增回归覆盖 38 个组合，延迟加载后的续跑也保留新环境。服务端全量 **1077 通过、0 失败、51 项既有忽略**，全目标 Clippy/格式通过；原生 Set up workspace UI 与远程访问仍待验收，保持部分完成及主表 **13 / 49 / 38**。补丁仅本地，未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue104-live-environment.md)。

2026-12-11 #296 / #464 删除契约续查：Cursor 3.34.8 原生执行器六项临时文件实验及服务端编辑专项九项通过。确认删除前原文读取有 50 MiB 上限，读取失败/超限可成功删除但不返回原文；未发现非空截断，未改生产代码。真实 Review/回滚和未知原文首次删除仍未解决，两项保持部分完成，主表 **13 / 49 / 38** 不变。未推送、触发 Actions 或发布。[契约与边界](history/issues/2026-12-11-issue296-delete-contract.md)。

2026-12-11 #123 续验：新增 SQLite 重开后 Debug / Agent 模式切换、两种运行中输入入口的日志配置省略/清空/恢复回归；专项及相关检查共 **647 通过、0 失败、51 项既有忽略**，Clippy/格式通过；当前未复现配置复用缺口，未改生产代码。真实 Debug 对话、日志 POST 和原 Windows 环境仍待验，保持部分完成。逐行复核主表仍为 **100 个唯一 Issue：13 / 49 / 38**，另有 6 项补充；未推送、触发 Actions 或发布。[验证与边界](history/issues/2026-12-11-issue123-live-debug.md)。

2026-12-11 #327 归属续修：独立复现并修正传入会话元数据绕过已保存目标归属、子代理缺省目标字段绕过清除限制两项缺口；16 项目标专项及服务端全量 **1072 通过、0 失败、51 项既有忽略**，全目标 Clippy/格式通过。真实 Cursor/模型仍待验，保持部分完成及主表 **13 / 49 / 38**。补丁仅本地，未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue327-goal-ownership.md)。

2026-12-11 #327 目标清除续修：独立复现并修正迟到的旧清除通知误删新目标；重开 SQLite 后仍可恢复新目标，当前检查点清除正常。服务端全量 **1070 通过、0 失败、51 项既有忽略**，全目标 Clippy/格式通过；另清理上一轮 #55 测试中的不必要克隆。真实 Cursor 目标 UI/自动通知仍待验，保持部分完成及主表 **13 / 49 / 38**。新增修复仅本地，未推送、触发 Actions 或发布。[修复与验证](history/issues/2026-12-11-issue327-stale-clear.md)。

2026-12-11 #55 规则合并续修：独立复现并修正同正文的目录规则挤掉本地全局规则、重复本地规则未去重两个缺口；3 项失败回归转通过，相关 610 项通过、51 项既有忽略，Clippy 与格式检查通过。原报告 UI 行为仍未复测，保持部分完成；重新逐行盘点为 **100 个唯一 Issue：13 已完成、49 部分完成、38 未完成**，另有 6 项补充。新增修复仅本地，未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue55-local-scope.md)。

2026-12-11 #379 后台通知核查：新增 Shell / 子代理到 Responses 实际 HTTP 的两项回归，覆盖数据库重开、通知缺省工具 ID、历史前缀与重传去重；相关 59 项通过。当前未复现工具关联 ID 丢失，真实 Grok / Cursor 仍待验，保持未完成；主表 **13 / 49 / 38** 不变。未改生产代码、未推送或触发 Actions/发布。[验证记录](history/issues/2026-12-11-issue379-background-responses.md)。

2026-12-11 证据续查：#244 新增四项原生 Task 门控验证通过，确认单独开启协调器工具可能排除 Task；实际投递链路仍待确认，见[通信契约](history/issues/2026-12-11-issue244-send-to-agent.md)。#470 原图确认 HTTP 400 / INVALID_ARGUMENT，#348 原图确认官方 grok-4.6 成功请求的 Fast / 思考强度为空；已补齐症状及仍缺的复现条件，两项保持 D / 未完成，见[附图核查](history/issues/2026-12-11-issue470-348-evidence.md)。主表 **13 / 49 / 38** 不变，未推送、触发 Actions 或发布。

2026-12-11 #244 跨代理通信核查：Cursor 3.34.8 的七项协议描述和九项原生展示隔离验证通过；确认子代理、父代理、主代理和项目会话不能统一映射为 Task 续跑。Agent Host 角色元数据已核对，实际投递/授权处理器尚未定位并验证；不添加空壳工具，保持部分完成及主表 **13 / 49 / 38**。本轮仅探针与证据，未推送、触发 Actions 或发布。[契约与后续边界](history/issues/2026-12-11-issue244-send-to-agent.md)。

2026-12-11 当前盘点（复核基线 `42163226`）：按主表每行状态首字符统计，包含带括号说明的状态，确认 **100 行、100 个唯一 Issue：13 已完成、49 部分完成、38 未完成**；分类小计与优先级小计一致。下方 13/45/42、13/48/39 等为历史快照，不是当前总数。两份状态文档的本地证据链接均存在，本轮未重跑历史测试、未改变任何 Issue 的完成标记。另按完整日志更正近期测试总数：#244 三个套件合计 54 项（37 + 13 + 4），#296 / #464 服务端全目标合计 1089 项（538 单元 + 551 集成），均非本轮新增测试。

- 主表仍有 **87 项未完全完成**；部分完成既包含待实机验收，也包含功能尚未实现，不能统一算成“只差验收”。
- 33 项未完成中，#297、#282、#258、#223 按既有约定暂跳过/后置；#292 为社区讨论；#476、#36 为未完成的功能需求。其余仍须结合各行的环境、原始证据和未复现边界处理，不能当作已确认的代码缺陷。
- A 级待收尾为 #482、#477、#469；另有 A / C 级 #251。后续仍优先子代理、后台任务、交接、上下文与回滚，保留各项真实环境验收要求。
- 补充表另有 6 项：#511、#509、#508、#505、#504 已有交付但仍有验收边界，#503 待补信息，未并入上述 100 项。
- 本轮只读核对 GitHub：跨连接交接 [PR #130](https://github.com/haohaomin/cursor-byok/pull/130) 已合入（`b13b58f0`），最新发布仍为 [v1.2.65](https://github.com/haohaomin/cursor-byok/releases/tag/v1.2.65)，交接修复尚未发布。继续核对 #244 的现代项目编排入口；现有交接回归不代表完整编排已完成。未推送、触发 Actions 或发布。

2026-12-11 #139 Build 续验：已安装 Cursor 3.34.8 的四项原生方法隔离调用通过；新增 Agent/Multitask × 有/无客户端检查点的批准计划恢复回归，重开 SQLite 后保留完整正文、规则、模式与历史前缀。相关 615 项测试通过、51 项既有忽略；真实 Build UI、审批与模型未验收，保持部分完成，主表 13 / 49 / 38 不变。仅本地测试与记录，未推送、触发 Actions 或发布。[核查与边界](history/issues/2026-12-11-issue139-build-check.md)。

2026-12-11 #314 最新构建复测：基线 `af6a3390` 的独立 macOS 应用在空闲托盘退出、早期托盘退出、早期应用菜单 Quit 三项中均以退出码 0 结束；未收完 HTTP 请求时约 10.02 秒退出，日志确认服务端 10 秒超时分支。每次显式传入临时 HOME，并核对进程环境与打开的数据库路径。原 macOS 15.7.3/v0.0.49、真实模型任务及桌面外层 11 秒兜底仍未验收，#314 保持未完成。主表重新逐行统计为 **100 个唯一 Issue：13 已完成、49 部分完成、38 未完成**，另有 6 项补充；未推送、触发 Actions 或发布。[实测与边界](history/issues/2026-12-11-issue314-current-quit.md)。

2026-12-11 #283 接管恢复续修：复现并修正设置重复清理、用户修改被覆盖等四项遗漏，补齐账号原值备份和有条件撤销；25 项定向回归、完整工作区 **1127 通过 / 0 失败 / 51 忽略**，Clippy/all-targets 与格式检查通过。保留正式登录、主动退出及无关设置；Windows 原始故障和真实 Cursor 切回仍未验收，#283 保持部分完成，主表 **13 / 49 / 38** 不变。未推送、触发 Actions 或发布。[实现与边界](history/issues/2026-12-11-issue283-owned-restore.md)。

2026-12-06：跨连接接管时已接受输入丢失、旧请求准备完成后反向取消新连接的两个失败场景已补修；八项新增回归、1089 项本地工作区、Clippy 和格式检查通过。PR #130 已合入 fork main（合并提交 `b13b58f`），PR CI 的 Linux/macOS/Windows/Frontend/Docker 检查通过；同一提交的 push CI 有两个 Windows 插件定义测试因评估超时失败。按低频策略未另触发主线 CI 或发布；2026-12-11 再次通过 GitHub API 核对 PR #130 已合入、最新发布仍为 v1.2.65，交接修复未发布。真实 Cursor UI/外部模型未验收，#244 保持部分完成。[跨连接交接记录](history/issues/2026-12-06-issue244-transport-handoff.md)。

更新：2026-12-11；当前发布版本和资产核验见 [维护状态](maintenance-status.md)，逐项交付与验收边界见 [工作状态](work-status.md)，历史版本见 [发布记录](history/releases.md)。上游元数据以 [2026-10-27 快照](history/issues/2026-10-27.snapshot.json) 为准，当时开放 104 项；保留首次收集的 100 项和后续 6 项，关闭或无法访问不等于本地已解决。

2026-12-10 清单复核：主表 100 项中，`☑` 13 项、`◐` 45 项、`☐` 42 项；后续补充的 #511、#509、#508、#505、#504 已有代码交付但仍保留各自验收边界，#503 仍待补信息。本轮将已有代码/回归/发布证据但缺原环境或原生验收的条目统一归为 `◐`，包括 #86、#88、#174、#199、#290、#294、#300、#310、#324、#339、#341、#370、#371、#429、#467、#469、#119、#134。本轮进程检查确认 Cursor BYOK 正在运行，但只打开本地管理面板且调用计数为 0；没有运行中的 Cursor Agent 会话，因此 #467 原插件场景、#469 的真实审批与 Windows Cursor UI 仍未验收。后续按原作者“合并 #433 问题已解决”的明确确认，将已随 v1.2.65 发布并经本地专项回归验证的 #465 标为本地完成；原 Windows 公司 API/杀毒软件组合未由维护者独立重测。未触发 CI 或发布。

2026-12-11 状态复核：#254 在当前 checkout 的四项 `tab_routing` 专项全部通过，连同已有 SQLite 持久化、16 个 RPC 转发和设置页受控验证，足以标为本地功能已验证；真实 Cursor、HTTPS 与控制面账号仍未验，因此从 `☐` 修正为 `◐`，不标作完全解决。当时主表为 `☑` 13 项、`◐` 46 项、`☐` 41 项。未改生产代码、未触发 CI 或发布。

2026-12-11 #296 前序核查：上游评论包含旧编辑历史压缩丢弃 diff 的具体线索，优先级由 D 改为 B；当前服务端卡片恢复回归通过，原生界面未验，仍保留未完成。主表总数不变，详见 [记录](history/issues/2026-12-11-issue296-edit-history.md)。

2026-12-11 #296 / #464 续修：成功编辑未生成 Review 文件状态的缺口已独立复现并本地修复；省略检查点的恢复、完整快照、文件生命周期和摘要保留回归通过。两项改为 `◐`，#464 优先级由 D 改为 B；主表当前为 `☑` 13 项、`◐` 48 项、`☐` 39 项。原生 UI、回滚及原环境未验收，未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue296-review-file-states.md)。

2026-12-11 #172 续修：独立复现并本地修复“成功编辑已提交、检查点未确认时断线”丢失卡片和完整文件快照的缺口；两种断线窗口、重复恢复及数据库迁移/分支隔离回归通过。原生 UI、供应商异常和显式旧检查点仍待验收，保持 `◐`，总数不变。未推送、触发 Actions 或发布。[修复与边界](history/issues/2026-12-11-issue172-edit-disconnect.md)。

2026-12-11 #283 设置恢复的工作区复核：包含该修复的当前代码工作区测试汇总 **1114 通过、0 失败、51 忽略**，全工作区/all-targets Clippy、格式检查通过；不改变真实 Windows/Cursor 验收边界。

2026-12-11 #283 设置恢复：接管前保存 Cursor `settings.json` 的代理字段与 `http.noProxy`，关闭接管或启动清理陈旧设置时恢复，并保留接管期间对其他设置的修改；2 项设置回归、4 项账号回归、Clippy 和格式检查通过。Windows 原始启动顺序、Cursor 缓存及账号数据库撤销仍待验收，状态由 `☐` 调为 `◐`，未推送、触发 Actions 或发布。[记录](history/issues/2026-12-11-issue283-settings-restore.md)。

2026-12-11 逐行盘点（基线 `1d9423a6`）：脚本核对主表恰有 100 行、100 个唯一 Issue；以下统计仅含原主表 100 项，不把补充的 6 项混入；`☐` 包含待复现、信息不足和用户暂跳过项，不等于 38 个已确认缺陷。#314 仍未证明原报告已修复；#283 新增设置原值恢复，状态改为部分完成。

本轮补齐基线 `1d9423a6` 的完整工作区验证：1112 项通过、0 失败、51 忽略，Clippy/all-targets 和格式检查通过；#477 的 13 项准入专项也通过。#314 撤回后两次“1–2 秒隔离退出”的无充分依据结论，详见该行记录。以上均不改变状态符号，未推送、触发 Actions 或发布。

| 优先级 | 已完成 `☑` | 部分完成 `◐` | 未完成 `☐` |
| --- | ---: | ---: | ---: |
| A | 6 | 3 | 0 |
| A / C | 0 | 1 | 0 |
| B | 3 | 28 | 18 |
| C | 4 | 18 | 2 |
| D | 0 | 7 | 10 |
| 合计 | 13 | 57 | 30 |

2026-12-12 #337 当前 HEAD 复跑：`interrupt` 24 项和 `subagent_reasoning` 2 项共 **26 项通过、0 失败**；近期交接/摘要改动未使队列续跑与子代理 reasoning 参数路径回归。原帖仍无 Cursor 队列发送记录或子代理实际请求参数，不能定位客户端卡住或判断 High/Max 标签差异是否错误，#337 保持未解决。[当前复核](history/issues/2026-10-27-issue337-check.md)。未推送、触发 Actions 或发布。

2026-12-12 #244 交接复核：暂停后在当前 HEAD `cfd303d2` 重跑 `issue172_repro` 12、`user_hook_context` 39、`bidi_startup` 5 项，共 **56 项通过、0 失败**；覆盖跨连接文字/成功工具保留、三连接取消/失败恢复、运行中上下文交接和启动等待。只读复核确认 PR #130 已合入 `b13b58f0`，fork `origin/main` 为 `486a5017` 且包含该合并提交；最新发布仍为 v1.2.65。真实 Cursor UI、完整项目编排等边界不变，见[当前复核](history/issues/2026-12-12-issue244-handoff-recheck.md)。本轮未推送、触发 Actions 或发布。

2026-12-10 #244 协议复核：已安装 Cursor 3.33.38 的 `AgentStoreConflictArgs` 含可选 `include_quota_notices = 3`，本地 proto 已补齐并新增真实 Protobuf 二进制往返回归；该契约修复与 9 项 Hook 上下文、31 项交接/上下文回归及格式检查通过。#244 仍为部分完成：跨代理协调器、实际项目挂载和真实冲突通知仍未完成/验收；本轮未触发 CI、推送或发布。

- **先看进度**：[已做好与未完成工作](work-status.md)。
- **看安装包包含什么**：[维护状态](maintenance-status.md)。
- **看调查依据**：[历史资料](history/README.md)，旧报告中的“当前”仅指其记录日期。
- `☑` 只用于已有验证证据的本地完成项；`◐` 表示部分完成；`☐` 包含尚未复现、已写代码待验收和暂跳过，须结合“本地状态”阅读。
- 优先级 A/B/C/D 分别为优先复测、常规排查、功能需求、信息不足。自动化、真实 Cursor、真实供应商、合入与发布分别记录。

2026-12-05 补充：#155 真实 Cursor UI + 本地脚本 Provider 的短时审批等待/批准/拒绝、输出通知和摘要先结束场景通过；任务在摘要生成期间结束时，客户端暂存通知未自动释放，保持部分完成。[实机报告](history/issues/2026-12-05-issue155-real-approval.md)。此前 v1.2.32 的六项审批协议回归仍是合成证据，见 [PR #293 复核](history/pull-requests/2026-12-01-pr293-shell-approval.md)。

## 当前待办

2026-12-05：运行中普通消息和 InjectContextAction 的完整上下文、原子交付及 Run 结束/替换已补修，包含迟到注入拒绝、重放确认和替代 Run 交付；19 项新增回归、本地 1081 项工作区与最终跨平台 CI/Docker 通过。PR #128 已合入并随 v1.2.65 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor UI、外部模型及跨传输交接仍待验，#244 保持部分完成。[报告与证据](history/issues/2026-12-05-issue244-live-context.md)。

2026-12-05：会话 Hook 和手动摘要新上下文遗漏已修复；八项新增回归、1062 项本地工作区、最终跨平台 CI 和 Docker 检查通过，PR #127 已合入并随 v1.2.64 发布，20 项资产、7 份签名和三个更新清单已核验。真实 Cursor + 本地脚本 Provider 的会话/读取/编辑/失败 Hook 对照通过；手动摘要续修仅自动化验收。运行中完整上下文注入已在后续 PR #128 补修交付；客户端省略 Hook 的快照语义及跨传输边界继续保留。[记录](history/issues/2026-12-05-issue244-session-hooks.md)。

2026-12-04：核对 #244 时另复现整份 Write 漏传原生已读版本保护标志，已补修并通过五项专项、十二项原生隔离文件实验及 1002 项工作区回归、Clippy；最终分支/PR/主线 CI 全部通过，PR #121 已合入，v1.2.58 已发布且四平台及全部资产/签名/清单核验通过，12-05 真实 Cursor + 脚本 Provider 的正常写入、冲突拒绝、重读恢复三项通过；真实模型和共享存储仍待验。此项不代表完整项目编排完成。[实现](history/issues/2026-12-04-issue244-unread-write.md) · [实机验收](history/issues/2026-12-05-issue244-real-write-guard.md)。

| 项目 | 已完成 | 剩余 |
| --- | --- | --- |
| [本 fork #54](https://github.com/haohaomin/cursor-byok/issues/54) 二进制 BidiAppend 被拒绝 | 经 PR #59 合入，原 PR #55 已标记合并、Issue 已关闭；560 项回归及跨平台 CI 通过 | v1.2.8 已发布核验，真实 Cursor 复测待完成；见 [验证记录](history/pull-requests/2026-11-26-pr55-binary-append.md) |
| #373 / 上游 PR #378 压缩恢复与预算 | PR #71/#72/#73 分别修复检查点发布、跨 Run 用量和输出预算，随 v1.2.18/v1.2.20/v1.2.21 发布核验；2026-12-02 当前主线 49 项专项通过，代码采用范围已收尾 | 真实 Cursor/供应商未验收；不重复合入旧补丁，不恢复有损摘录兜底；[当前对照](history/pull-requests/2026-12-02-pr378-current-audit.md) |
| [本 fork PR #56](https://github.com/haohaomin/cursor-byok/pull/56) 自动压缩超时 | 经 PR #60 合入并随 v1.2.9 发布；629 项工作区测试、跨平台 CI 和发布资产核验通过 | 真实慢供应商/Cursor 长会话待验收；[记录](history/pull-requests/2026-11-27-pr56-compaction-timeout.md) |
| [本 fork PR #61](https://github.com/haohaomin/cursor-byok/pull/61) 摘要输出截断 | 经 PR #62 合入 main，原 #61 已合并；635 项回归、最终跨平台 CI 与演示 UI 通过 | v1.2.10 已发布核验；真实 Cursor/原网关未验收；[记录](history/pull-requests/2026-11-27-pr61-compaction-output-cap.md) |
| Cursor HTTP 大请求上限 | 经 PR #63 合入并随 v1.2.11 发布；压缩前后各限 64 MiB，保留无正文探针和流式传输；645 项回归、跨平台 CI 与发布核验通过 | 真实 Cursor 超限 UI 待验收；[记录](history/issues/2026-11-27-cursor-request-body-limit.md) |
| #469 远程 Semble | 主机采集/分页等已随 v1.1.0 发布；本地审批候选回归通过 | 审批修复已通过 PR #13 合入并随 v1.2.1 发布；真实批准/拒绝及 Windows Cursor UI 待验收 |
| #445 / #481 OAuth | 实现与 API 2 已随 v1.1.0 发布，有隔离测试 | 真实账号验收 |
| #155 后台任务 | 普通短任务/去重及真实 UI 审批等已有验收；已到达服务端的摘要期间通知漏续答已本地补修，见[记录](history/issues/2026-12-12-issue155-summary-followup.md) | Cursor 客户端摘要期间暂存通知未自动发出仍未解决；真实供应商/官方转入等另验，不测 20 分钟 |
| #505 多 reasoning signature | 修复经 PR #12 合入并随 v1.2.1 发布；checkpoint、模型流和 provider 回归通过 | 真实 Cursor/原网关待验收；合成回归没有覆盖原作者网关，见 [修复记录](history/issues/2026-11-06-issue505-fix.md) |

## 2026-10-27 新增问题

| Issue | 优先级 | 当前结论 | 下一步 |
| --- | --- | --- | --- |
| [#511](https://github.com/leookun/cursor-byok/issues/511) 本地SQLite(~/.cursor-byok-v3/cursor-byok.db)占用过大空间 | B | 清理后不缩文件已复现并修复；原库增长来源待取证 | 两种清理的物理空间回收及并发恢复已在临时库验证，见[修复与边界](history/issues/2026-10-27-issue511-storage-fix.md)。原截图主库 19.09 GB，内容构成未知；未清理正式库；修复已随 v1.1.0 发布。 |
| [#509](https://github.com/leookun/cursor-byok/issues/509) [bug]工具 cursor-app-control-move_agent_to_cloned_root 的 JSON Schema 被序列化为1.0 | A | 源码已修复，v1.1.0 已发布/原环境待验 | 现 main 已合入 #420 完整整数约束修复；v1.1.0 已包含，见 PR 合并记录。 |
| [#508](https://github.com/leookun/cursor-byok/issues/508) [Bug] 系统代理切换后所有出站请求瞬间失败（HTTP client 缓存了过期的系统代理配置） | A | 源码修复，v1.1.0 已发布/系统 UI 待验 | 旧路由已复现；三种客户端检测代理变化并重建，隔离 HTTP 路由通过。[修复及边界](history/issues/2026-10-27-issue508-fix.md)。新增[管理接口两种协议六次测试](history/pull-requests/2026-12-15-pr360-474-510.md)通过。 |
| [#505](https://github.com/leookun/cursor-byok/issues/505) Agent 一轮里有多段 reasoning signature 时失败：Cursor assistant has multiple reasoning signatures | A | 本地缺口已修复；PR #12 合入、CI 通过并随 v1.2.1 发布 | checkpoint、模型流和 provider 回归通过；原作者网关样本、真实 Cursor 与供应商环境未验收，见[修复记录](history/issues/2026-11-06-issue505-fix.md)。 |
| [#504](https://github.com/leookun/cursor-byok/issues/504) earlier user messages resent as part of new turn; agent repeats completed steps. | A | 重复交付中断工具已独立复现并修复，含[压缩前的追问重传](history/issues/2026-12-17-issue504-receipts.md)。原报告整体待取证 | 同一 ID 重传在排队前去重，新 ID 的重复文字仍执行；历史恢复和 Write 对照通过，见[修复及边界](history/issues/2026-10-27-issue504-input-redelivery-fix.md)。不等同于原作者的重复执行、参数遗漏和错误记忆都已解决；已随 v1.1.0 发布。 [附带新上下文恢复](history/issues/2026-12-16-issue172-resume-context.md)后重传不重派工具。[已启动分支丢失回执](history/issues/2026-12-16-issue244-fork-disconnect.md)及[异常重启](history/issues/2026-12-16-issue244-fork-restart.md)时避免重复创建。[手动停止后旧检查点重派排队编辑](history/issues/2026-12-15-issue172-stop.md)已独立复现并修正。本轮另修复断线重传旧批次时重复执行已提交工具，尚未发布。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 另见[缺参与失败响应](history/issues/2026-12-16-issue504-write.md)的独立修复。 |
| [#503](https://github.com/leookun/cursor-byok/issues/503) 这个是不是需要代理 | D | 已补充本地接入和出站代理说明 | [README 常见问题](../README.md#常见问题)已说明何时需要额外代理。若存在连接故障，仍需失败阶段和目标服务。 |


## 完整清单

以下保留首次采集的 100 项调查记录。GitHub 状态以页首 2026-10-27 快照为准；本地修复状态与上游关闭状态分别维护。表中测试数量、版本和“当前代码”均对应所链接记录的验证日期，不代表今天重跑验收。

### 模型协议与供应商（16 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ◐ | [#482](https://github.com/leookun/cursor-byok/issues/482) cursor调用lm studio openai 本地模型出错 | A | MCP schema 缺口已修复、合入 main 并随 v1.0.10 发布；原工具索引错误仍未在 LM Studio 实机复现 | 2026-12-10 核对上游仍 OPEN、无评论；本机无 LM Studio/lms，1234 端口无服务，无法做真实 Responses 验收。原 `tools.18` 的具体工具仍未知；见 [修复记录](history/issues/2026-10-03-issue482-fix.md) 与 [本轮复核](history/issues/2026-12-10-issue482-recheck.md)。 |
| ☑ | [#318](https://github.com/leookun/cursor-byok/issues/318) bug: input_image 缺少必填的 detail 字段，严格校验后端（vLLM）返回 400，且会导致整个会话永久报废 | A | 本地缺口已修复、合入并随 v1.0.10 发布；原 vLLM 环境未复测 | `input_image` 和历史重放均保留 `detail:auto`；两项定向序列化回归及当时 309 项服务端测试通过。没有原 vLLM 图片请求的现场验收，见 [复核记录](history/issues/2026-10-03-issue318-fix.md)。 |
| ◐ | [#441](https://github.com/leookun/cursor-byok/issues/441) 新版本cursor无法使用kimi k3 | B | Kimi Code 与 Moonshot 公共 API 预设已分离，修复随 v1.0.10 发布；真实 API 待验 | Kimi Code 使用 `api.kimi.com/coding + k3`；Moonshot 公共 API 使用 `api.moonshot.cn/v1 + kimi-k3`。未使用真实 Moonshot API Key，未验证原作者环境；需用真实 Key 确认请求和响应，见 [修复记录](history/issues/2026-10-03-issue441-fix.md)。 |
| ◐ | [#429](https://github.com/leookun/cursor-byok/issues/429) 插件配置里面的谷歌模型没有最新的gemini 3.8 flash模型，只有3.7flash | B | 已改为账号实际目录，真实 Gemini 3.8 可用性待复测 | PR #83 已合入并随 v1.2.29 发布，删除静态模型补录；是否显示 Gemini 3.8 取决于当前账号接口返回，不能由静态声明推断可用。同步失败/空目录保留旧目录，真实账号仍待验，见 [目录修复](history/pull-requests/2026-11-30-pr437-account-regressions.md)；[早期记录](history/issues/2026-10-04-issue429-check.md)保留原日期证据。 |
| ◐ | [#310](https://github.com/leookun/cursor-byok/issues/310) deepseek-r1 模型中，会出现 openai adapter status=400 body={"error":{"message":"think value \"medium\" is not supported for this model","type":"api_error","param":null,"code":null}}， think这个字段不兼容，可以提供一个设置不传入的配置吗 | B | 已新增显式“不传入”设置，真实 DeepSeek API 待复测 | 开发版[模型目录](history/issues/2026-12-14-issue346-subagent-parameters.md)同步隐藏无效的档位。保存 `reasoning_effort=none` 后清除 Cursor 请求的 effort，OpenAI Chat 请求不再写入 `reasoning_effort`；当前 HEAD 配置清除与请求字段两条专项复跑通过，详见[当前复核](history/issues/2026-12-12-issue310-rerun.md)；原修复见 [记录](history/issues/2026-10-04-issue310-fix.md)。 |
| ◐ | [#294](https://github.com/leookun/cursor-byok/issues/294) 粘贴图片后，历史回放每轮重发 image 块，deepseek-v4-flash 文本模型，anthropic协议，每轮回复都提"图片依旧无法读取（Unsupported Image）" | B | 已新增模型级“移除图片输入”配置；当前 HEAD 确认历史图片在 Anthropic HTTP 边界被过滤；真实 Cursor + 供应商待复测 | 开启后过滤用户图片和 [Read 的图片引用](history/issues/2026-12-14-issue172-tool-cards.md)，原始会话保留。当前隔离 HTTP/SSE 回归验证旧回合与当前回合文本保留、旧图片不出站；见[当前线缆复核](history/issues/2026-12-12-issue294-wire-rerun.md)与[修复记录](history/issues/2026-10-04-issue294-fix.md)。 |
| ◐ | [#290](https://github.com/leookun/cursor-byok/issues/290) claude报错signature | B | 本地签名回放链路已验证；原 Bedrock 兼容网关待复测 | 签名 SSE → checkpoint → 下一次 Anthropic HTTP 请求专项 6 项、checkpoint 4 项、prefix 13 项通过；Clippy/格式检查通过。没有原始网关请求/响应，不能确认原报错根因已解决，见 [复核记录](history/issues/2026-10-04-issue290-check.md)。 |
| ◐ | [#199](https://github.com/leookun/cursor-byok/issues/199) 部分公益站grok4.5访问报错 | B | 本地 MCP schema 缺口已修复；原公益站待实测 | 顶层及[嵌套声明](history/issues/2026-12-14-issue172-tool-cards.md)的 `required:null` 规范化为空数组，Chat/Responses HTTP 回归通过；未确认原 Grok 网关根因，见 [修复记录](history/issues/2026-10-04-issue199-fix.md)。 |
| ☑（PR #36 已合入 main） | [#184](https://github.com/leookun/cursor-byok/issues/184) gemini模型不支持吗？ | B | 已增加 Google Gemini OpenAI 兼容预设，见 [PR #36](https://github.com/haohaomin/cursor-byok/pull/36) 和 [验证记录](history/issues/2026-11-13-issue463-gemini-openai-compat.md)；405 的原生协议路径仍不支持 | 使用 `generativelanguage.googleapis.com/v1beta/openai/chat/completions`；真实 Gemini Key 和原作者环境待验收。 |
| ◐ | [#88](https://github.com/leookun/cursor-byok/issues/88) 配置的OpenAi模型出现Instructions are required | B | 本地连通性测试缺口已修复；原中转站待实测 | 测试请求补充非空系统指令，严格/宽松 Responses HTTP 回归通过；见 [修复记录](history/issues/2026-10-05-issue88-fix.md)。 |
| ◐ | [#86](https://github.com/leookun/cursor-byok/issues/86) 响应出现&lt;think&gt;标签时出现异常中断 | B | 当前 OpenAI Chat 正文标签路径已验证；原官方 DeepSeek API 待实测 | 2026-12-10 当前代码 7 项 HTTP/SSE 回归、Clippy 与格式检查通过，覆盖标签分片、单引号、明确结束和异常断流；未复现原作者完整官方 API 环境，见 [复核记录](history/issues/2026-10-05-issue86-check.md)。 |
| ☑（PR #36 已合入 main） | [#463](https://github.com/leookun/cursor-byok/issues/463) Gemini Provider Support | C | 已增加 Gemini OpenAI 兼容预设，见 [PR #36](https://github.com/haohaomin/cursor-byok/pull/36) 和 [验证记录](history/issues/2026-11-13-issue463-gemini-openai-compat.md)；原生 `generateContent` 协议仍未实现 | 使用 `generativelanguage.googleapis.com/v1beta/openai/chat/completions` 和 Bearer API Key；真实 Gemini Key 待验收。 |
| ☐ | [#470](https://github.com/leookun/cursor-byok/issues/470) 谷歌模型的gemini 3.1pro模型也不能用 | D | 开发版已修复 Google 插件改写模型 ID 等问题，原 HTTP 400 待复现 | [原图](history/issues/2026-12-11-issue470-348-evidence.md)未显示协议和请求体。已通过[模拟 Gemini 测试](history/issues/2026-12-14-issue470-google-models.md)，仍需原插件版本、账号目录和脱敏错误。 |
| ☐ | [#440](https://github.com/leookun/cursor-byok/issues/440) 谷歌里面的claude模型用不了 | D | 目录已独立实现，开发版已修正输出上限等问题 | [模拟 Claude 测试](history/issues/2026-12-14-issue470-google-models.md)通过。原作者具体模型、账号权限及响应仍缺失。[相关 PR 核查](history/pull-requests/2026-11-30-pr437-account-regressions.md)。 |
| ☐ | [#379](https://github.com/leookun/cursor-byok/issues/379) Grok Responses API 的后台工具任务完成回调时，BYOK 代理组装回包缺少必填的 `tool_call_id` 字段，xAI 服务端直接参数校验失败 | D | 后台回调缺 ID 未复现，已独立修复 Chat 工具结束判断和[分帧截断](history/issues/2026-12-15-issue379-tool-identity.md) | [Responses 分帧错配](history/issues/2026-12-16-issue379-item-id.md)已独立修复。[参数结束后误执行](history/issues/2026-12-17-issue379-arguments.md)已独立补修。Shell、子代理在重开数据库及通知重传后仍保留工具配对。Chat 校验 tool_call_id，Responses 校验 call_id。[Chat 工具调用验证](history/issues/2026-12-14-issue379-chat.md)覆盖结束判断及跨协议并行分组，内置 Grok 插件现 31 项通过。仍缺原失败请求。[后台通知核查](history/issues/2026-12-11-issue379-background-responses.md)。 |
| ☐ | [#110](https://github.com/leookun/cursor-byok/issues/110) minixmax3 适配问题 | D | 已确认原图出现工具标记和任务内容，原始响应流待核对 | [Anthropic 首帧及异常输入](history/issues/2026-12-17-issue126-anthropic.md)已补修。[三种协议六组回放](history/issues/2026-12-15-issue110-tool-text.md)已区分普通文本与结构化调用。待核对模型、渠道、分帧和结束原因。 |

### 子代理与模型继承（9 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ◐ | [#477](https://github.com/leookun/cursor-byok/issues/477) 子代理执行的时候卡住，一直卡在Planning next moves 子代理改成官方原版 模型 就可以正常执行子代理 | A | 单头准入已随 v1.0.8 发布，开发版补修拒绝后的路由残留及[重启后误退回第一轮之前](history/issues/2026-12-17-issue477-identity.md)。Windows 与原作者环境待验 | [子任务完成与父对话停止同批](history/issues/2026-12-15-issue172-stop.md)时 4 组重启均未重派。[旧版协议修复](history/issues/2026-10-02-issue477-fix.md)已通过 Mac 单子代理 UI 主流程。上游 #477 和 PR #484 仍开放，独立评论者称 macOS 可用，原作者未确认恢复。[任务状态回放](history/issues/2026-12-15-issue244-attention.md)已验证加载和结束状态。另补修[重开时 Task 占位卡片索引](history/issues/2026-12-14-issue244-task-dispatch.md)和[无效上传占用连接](history/issues/2026-12-14-issue477-admission.md)。模拟父子任务四组各三轮均完成，不能据此确认原帖根因。另见[此前复核](history/issues/2026-12-11-issue477-recheck.md)。 |
| ☑ | [#449](https://github.com/leookun/cursor-byok/issues/449) [bug] Cursor tools 中的 subagent 模型列表写死而不是从用户的 Client Message 中读取 | A | 已解决；用户确认，已合入并触发 v1.0.12 发布 | 本次显式模型 → Cursor 默认 → 父模型，保留禁用限制。344 项测试通过；用户本轮确认“这个解决了”，未另行采集新优先级的真实调用证据；见 [修复记录](history/issues/2026-10-08-issue449-fix.md)。 |
| ☑ | [#340](https://github.com/leookun/cursor-byok/issues/340) (V0.1.1)Cursor Multitask模式下，子任务完成直接Stopped中断停止了，父任务也没有继续 | A | 本地后台完成通知缺省工具 ID 缺口已修复、v1.0.9 已发布 | 普通/Fast 两轮真实 Cursor 自动唤醒父代理；6 个 Run、10 次模型请求成功。缺省工具 ID 分支由协议回归验证，未证明原报告唯一根因；见 [修复记录](history/issues/2026-10-03-issue340-fix.md)。 |
| ☐ | [#337](https://github.com/leookun/cursor-byok/issues/337) beta10还存在的一些问题 bug | B | 服务端排队交接和目录默认值已修正，原生队列和卡片待验 | [摘要期间追问和停止](history/issues/2026-12-17-issue337-summary.md)24 组通过。[转后台后追问](history/issues/2026-12-16-issue172-background.md)保留已经确认的结果。[停止后同批到达](history/issues/2026-12-16-issue337-late.md)及[停止时排队的追问](history/issues/2026-12-15-issue337-stop.md)按 ID 拒绝一次，重发可正常接收。[双向 Run 与分离连接交替重启](history/issues/2026-12-15-issue337-transports.md)的 16 组追问重传通过。[乱序追问](history/issues/2026-12-14-issue337-gap.md)不再被两秒空闲关闭丢弃，转为下一轮首条输入时也有确认。[恢复请求与追问同批到达](history/issues/2026-12-14-issue337-resume.md)时保留恢复上下文，普通确认清除未处理消息。[跨连接重传](history/issues/2026-12-14-issue337-replay.md)在测试服务重启后只确认一次，TurnEnded 后不会重开已交付的追问。[同一连接跨入口重传](history/issues/2026-12-14-issue172-steering-results.md)已验证合并普通消息和显式注入。[子任务缺参且无偏好](history/issues/2026-12-14-issue346-subagent-parameters.md)时按模型配置选择，未配置的 OpenAI 默认 High，显式 Max 保留。已补修父任务派发丢参，原帖没有同次请求和队列发送记录。[复查记录](history/issues/2026-10-27-issue337-check.md)。已隔离复现[客户端气泡交接失败和服务端队列丢消息](history/issues/2026-12-14-issue155-337-turn-end.md)。已到达服务端的消息通过本地回归，原现场未确认。 |
| ◐ | [#311](https://github.com/leookun/cursor-byok/issues/311) 不会自动切换 便宜的模型来搜索文件吗 | C | 已按类型应用设置，新增 Explore 自动比价开关 | 默认关闭。开启后仅对新建 Explore 比较同渠道候选的模型级单价，明确指定优先，普通文件搜索不变。[两种协议的父子请求](history/issues/2026-12-15-issue346-handoff.md)已验证，原生调度和账单待验。[规则和验证](history/issues/2026-12-14-issue311-explore.md)。 |
| ◐ | [#251](https://github.com/leookun/cursor-byok/issues/251) 支持在 Cursor-byok 中配置自定义系统提示词面板（prompt override）以及自定义subagent无法使用 | A / C | 角色漏传修复已由 PR #64 合入并随 v1.2.12 发布；逐模型附加提示词面板已由 PR #110 合入并随 v1.2.48 发布，模式提示词编辑与完整覆盖已由 PR #113 合入并随 v1.2.50 发布核验 | [重启与重传的只读权限](history/issues/2026-12-17-issue251-restart.md)已在开发版补修。角色投影、明确停用及前缀/恢复/压缩的五项定向测试、650 项工作区回归和跨平台 CI 通过；真实 Cursor/模型未验收。逐模型面板只提供附加指令；本轮新增公共前缀与七模式完整覆盖，936 项工作区、67 项定向及 11 组浏览器流程、Clippy、前端和桌面构建通过，最终 CI、发布资产/签名/更新清单已核验；真实 Cursor 仍待验收，见[模板编辑记录](history/issues/2026-12-04-issue251-prompt-editor.md)；[PR #208 实现](history/pull-requests/2026-12-04-pr208-model-system-prompts.md)。[角色记录](history/issues/2026-11-27-issue251-custom-subagent-role.md)。开发版另修[只读角色派发](history/issues/2026-12-16-issue251-readonly.md)。 |
| ◐（通知、状态、Await、根消息已发布） | [#244](https://github.com/leookun/cursor-byok/issues/244) [Feature] Orchestration 工具（create-agent/AWAIT）、Projects 模式、按 Cursor 3.14.7 重同步 prompt/proto | C | Task 覆盖新建、恢复和后台参数，开发版已修正[追问角色与提醒](history/issues/2026-12-17-issue244-live-role.md)，已补齐[从当前对话创建分支](history/issues/2026-12-15-issue244-fork.md)和[分支断线恢复](history/issues/2026-12-16-issue244-fork-disconnect.md)、[未结算即重启](history/issues/2026-12-16-issue244-fork-restart.md)、[接管后再次中断](history/issues/2026-12-16-issue244-takeover.md)、[子任务迟到](history/issues/2026-12-16-issue244-late-child.md)；现已修复新类型通知拒绝和误唤醒，完整项目编排待实现 | [前台转后台](history/issues/2026-12-16-issue172-background.md)支持无子代理 ID 的回执。[后台 Shell 退出码未知](history/issues/2026-12-15-issue300-unknown.md)时纠正任务结果。[关联 ID 处理](history/issues/2026-12-16-issue244-identity.md)及[过期问题过滤](history/issues/2026-12-15-issue244-visible.md)避免重启或合批时重复追问。[乱序提醒](history/issues/2026-12-15-issue244-attention.md)不再覆盖完成结果或新问题。[后台恢复](history/issues/2026-12-15-issue327-checkpoint.md)补齐压缩后的历史内容。[同一完成时间的更正](history/issues/2026-12-15-issue244-corrections.md)在父对话结束、取消或服务重启时保留。[实时追问](history/issues/2026-12-14-issue172-steering-results.md)可打断补读，保留已收到的状态和路径。[Await 修复](history/issues/2026-12-14-issue244-await-delivery.md)保留已知状态并忽略过期回复。[批次通知修复](history/issues/2026-12-14-issue244-notification-threads.md)保留每条消息的线程、工具和回复归属，补齐批次提醒与上下文。开发版已补修 [Await Shell 终态](history/issues/2026-12-14-issue300-await.md)。[开发版重开测试](history/issues/2026-12-14-issue172-tool-cards.md)覆盖省略检查点后的后台状态和迟到通知。未知运行时 ConversationAction 现显式返回 invalid_argument；不采用旧 #245 补丁；通知修复经 PR #66 合入并随 v1.2.14 发布。状态保存与旧检查点覆盖修复经 PR #67 合入并随 v1.2.15 发布；688 项回归、跨平台 CI 及资产核验通过，真实 Cursor 未验收。[状态修复](history/issues/2026-11-27-issue244-subagent-state-fix.md)。现代 Await 三个分支经 707 项回归、Clippy 和跨平台 CI 验证，PR #68 已合入，v1.2.16 已发布并完成资产核验，真实 Cursor 未验收；[修复记录](history/issues/2026-11-28-issue244-await-fix.md)。根项目 SendMessage 经 PR #69 合入并随 v1.2.17 发布核验；718 项回归、Clippy 与跨平台 CI 通过，真实项目 UI/路由待验收；[修复记录](history/issues/2026-11-28-issue244-project-messages-check.md)。挂载上下文已由 PR #87 合入并随 v1.2.33 发布，通过七项专项、跨平台 CI 与主线 CI；[本轮记录](history/issues/2026-12-01-issue244-agent-stores.md)。Hook 附加上下文及 Shell 尾部交付已由 PR #88 合入，并随 v1.2.34 发布、完成资产核验；[续修记录](history/issues/2026-12-01-issue244-hook-context.md)。原生已读版本写入保护由 PR #121 合入并随 v1.2.58 发布核验，避免整份 Write 覆盖模型尚未读到的外部修改；12-05 三项真实 Cursor/文件验收通过（脚本 Provider）；[写入保护记录](history/issues/2026-12-04-issue244-unread-write.md) · [实机验收](history/issues/2026-12-05-issue244-real-write-guard.md)。用户消息携带的 Hook 丢失及手动摘要入口已补修，最终 1054 项本地回归、Clippy、分支/PR/主线 CI 和 Docker 检查通过；PR #126 已合入，v1.2.63 已发布并完成四平台及全部资产、签名、更新清单核验；[用户 Hook 记录](history/issues/2026-12-05-issue244-user-hooks.md)。会话 Hook 与手动摘要上下文保留由 PR #127 合入并随 v1.2.64 发布核验；真实客户端 Hook 交付通过，运行中完整上下文注入由 PR #128 合入并随 v1.2.65 发布核验，见[实时上下文记录](history/issues/2026-12-05-issue244-live-context.md)；跨连接交接补修由 PR #130 合入，尚未发布，后续三连接取消/失败恢复回归通过；2026-12-11 另复现并本地修复 Run 认领/首次提交失败后继承输入丢失，见[启动失败恢复](history/issues/2026-12-11-issue244-startup-failure.md)。见[交接修复](history/issues/2026-12-06-issue244-transport-handoff.md)、[连续接管验证](history/issues/2026-12-11-issue244-interrupted-handoff.md)及[当前 HEAD 全量复核](history/issues/2026-12-12-issue244-current-handoff.md)；[会话 Hook 记录](history/issues/2026-12-05-issue244-session-hooks.md)。2026-12-11 已复现并本地补齐挂载字段 5 的父代理存储继承路径；未推送/发布，[继承信息修复](history/issues/2026-12-11-issue244-inherited-store.md)。动态挂载能力标记丢失也已本地补齐，见[按需访问提示修复](history/issues/2026-12-11-issue244-dynamic-store.md)。2026-12-11 客户端冲突通知包装层 7 项隔离验证及 75 项服务端回归通过，未发现新增轮询缺口，见[冲突通知边界](history/issues/2026-12-11-issue244-conflict-wrapper.md)。跨代理协调器、实际挂载与真实冲突通知验收仍未完成。当前 SendToAgent 的角色与展示分支已核对，实际投递链路仍待定位和验收，见[通信契约核查](history/issues/2026-12-11-issue244-send-to-agent.md)。12-12 复核当前 3.34.8 安装包哈希未变；REA 对 Workbench 以 1/2 GiB 堆分析均不完整，不能作为处理器不存在的证据；本地源码仍无 SendToAgent 分发实现。[通知修复](history/issues/2026-11-27-issue244-notifications-fix.md)；[旧补丁审查](history/issues/2026-11-27-issue244-orchestration-check.md)。；[交接输出续验](history/issues/2026-12-11-issue172-handoff-output.md)确认无旧连接确认时保留文字与成功工具结果，未改生产代码。 另验证摘要交接时子代理通知只触发一次普通续答。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 开发版已补齐 [Task 占位卡片索引和选中子代理名称](history/issues/2026-12-14-issue244-task-dispatch.md)。 |
| ◐ | [#346](https://github.com/leookun/cursor-byok/issues/346) The thinking Effort of the child proxy should comply with the configuration. | D | 已修复派发丢参及目录默认强度错误 | 缺参时模型目录现在使用 BYOK 配置的档位。Cursor 3.34.8 Glass [父子请求联合验证](history/issues/2026-12-15-issue346-handoff.md)通过。原帖缺真实请求和配置，实机待验。[参数派发](history/issues/2026-12-14-issue346-subagent-parameters.md) · [按类型选择](history/issues/2026-12-14-issue311-explore.md)。 |
| ◐ | [#118](https://github.com/leookun/cursor-byok/issues/118) 子代理的模型未遵守用户配置，经常选的是fast | D | 已复现并修复派发时丢失 fast=false 及 Explore 配置影响其他类型 | Cursor 3.34.8 Glass [父子请求联合验证](history/issues/2026-12-15-issue346-handoff.md)通过。原帖缺真实请求和配置，实机待验。[参数派发](history/issues/2026-12-14-issue346-subagent-parameters.md) · [按类型选择](history/issues/2026-12-14-issue311-explore.md)。 |

### 对话、工具与上下文（28 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ☑ | [#410](https://github.com/leookun/cursor-byok/issues/410) 让agent对一个文件进行review，过程看起来貌似正常，但是cursor里没有最终的文字输出 | A | 本地缺口已解决、合入并发布 v1.0.7 | 7037431 已合入 main；294 项测试及四项真实 UI 通过。上游原场景根因仍未确认。见 [修复记录](history/issues/2026-10-02-issue410-fix.md)。开发版另修复[同一消息的多段文字补全](history/pull-requests/2026-12-15-pr421-content-parts.md)，4 组重启续答通过，尚未发布。 |
| ◐（原作者称升级 Cursor 后恢复） | [#472](https://github.com/leookun/cursor-byok/issues/472) 中断运行 | B | 原作者报告升级 Cursor 后恢复；具体版本和故障归因未知 | 该评论来自 Issue 原作者 `nhuhuakim3-bit`，称升级 Cursor 后现可调用 Codex 并调整思考等级；未提供升级前后版本、对应长任务复测或请求日志。仅能确认其环境自述恢复，不能归因 BYOK 已修复，见[复核记录](history/issues/2026-12-10-issue472-check.md)。 |
| ◐ | [#444](https://github.com/leookun/cursor-byok/issues/444) 使用grok free api接入，压缩后 基本完全忘记之前的事了 | B | 自动压缩丢弃早期轮次、失败兜底覆盖原历史及实时上下文复活均已独立修复；分批摘要与失败保留已随 PR #51 合入并发布 | 开发版补修[待办快照](history/issues/2026-12-17-issue444-checklist.md)，已限制[跨批重试](history/issues/2026-12-16-issue444-retry-budget.md)，仅保留压缩开始前最新 `request-context`，另修复[摘要过长时已接收追问未保存](history/pull-requests/2026-12-15-pr378-compaction.md)。两种协议均验证重启保留追问和分批传递完整 Read 内容。真实 Grok/Cursor 摘要质量和原作者环境仍未验收。见 [初始记录](history/issues/2026-11-24-issue444-compaction-retention.md) · [实时上下文修复](history/issues/2026-12-11-issue444-live-context.md) · [摘要期间输入验收](history/issues/2026-12-11-issue444-summary-input.md)。 |
| ◐ | [#341](https://github.com/leookun/cursor-byok/issues/341) 回滚失效 | B | Cursor 3.24.12 隔离场景下 Undo 与 Restore Checkpoint 均通过；原失败触发条件未复现 | [输入重传的分支选择](history/issues/2026-12-16-issue296-anchor.md)已修复。[3.34.8 隔离回滚](history/issues/2026-12-15-issue341-checkout.md)验证缺少登记或目标检查点时没有保存文件。用户确认两个入口均恢复成功，首次只读磁盘核对两个测试文件均为 value=1。客户端隔离探针另复现过回调超时/工具 ID 关联导致登记丢失的条件，但未证明是原报告根因；当前 Cursor 版本的回滚 UI 也未重跑。Review 文件状态另有[本地补修](history/issues/2026-12-11-issue296-review-file-states.md)，不代表回滚动作已验收。见 [当前文件状态复核](history/issues/2026-12-11-issue341-recheck.md)、[新版补充验证](history/issues/2026-10-11-issue341-check.md)及[实机证据](history/issues/2026-10-11-issue341-live-evidence.json)。 已验证模拟回退后重启保留所选版本，见[重连验证](history/issues/2026-12-15-issue296-recovery.md)。 |
| ◐ | [#302](https://github.com/leookun/cursor-byok/issues/302) 模型读 terminal 输出漏 .txt 后缀：Read 找不到文件 / Model drops .txt suffix when reading shell terminal files | B | 修复已通过 [PR #49](https://github.com/haohaomin/cursor-byok/pull/49)，合入 main；提示资产、嵌入回归和远程 Linux 验证通过，已随 v1.2.1 发布 | [开发版运行时](history/issues/2026-12-15-issue301-shell.md)提供完整输出路径，Read 与 Await 同一路径，8 组回放通过。六个内置模式现在明确说明 Shell ID 是数字文件名主体，终端路径始终以 `.txt` 结尾；2026-11-19 已用本机 SQLx 构建参数完成 macOS 服务端单测（301 通过、14 忽略）；真实 Cursor UI 尚未验收。详见 [候选记录](history/issues/2026-11-13-issue302-terminal-file-suffix.md)。 |
| ◐（服务端输入修复，实机待验） | [#301](https://github.com/leookun/cursor-byok/issues/301) Shell 命令输出被吞 — 客户端显示空白气泡 / Shell output swallowed in local mode | B | 已修正损坏字节导致消息被拒及输出顺序错误，原空白气泡待验 | [一次性回执](history/issues/2026-12-16-issue301-direct.md)保留限额内的命令原文。[转后台回执](history/issues/2026-12-16-issue172-background.md)保留已有输出和终端路径。[终态和存取回放](history/issues/2026-12-15-issue301-shell.md)补齐异常关流的已有文字、退出原因和输出文件位置。HTTP、实时增量、最终卡片、回放与模型输入已核对。Cursor 3.34.8 隔离验证 16 组 UTF-8 分块和 6 组卡片转换。原查询及中文对照共 4 组回放未复现空白，实际渲染待验。[复核记录](history/issues/2026-10-09-issue301-check.md)。 |
| ◐ | [#300](https://github.com/leookun/cursor-byok/issues/300) AwaitShell 后台 Shell 完成后未立即返回 / AwaitShell waits after background shell completes | B | [终端回执缺行](history/issues/2026-12-17-issue473-window.md)与[普通输出误报退出](history/issues/2026-12-17-issue300-stdout.md)已补修。旧 AwaitShell 已退役。开发版修复 Await 误报运行中和提前完成，真实界面延迟待验 | [退出码未知](history/issues/2026-12-15-issue300-unknown.md)时保留失败或中止状态，16 组回放通过。[等待客户端读取超时](history/issues/2026-12-14-issue244-await-delivery.md)时返回错误，避免永远等待。[三轮隔离实测](history/issues/2026-12-14-issue300-await.md)中，十秒任务退出后 156–338 ms 到达模拟模型，未复现旧版等满 15 秒。三组异常均从 52 次读取降至 3 次。另见[旧工具复核](history/issues/2026-10-09-issue300-check.md)和[合成通知验证](history/issues/2026-12-10-issue300-recheck.md)。 |
| ☐（暂后置） | [#297](https://github.com/leookun/cursor-byok/issues/297) 工具在长对话环境中的性能严重下降 | B | 用户选择以后日常使用时观察；长对话性能未复现 | 构建阻断已解除，6 项压缩回归通过；以后出现卡顿再分离模型、压缩、检查点与 Blob ACK 耗时，不记为修复完成；见 [调查记录](history/issues/2026-10-12-issue297-check.md)。 |
| ☑（检查完成） | [#288](https://github.com/leookun/cursor-byok/issues/288) 切模型的问题 | B | 用户验收：当前模型组合未复现 | gpt-6-astra → gpt-5.6-sol 两轮真实 MCP 调用通过；补齐浏览器依赖后均返回 about:blank。用户接受并要求下一项，切回 A 未测；未改生产代码、未关闭上游。见 [调查记录](history/issues/2026-10-11-issue288-check.md)。 |
| ☐（暂跳过） | [#282](https://github.com/leookun/cursor-byok/issues/282) CLI --endpoint 本地模式丢失 skills/rules｜CLI --endpoint local mode omits request_context skills/rules | B | 2026-10-14 用户确认不用 CLI，暂不处理 | 尚未真实复现；以后需要 CLI 时再对比非交互模式与 GUI 的 request_context。前次只确认 PATH 中未找到 agent，不能据此断言本机未安装。 |
| ☐（当前模型未复现） | [#258](https://github.com/leookun/cursor-byok/issues/258) bug : getting response in chinese | B | 用户确认无需继续；当前模型四轮保持英文 | Cursor 3.24.18 + gpt-6-astra，无工具、内置浏览器、读取中文页面及 Playwright 路径均未切换中文；4 个 run、8 次模型调用正常完成。2026-10-15 停止推进，未改代码，原 GPT-5.6 Luna 未配置，见 [复测记录](history/issues/2026-10-14-issue258-check.md)。 |
| ☐（暂跳过） | [#223](https://github.com/leookun/cursor-byok/issues/223) [Bug]: 新会话标题不会由 AI 自动生成，NameTab RPC 返回 404 | B | 2026-10-14 用户认为不影响使用，暂不处理 | 当前标题请求走官方服务；静态初查不能证明现版标题失败，尚未 UI 复现，见 [初查记录](history/issues/2026-10-14-issue223-check.md)。 |
| ☐（当前模型未复现） | [#214](https://github.com/leookun/cursor-byok/issues/214) opencode-mimo-v2.5 中途容易没执行完所有todo就停下 | B | 已修复 Responses 末帧漏调用和错误待办更新中断，原模型待验证 | [随机 ID 回放](history/issues/2026-12-17-issue444-checklist.md)已验证压缩后能读到待办。[待办纠正及压缩回放](history/issues/2026-12-17-issue214-invalid-todo.md)验证错误更新不会中断当前运行。[本机 HTTP 验证](history/issues/2026-12-14-issue214-responses.md)从 1/2 提前停止恢复到 2/2 完成，正常停止不强制续跑。原帖未注明协议。此前 [gpt-6 High 实测](history/issues/2026-10-14-issue214-check.md)自行执行 13 轮，4/4 完成。 |
| ☐ | [#192](https://github.com/leookun/cursor-byok/issues/192) 配置的文件似乎调用工具有问题 | B | 已阻止用局部读取生成整文件写入，原模型工具选择待验 | [缺行预读保护](history/issues/2026-12-17-issue192-partial.md)已覆盖三种编辑。受控 StrReplace 回归已验证，原截图仅显示脚本，没有编辑工具错误或模型请求。[验证记录](history/issues/2026-12-04-issue192-tool-choice-check.md)。 |
| ◐（协议路径已验证 / Cursor UI 待验） | [#174](https://github.com/leookun/cursor-byok/issues/174) 上游异常导致重试时会重复附加system_reminder块 | B | HTTP 空响应重试与残缺流耗尽后数据库恢复通过；真实 Cursor 故障后 Resume UI 待验 | [两次 503 后连续七次残缺流](history/issues/2026-12-15-issue172-stop.md)四组重启恢复均未重复模式提示。[模型组部分输出后重试](history/issues/2026-12-15-issue53-stream-errors.md)保留原模型和原前缀，只追加该次中断文字及继续提示。既有 503×2 后成功的三份请求逐字节一致；新增两项实际 HTTP 回归，九次残缺 SSE 后关闭重开 SQLite，有/无客户端检查点 Resume 均保留全部文字与 Read 结果各一次，模式提示和历史前缀稳定。未复现新生产缺陷；原供应商和 Cursor UI 未验收，见 [原复测](history/issues/2026-10-14-issue174-check.md) 与 [HTTP 恢复组合验证](history/issues/2026-12-11-issue174-http-recovery.md)。 |
| ◐（既有修复已合入；新增断线/实时中断修复仅本地） | [#172](https://github.com/leookun/cursor-byok/issues/172) 中途打断对话后，继续对话会丢失模型该轮对话模型已经输出及toolcall获取到的内容 | B | v1.0.13 已保留中断文字和成功结果；补修已提交编辑的展示恢复及实时补充指令丢失部分文字，原生 UI 待验收 | [附带新上下文恢复](history/issues/2026-12-16-issue172-resume-context.md)后重传不重派工具。[连续断线](history/issues/2026-12-16-issue172-resume-disconnect.md)保留待执行批次和原有说明。[跨运行结算](history/issues/2026-12-16-issue172-split-batch.md)的整批结果在停止后仍能交给追问。[手动停止](history/issues/2026-12-15-issue172-stop.md)及[转后台后追问](history/issues/2026-12-16-issue172-background.md)保留先收到的工具结果，恢复时跳过已取消的排队编辑。[跨连接重传](history/issues/2026-12-14-issue337-replay.md)不再打断新工具或重复追加已保存的输入。[实时中断回归](history/issues/2026-12-14-issue172-steering-results.md)保留同批到达的工具结果和每次追问，重开数据库恢复原始卡片。手动停止后重传旧检查点时，仅恢复同一分支的中断文字。两种协议的八组随机码回放均通过，包括测试服务重启。[开发版断线回归](history/issues/2026-12-14-issue172-tool-cards.md)覆盖 Read、Shell、Grep 和后台 Task 的文字与卡片恢复。成功编辑在等待 KV 确认或同批其他工具挂起时断线，重开 SQLite 后恢复卡片和完整文件状态；未提交结果与其他分支隔离。原始 [修复记录](history/issues/2026-10-08-issue172-fix.md)及本轮 [断线修复](history/issues/2026-12-11-issue172-edit-disconnect.md)；[普通工具续验](history/issues/2026-12-11-issue172-tool-disconnect.md)确认 Read/Shell 结果在 KV 确认前断线、重开 SQLite 后连续恢复两次仍完整且不重执行。[实时中断续修](history/issues/2026-12-11-issue172-live-steering.md)补齐普通消息/InjectContext 打断时的文字持久化，并验证数据库重开与重复恢复。新增部分未发布。；[交接输出续验](history/issues/2026-12-11-issue172-handoff-output.md)确认无旧连接确认时保留文字与成功工具结果，未改生产代码。 本轮补修显式重传待执行批次和无工具临时回答，接续排查另修复重复恢复丢失非空续答及继续提示前缀变化，跨新用户回合不混入后续内容。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 |
| ◐（完成一半） | [#155](https://github.com/leookun/cursor-byok/issues/155) shell 超时 | B | 真实短时审批等已验；已到达服务端的摘要期间完成通知漏续答已本地补修；客户端未派发仍待解决 | [双向 Run 审批等待](history/issues/2026-12-15-issue301-shell.md)六组没有提前续答，超时和失败结果明确传给模型。2026-12-12 独立复现完成通知被摘要持久化后没有模型续答，已改为等待摘要收尾再启动普通 Run；详见[修复与验证](history/issues/2026-12-12-issue155-summary-followup.md)。 连续摘要替换吞通知的交接边界也已本地补修，普通续答保留最新摘要，见[交接续修](history/issues/2026-12-12-issue155-summary-handoff.md)。此前 Cursor 3.33.23 实机通知以 live_turn 暂存、超过 132 秒未发恢复请求，及 3.33.38 原生方法隔离时序复现，属于客户端另一阶段，仍未解决；见[实机报告](history/issues/2026-12-05-issue155-real-approval.md)、[收尾时序核查](history/issues/2026-12-11-issue155-summary-dispatch.md)。真实供应商、官方转入、自动压缩交叉另验；20 分钟按用户要求排除。 本轮再验证连续命令摘要和供应商拒绝后的普通续答。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 3.34.8 的[手动摘要和回合结束分支](history/issues/2026-12-14-issue155-337-turn-end.md)隔离复现通知滞留。 |
| ☐ | [#102](https://github.com/leookun/cursor-byok/issues/102) 之前的那个issue关闭了，日志输出如下 | B | 旧历史 ID 错误未复现，最终快照调用回放已验 | [Responses 分帧错配](history/issues/2026-12-16-issue379-item-id.md)已独立修复。[分帧名称和 ID](history/issues/2026-12-15-issue379-tool-identity.md)在 Chat 转 Responses 后仍配对。[首次复测](history/issues/2026-11-24-issue102-check.md)覆盖 Chat → Responses 与 Responses 自身回放。开发版补齐[最终帧工具调用](history/issues/2026-12-14-issue214-responses.md)，SQLite 重开、Cursor 检查点和出站 HTTP 验证均保留 call_id 配对。 |
| ◐（既有协议修复已合入；规则合并补修仅本地） | [#55](https://github.com/leookun/cursor-byok/issues/55) AGENTS.md作用域问题 | B | 已保留规则来源和范围；本轮补修同正文目录规则导致全局规则丢失，原 UI 行为未复现 | 3 项失败回归转通过，相关 610 项通过、Clippy/格式通过；作用域不被改写，全局规则仅追加，重复规则去重。原前后端三轮 UI 曾正确，但新增修复未经真实 Cursor/模型验收，未推送或发布。见[本轮修复](history/issues/2026-12-11-issue55-local-scope.md)及[既有协议修复](history/issues/2026-10-14-issue55-fix.md)；既有修复已合入 main，v1.0.15 发布仅确认触发、未监视结果。 |
| ◐（目标协议已发布；迟到清除补修仅本地） | [#327](https://github.com/leookun/cursor-byok/issues/327) 最新版beta5 版本缺少CreateGoal 工具，无法使用目标模式 | C | PR #65 / v1.2.13 已交付目标生命周期；本轮补修旧清除误删及目标通知归属绕过，真实 UI 待验 | [迟到暂停修复](history/issues/2026-12-17-issue327-late-pause.md)覆盖完成和清除后重启。[目标重启与迟到通知](history/issues/2026-12-15-issue327-checkpoint.md)已验证历史补发和取消。新增回归先复现新目标被删除，再验证旧通知保留当前历史、数据库重开恢复和最新检查点清除；新增补丁未推送或发布。原生自动通知、目标界面与真实供应商仍待验，见[归属修复](history/issues/2026-12-11-issue327-goal-ownership.md)、[迟到清除修复](history/issues/2026-12-11-issue327-stale-clear.md)及[既有实现与交付](history/issues/2026-11-27-issue327-goal-mode.md)。 |
| ◐（核心 UI 已验） | [#139](https://github.com/leookun/cursor-byok/issues/139) cursorplan模式可以直接改之前的计划 | C | 已修复工具、Plan 标记、路径与模式恢复；真实原计划正文修改通过 | 开发版补修[压缩后计划引用](history/issues/2026-12-17-issue139-compaction.md)及[跨分支重试和追问模式](history/issues/2026-12-16-issue139-retry.md)。PR #70 / v1.2.19 已交付，740 项工作区及最终 CI 通过；12-05 真实 Cursor + 脚本 Provider 的创建、同文件修改、Plan 拒绝源码、显式 Agent 写入四项通过。2026-12-11 当前 Cursor 3.34.8 的四项 Build 原方法隔离验证通过，新增批准计划重开 SQLite 的四种恢复组合通过；相关 615 项回归通过，真实 LLM、Build UI、文件审批和远程仍待验。见[Build 协议续验](history/issues/2026-12-11-issue139-build-check.md)及[实机验收](history/issues/2026-12-05-issue139-real-plan.md) · [修复](history/issues/2026-11-28-issue139-plan-fix.md)。 |
| ◐ | [#123](https://github.com/leookun/cursor-byok/issues/123) debug模式稳定性提升，如服务启动，日志追踪链路 | B | Windows 原生日志服务 10 项通过；恢复/压缩丢失配置修复已发布 | 恢复/压缩/去重及清空语义已由 [PR #114](https://github.com/haohaomin/cursor-byok/pull/114) 合入并随 v1.2.51 发布核验，最终 943 项工作区、Clippy、跨平台 CI 和全部发布资产通过；原截图故障未复现，真实 Debug 对话与远程工作区待验收。[记录](history/issues/2026-12-04-issue123-debug.md)；12-11 新增模式切换/运行中清空恢复的协议回归通过，未改生产代码，见[续验](history/issues/2026-12-11-issue123-live-debug.md)。 |
| ☐ | [#473](https://github.com/leookun/cursor-byok/issues/473) 内置读取文件工具不可用？ | D | 已修正行范围、客户端截断、空文件和[图片交付](history/pull-requests/2026-12-15-pr360-474-510.md)，原帖调用待验 | [窗口缺行](history/issues/2026-12-17-issue473-window.md)和[整文件缺行](history/issues/2026-12-17-issue192-partial.md)已补修。[行范围](history/issues/2026-12-04-issue473-read-check.md)和[截断处理](history/issues/2026-12-14-issue473-output.md)共 13 组隔离验证通过。两种模拟协议均可分段重读。[图片确认后立即停止](history/issues/2026-12-16-issue172-image.md)仍能恢复图片。原帖缺同次请求及报错。 |
| ◐（既有修复已发布，新增修复待验） | [#373](https://github.com/leookun/cursor-byok/issues/373) Compressed requests that encounter errors may not be able to continue | D | 检查点发布、旧用量重复压缩及输出预算已分别随 v1.2.18/v1.2.20/v1.2.21 发布 | 开发版验证[累计重试耗尽后重启](history/issues/2026-12-16-issue444-retry-budget.md)，补修[流内超限代码丢失](history/pull-requests/2026-12-15-pr378-compaction.md)。四组回环均在摘要后立即报错，重启后从已发布的检查点恢复，未重复压缩。真实 UI 和供应商仍待验。[此前复核](history/pull-requests/2026-12-02-pr378-current-audit.md)。 |
| ◐ | [#348](https://github.com/leookun/cursor-byok/issues/348) Official model did not record thought Effort and Fast | D | 已修正官方调用列表和详情的明示选项丢失，原图环境待验 | 明确指定的 effort、reasoning 和 Fast 已保留，关闭与缺省分开，旧记录不回填。见[原图核查](history/issues/2026-12-11-issue470-348-evidence.md)和[本地修复](history/issues/2026-12-13-issue348-fix.md)。 |
| ◐ | [#296](https://github.com/leookun/cursor-byok/issues/296) 可能看不到历史的编辑 | B | 当前编辑卡片恢复已验证，另复现并本地修复 Review 文件状态遗漏；尚未发布 | [输入重传的分支选择](history/issues/2026-12-16-issue296-anchor.md)已修复。Write/StrReplace 经 SQLite 重开、新连接及省略客户端检查点仍保留卡片和文件基线；大文件、摘要与删除边界有受控回归。原生历史 UI/回滚仍待验，见 [前序核查](history/issues/2026-12-11-issue296-edit-history.md)及[本轮修复](history/issues/2026-12-11-issue296-review-file-states.md)。 另见[删除原文契约](history/issues/2026-12-11-issue296-delete-contract.md)与[未知基线修复](history/issues/2026-12-11-issue296-unknown-baseline.md)，未知原文的首次删除不会再被重建路径伪造成空文件基线；真实 Review/回滚与原文恢复仍待验。 已补测显式重传旧检查点后的编辑卡片恢复。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 换行转换不再淹没末行差异，快照保留原文。见[换行对照](history/issues/2026-12-14-issue296-line-endings.md)。 无缓存重连已补发本地原文和现文，见[重连验证](history/issues/2026-12-15-issue296-recovery.md)。 |
| ☐ | [#126](https://github.com/leookun/cursor-byok/issues/126) 空壳mcp调用或者不积极调用 | D | 已修复 Google 插件误删同名参数和 [CallMcpTool 将错误参数转为空对象](history/issues/2026-12-15-issue126-mcp.md)，原调用待复现 | [Anthropic 首帧及异常输入](history/issues/2026-12-17-issue126-anthropic.md)已补修。[真实 AskQuestion 定义及模拟 MCP 工具](history/issues/2026-12-14-issue470-google-models.md)验证通过。[Responses 首帧参数丢失](history/issues/2026-12-16-issue379-output.md)已独立修复。原帖缺工具声明、使用模型和调用日志，未确认涉及同一路径。 |
| ◐ | [#111](https://github.com/leookun/cursor-byok/issues/111) search web fail | D | 代理切换已实测，已修正搜索失败原因丢失，原网络待验 | 回环 HTTP 验证同一会话切换代理、部分成功及全失败。区分空结果、连接错误和 HTTP 状态。未实测真实 DuckDuckGo。见[代理路径核查](history/issues/2026-12-12-issue111-search-proxy.md)和[本轮修复](history/issues/2026-12-13-issue111-fix.md)。 |

### 连接、代理与 Cursor 集成（24 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ◐ | [#469](https://github.com/leookun/cursor-byok/issues/469) v1.0.0 版本在更新 cursor 后无法在服务器上使用 | A | 基础路由/检索已实测；审批修复已通过 PR #13 合入并随 v1.2.1 发布，实机验收待完成 | v1.0.17 可用 [always 配置](remote-ssh.md)。已合入 main 的 WebFetch、采集、忽略规则、多批及大目录分页已有 [SSH 验收](history/issues/2026-10-27-issue469-paging-live.md)，[Python 导入隔离](history/issues/2026-10-28-issue469-python-isolation-fix.md)已修复。后续 [真实审批自动取消](history/issues/2026-10-30-issue469-approval-evidence.json)已复现；独立终端卡片候选自动化通过，批准/拒绝及 Windows Cursor UI 未验收。近期评论另报 Cursor 侧 `unable to verify the first certificate`，但缺客户端/远端归属及证书链，不能与审批取消并为同一根因；见 [2026-12-10 复核](history/issues/2026-12-10-issue469-recheck.md)。审批补丁已随 v1.2.1 发布，采集实现已随 v1.1.0 发布。当前分支与测试边界见 [工作状态](work-status.md)。 |
| ☑ | [#465](https://github.com/leookun/cursor-byok/issues/465) The model you chose is not available | A | 非 Tab Cursor 请求本地路由修复已合入 PR #38 并包含在 v1.2.65；原作者确认合并 #433 后问题解决 | PR #38 的四项代理路由专项、工作区回归和前端/桌面检查通过；原 Windows 公司 API/杀毒软件环境未由维护者独立复测，但作者已确认恢复。[PR #38 验证记录](history/pull-requests/2026-11-13-pr433-proxy-routing.md) · [作者确认](https://github.com/leookun/cursor-byok/issues/465#issuecomment-5749350898)。 |
| ◐ | [#478](https://github.com/leookun/cursor-byok/issues/478) 使用 multi model review 时候，无法选择官方模型+自定义模型 | B | 已核对客户端名单筛选和服务端派发，真实 Review 待验 | Cursor 3.34.8 十组隔离选择对照通过。内置密钥设置或显式关闭会影响候选。两项 Task 各自保留模型 ID 和参数，原帖设置待核实。[复核与排查](history/issues/2026-12-12-issue478-context-rerun.md)。 |
| ◐（接管代理已修复 / 原插件待验） | [#467](https://github.com/leookun/cursor-byok/issues/467) 插件代理不可用 | B | 编辑器扩展经接管端口访问外部站点时跟随系统代理 | 修复前模拟代理未收到 CONNECT，修复后扩展可使用目标证书完成 TLS 握手。接管和 SDK 共 14 项通过。缺少原 V2EX 插件 ID、目标 URL 和 Clash 日志。见[复现与验证](history/issues/2026-12-14-issue467-extension-proxy.md)。 |
| ☐ | [#461](https://github.com/leookun/cursor-byok/issues/461) 功能无法使用 | B | 旧版无输出后超时，原环境未复现 | Cursor 3.20.21 / BYOK 1.0.0 缺请求记录。[预热首包](history/pull-requests/2026-12-16-pr360-131-132.md)已补修，未确认与原帖同因。[开发版双向 Run 退出等待](history/issues/2026-12-15-issue337-transports.md)已修复，未证实与原帖同因。[本地已选路但缺少序号 0](history/issues/2026-12-14-issue337-gap.md)时已改为约 30 秒明确报错。[当前连接修复](history/issues/2026-12-14-issue461-transport.md)已覆盖首包等待和断线清理，仍需核对原环境的首包、模型路由和供应商请求。[原帖核查](history/issues/2026-12-11-issue461-recheck.md)。 |
| ☐ | [#442](https://github.com/leookun/cursor-byok/issues/442) 突然不能用了 | B | 新建对话后旧对话恢复，原因待查 | Cursor 3.12 / 插件 0.1.7 缺恢复前后的日志。[开发版双向 Run 退出等待](history/issues/2026-12-15-issue337-transports.md)已修复，未证实与原帖同因。[当前连接修复](history/issues/2026-12-14-issue461-transport.md)已覆盖重传和重连，无法据此确认原故障。[原帖核查](history/issues/2026-12-10-issue442-recheck.md)。 |
| ☐ | [#415](https://github.com/leookun/cursor-byok/issues/415) skills显示为空的问题 | B | 已验证 User 技能在远程窗口可指向 SSH 主机，原帖空白编辑器仍待验 | Cursor 3.34.8 的两种编辑器分支各 9 组通过。原图缺 URI 与两端文件信息，服务端未改写技能路径。见[打开位置对照](history/issues/2026-12-14-issue415-uris.md)和[远程指南](remote-ssh.md#user-技能打开后为空)。 |
| ◐ | [#352](https://github.com/leookun/cursor-byok/issues/352) 新版本必须要安装证书吗 | B | 已补充 [CA 与证书说明](certificates.md) | Cursor 接管需要本地 CA；企业禁止安装时可改用本机外部 API。未在企业策略设备上实测证书安装，也不承诺旧版本永久兼容。 |
| ☐ | [#317](https://github.com/leookun/cursor-byok/issues/317) 新版本怎么使用呢？配置了上游deepseek但是打开cursor没有一点反应 | B | 已修正上游目录挂起和错误页破坏本地目录的问题，原环境待验 | [单个添加模型](history/issues/2026-12-15-issue317-selection.md)已修正显示名停在首字母和空备注阻止保存。七组浏览器回归、两个协议的目录与选模回放通过。目录专项 13 项通过，包含超时、损坏响应、正常合并和仅官方目录。未取得原作者 Cursor 请求和配置。[复核记录](history/issues/2026-12-12-issue317-catalog-route.md)。 |
| ☐ | [#203](https://github.com/leookun/cursor-byok/issues/203) 生成的代码块索引无法点击跳转到代码文件 | B | 默认引用指引已补充，真实点击待验 | Cursor 3.34.8 隔离验证发现盘符和 URI 会使打开回调缺失，感叹号使路径截断。六种默认模式改用工作区相对路径。原帖仅有截图，实际故障原因未确认。[复现与边界](history/issues/2026-12-14-issue203-fence-header.md)。 |
| ☐ | [#175](https://github.com/leookun/cursor-byok/issues/175) StreamableHttp Mcp 工具在ssh 远程服务器上不工作 | B | 原帖已确认 HTTP MCP 经过代理后连接 `127.0.0.1:18080` 被拒；BYOK 管理的 MCP 客户端不是该请求路径 | [八组代理回放](history/issues/2026-12-15-issue175-mcp.md)确认关闭本机解析后仍会使用远端显式代理或环境变量。文档和应用内 Remote SSH 指南现列出可选设置 `http.useLocalProxyConfiguration=false`，远端另配可达代理并保留 `cursorAgentHost.remoteInferenceRoute=always`。Cursor 原生 HTTP MCP 仍未实机验证，Issue 保持未解决；见[复核记录](history/issues/2026-12-10-issue175-proxy-check.md)与[Remote SSH 指南](remote-ssh.md)。 |
| ◐ | [#480](https://github.com/leookun/cursor-byok/issues/480) BYOK 会话无法使用 GenerateImage；同一条 Agent 对话里「生图 + 写代码」需要混合路由 | C | 官方执行器已随 v1.2.54 发布，真实验收待完成 | 默认关闭，保留官方身份、审批、Read/RPC/Write、并发及取消；968 项工作区、最终跨平台 CI、发布资产/签名/清单通过。真实账号、云端和客户端保存/图片卡片未验。[记录](history/issues/2026-12-04-issue480-official-images.md)。 |
| ☐ | [#476](https://github.com/leookun/cursor-byok/issues/476) 各位大佬， 能不能支持 remote-control 中使用 api | C | 已区分本机续答与工作机任务，原帖入口待确认 | 3.34.8 隔离测试保留所选模型 ID。未验证配对后的实际调用，尚不能承诺可使用本地 API。[入口与复现](history/issues/2026-12-14-issue476-remote-control.md)。 |
| ◐ | [#389](https://github.com/leookun/cursor-byok/issues/389) Auto review Support | C | 独立实现已随 v1.2.42 发布；Anthropic 审批停止原因后追加内容/替换原因已本地补修，原生验收待完成 | 原补丁不采用；当前分支新增完整动作审查、严格裁决、取消和人工审批重试，15 项 Transport、8 项生命周期/原始 HTTP 流及 849 项工作区回归通过；PR #103 已合入，最终分支/PR/主线 CI 全部成功，v1.2.42 已发布并完成资产/签名/清单核验。[实现与边界](history/issues/2026-12-03-issue389-auto-review.md)。新增两条原始 HTTP/SSE 失败回归转绿，补修尚未发布，见[停止原因续修](history/issues/2026-12-11-issue389-anthropic-stop.md)。[新发现的 MCP 工具](history/issues/2026-12-15-issue126-mcp.md)已通过同一次运行内的审查和执行测试。 |
| ◐ | [#122](https://github.com/leookun/cursor-byok/issues/122) 支持同时生成多张图片 | C | 并发执行器随 v1.2.54 发布，指定目录、原图浏览和 ZIP 下载已在本地实现 | BYOK 调用详情支持同一对话左右切换和批量下载，保留原图默认关闭。真实账号、Cursor 多图交互与 Tauri 下载待验。与 #480 归组。[指定目录](history/issues/2026-12-14-issue122-image-directory.md) · [对话图片](history/issues/2026-12-14-issue122-gallery.md)。 |
| ◐ | [#121](https://github.com/leookun/cursor-byok/issues/121) 能否支持和cursor本身的模型共存 | C | 已修复模型组误转发，本机并行通过，真实双窗口待验 | 模拟官方服务等待时，独立的本地模型组请求完成工具调用及续答。尚未使用真实账号验收。[路由与并行验证](history/issues/2026-12-14-issue121-model-routes.md)。 |
| ◐ | [#104](https://github.com/leookun/cursor-byok/issues/104) cursor3的Multi Root的Set up workspace能支持吗 | C | 已复现并修复只显示首个目录、目录变化不更新上下文的缺口 | 完整根目录和客户端 cwd 已保留，四项失败基线转绿；948 项工作区、Clippy、格式和最终跨平台 CI 通过；PR #115 已合入，v1.2.52 发布及 20 项资产、7 份签名、3 个清单核验完成。本轮另复现并本地修复运行中工具仍用旧工作区、终端目录和 Plan cwd 的遗漏；修复尚未发布。Set up workspace UI 和实际远程访问仍待验收。[原记录](history/issues/2026-12-04-issue104-workspace.md) · [运行中环境续修](history/issues/2026-12-11-issue104-live-environment.md) · [目录、文件与终端附件修复](history/issues/2026-12-14-issue104-attachments.md)。 |
| ◐ | [#45](https://github.com/leookun/cursor-byok/issues/45) Codebase Indexing功能似乎无法使用 | C | 原生索引上传/查询已接入本地嵌入，协议与真实模型已测；Cursor UI 待验 | 本地 BYOK RepositoryService 复用 Potion 256 维模型，持久化源文和增量索引，支持同步、修改/删除与检索。已补齐前导点路径、POSIX/Windows 多根协议及目录哈希，提取客户端同步方法与原生 Merkle 模块的隔离 HTTP 验证通过。另修复搜索范围结束列导致单行空片段和末行丢失，中文 emoji/CRLF 与提取的客户端转换方法验证通过。实际 AES 路径过滤 24 项与同步八轮通过。完整原生调度补验 20 轮通过，含批量子树与故障注入；客户端永久上传失败仍显示 synced，服务端已阻止确认完成，界面风险待验。七种编码哈希及 16 轮带编码文件调度验证通过，新增转码哈希永久回归。已修复路径密钥变化后误报同步完成，原生握手与换密钥验证 24 轮通过。已修复原生握手纯改名后搜索返回旧路径的问题。复用仓库时多一次加密文件树握手，未提供文件数的请求仍无法识别纯改名。已统一混合路径的更新、删除和搜索过滤。安装版编解码器隔离验证正常和截断缓存两组，各 16 轮、336 次查询通过，缓存损坏后无需重传。原生设置页、搜索展示与真实多根工作区仍待验收。当前固定使用 Potion，任意模型配置属于未实现的扩展能力；见[实现与验收边界](history/issues/2026-12-14-issue45-indexing-analysis.md)。 |
| ☐ | [#36](https://github.com/leookun/cursor-byok/issues/36) 希望能支持cursor原生的 ctrl k 功能 | C | 3.34.8 的[快捷键条件](history/issues/2026-12-14-issue36-shortcut.md)要求非 Glass，命令重定向到 Agent。原独立快改需求未完成 | Cursor 3.31.15 两包 12 项隔离函数、2 项选区传输合成测试通过；不采用旧 PR #196。真实快捷键/选区插入/模型处理未验，独立行内快改、终端生成和专用模型选择器仍未提供。[当前契约](history/pull-requests/2026-12-04-pr196-current-cmdk.md)。 开发版修复 [Agent 选区位置丢失](history/issues/2026-12-14-issue244-task-dispatch.md)，独立快改仍待实现。 |
| ☐ | [#499](https://github.com/leookun/cursor-byok/issues/499) Connection failed. Please try again, orcontact support if the issue persists | D | 原帖 Connection Error，另有 Windows 3.23.23 评论者报告 Internal Error | [原图和 18 组路由复查](history/issues/2026-12-15-issue499-windows.md)已区分两个报告。两位评论者称 #498 有效，原作者环境及对应调用日志待核对。 |
| ☐ | [#468](https://github.com/leookun/cursor-byok/issues/468) v1.0.0版本用不了 | D | 原作者确认 Windows 本地可用，连接 WSL 后失败 | [原作者补充](https://github.com/leookun/cursor-byok/issues/468#issuecomment-5769915393)已给出 v1.0.0 的环境差异。已补充 [WSL 指南](remote-ssh.md)和四语桌面入口。当前路由选择 18 项通过，原环境的请求和代理日志仍缺失。[验证边界](history/issues/2026-12-14-issue468-wsl.md)。 |
| ◐ | [#464](https://github.com/leookun/cursor-byok/issues/464) revuew之后,修改的文件没发查看 | B | 当前 Review 文件状态缺口已独立复现并本地修复；原报告环境待验 | [输入重传的分支选择](history/issues/2026-12-16-issue296-anchor.md)已修复。Cursor 3.33.38 原方法隔离对照确认空 fileStatesV2 不显示已修改文件；服务端已补齐成功编辑状态和完整内容 blob。原 BYOK 1.0.0 / Cursor 3.21.9 / 官方 Pro + DeepSeek 及原生 UI 未复测，未证明与 #296 同根因；[修复及边界](history/issues/2026-12-11-issue296-review-file-states.md)。 另见[删除原文契约](history/issues/2026-12-11-issue296-delete-contract.md)与[未知基线修复](history/issues/2026-12-11-issue296-unknown-baseline.md)，未知原文的首次删除不会再被重建路径伪造成空文件基线；真实 Review/回滚与原文恢复仍待验。 已补测重传旧检查点后 Review 文件状态恢复。见[旧检查点恢复与交接测试](history/issues/2026-12-13-issue172-resume-fix.md)。 当前 Review 原方法与服务端卡片均可区分实际编辑和换行转换。见[换行对照](history/issues/2026-12-14-issue296-line-endings.md)。 无缓存重连已补发本地原文和现文，见[重连验证](history/issues/2026-12-15-issue296-recovery.md)。 |
| ☐ | [#133](https://github.com/leookun/cursor-byok/issues/133) 3.6版本中此功能无法使用 | D | 编辑器 Edit Selection 连接失败，旧版请求待核实 | [原图与现版交接验证](history/issues/2026-12-14-issue133-open-chat.md)已定位到编辑器行内面板。3.34.8 的旧编辑命令转到 Agent，十组隔离测试已核对是否请求插入选区。原帖缺同次 RPC 和服务端日志。 |
| ◐ | [#53](https://github.com/leookun/cursor-byok/issues/53) 为啥总是reconnect呢，是RPM不够吗 | D | 原帖为 HTTP 400 参数校验错误，已本地修正重试建议 | [流内错误与账号冷却](history/issues/2026-12-15-issue53-stream-errors.md)已补修，HTTP 400、422 的输入回显不再误触发账号冷却。结构化 400、401、403、422 不再向 Cursor 标记为可重试。原服务商协议和重连时序待验，未证实 RPM 限流。见[错误帧与回归](history/issues/2026-12-13-issue53-fix.md)。 |

### 账号授权与额度（3 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ☑ | [#445](https://github.com/leookun/cursor-byok/issues/445) [Bug] Grok 登录令牌到期后不会自动续期，已保存的 refresh_token 未使用 | A | 本地续期、轮换和取消缺口已修复；PR #4 合入、CI 通过并随 v1.1.0 发布 | 基线探针先复现失败；Grok 23 项脚本及宿主跨平台测试通过，覆盖自动/手动续期和不透明 token。真实 Grok 账号未验收；见 [记录](history/issues/2026-10-27-issue445-check.md)。 |
| ☑ | [#481](https://github.com/leookun/cursor-byok/issues/481) GPT和Gemini账号令牌过期 | B | 本地 Codex/Google 续期缺口已修复；PR #6 合入、CI 通过并随 v1.1.0 发布 | Google 手动刷新失效状态、401 被吞及失败误报成功均有回归；Linux/macOS 宿主各 41 项、Windows 42 项及 Google 16 项脚本通过。真实 GPT/Google 账号未验收；见 [复查记录](history/issues/2026-10-28-issue481-check.md)。 |
| ◐ | [#191](https://github.com/leookun/cursor-byok/issues/191) 额度显示 | C | 插件账号指标、重置/冷却时间已有；真实账号待验 | Google 窗口、Codex 账号额度等已有交付；原需求未指定供应商，普通 API Key 不保证提供余额。复用历史验证，本轮未进行新账号测试。[覆盖范围](history/issues/2026-12-04-feature-coverage-check.md)。 |

### 安装、桌面界面与数据（11 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ◐（安装说明已补，发布说明待随版本发布） | [#486](https://github.com/leookun/cursor-byok/issues/486) Linux RPM 无法在 Rocky Linux 9.5 安装：缺少 libwebkit2gtk-4.1.so.0 | B | Linux 安装指南明确说明 Rocky/RHEL 9 依赖边界；Release 草稿和自动生成说明均会链接指南 | Rocky/RHEL/Fedora 尚未现场安装、启动和托盘回归；未通过删除 RPM 依赖来制造假修复。见[核查与发布提示记录](history/issues/2026-12-13-issue486-release-note.md)。 |
| ☐ | [#436](https://github.com/leookun/cursor-byok/issues/436) Linux(fedora) 托盘右键菜单没有显示出来 | B | 当前代码已设置菜单；Fedora 图形会话仍待复测 | 锁定 tray-icon 0.24.2 的 Linux 后端通过 AppIndicator 交付菜单，左键开关在 Linux 不受支持；不能据此认定右键缺陷。补充宿主、依赖及会话只读诊断，见 [Linux 指南](linux.md)和[平台边界核查](history/issues/2026-12-11-issue436-256-platform-boundaries.md)。 |
| ◐（局部已修） | [#339](https://github.com/leookun/cursor-byok/issues/339) 亮色模式样式问题 | B | 分组布局 PR #30 与截断按钮 PR #31 均已合入，最终 CI 通过 | 分组布局的 12 组 60 次状态检查通过，见 [布局修复](history/issues/2026-11-06-issue339-model-test-layout.md)；截断按钮首次点击/键盘激活已先复现再修复，8 组页面回归及提示边界通过，见 [交互修复](history/issues/2026-11-06-truncated-button-interaction.md)。表格悬停穿透/数字箭头此前 Chromium 未复现，原生 GUI 待验。 |
| ☐ | [#323](https://github.com/leookun/cursor-byok/issues/323) beta版更新所有模型配置全部丢失 | B | v0.0.49 旧格式可由设置页手动导入；OpenAI/Anthropic 字段映射、已存在模型跳过及重复导入已有隔离回归；校验/写入失败回滚、重开后重试及源文件不变已验证 | 原 Issue 未给 beta 升级前后版本，也未说明旧 YAML 是否保留或被覆盖；导入器测试不能证明原故障根因已解决。需版本、旧配置路径/副本以确认迁移范围。见[复核记录](history/issues/2026-12-10-issue323-recheck.md)、[失败边界](history/issues/2026-12-11-issue323-import-atomicity.md)。 |
| ☐（当前构建未复现） | [#314](https://github.com/leookun/cursor-byok/issues/314) [Bug] macOS v0.0.49 首次启动后，通过菜单栏退出会导致应用卡死无响应 | B | 已本地修正清理期间重复退出提前放行、重新请求退出时丢失状态码 | [macOS 新旧测试包对照](history/issues/2026-12-15-issue314-quit.md)中旧包 3 次提前断开，新包 13 次正常退出。原帖 macOS 15.7.3 首次启动卡死仍未复现，保留未完成。[退出状态](history/issues/2026-12-14-issue314-quit.md) · [前次原生实测](history/issues/2026-12-11-issue314-current-quit.md)。 |
| ◐（接管恢复已验证） | [#283](https://github.com/leookun/cursor-byok/issues/283) 与原账号切换问题 | B | 设置重复恢复、用户后续修改保护及本地账号撤销通过 25 项隔离回归；原 Windows 启动故障未复现 | 仅恢复有备份且仍由接管持有的设置/本地账号，保留正式登录或主动退出；Windows 原顺序、Cursor 缓存及切回 UI 待验，见[恢复续修](history/issues/2026-12-11-issue283-owned-restore.md)、[前序设置记录](history/issues/2026-12-11-issue283-settings-restore.md)与[原报告复核](history/issues/2026-12-11-issue283-check.md)。 |
| ☐ | [#256](https://github.com/leookun/cursor-byok/issues/256) windows有一定概率闪退 | B | 原日志来自旧 Wails/Go WebView2；当前 Tauri 版本待实测 | 维护者引用的 Wails #5544 为高 DPI 恢复问题，已关闭不等于本项闪退已修复。当前不存在旧调用路径，但仍依赖 WebView2；需现版退出码/故障模块及触发动作，见[平台边界核查](history/issues/2026-12-11-issue436-256-platform-boundaries.md)。 |
| ◐ | [#371](https://github.com/leookun/cursor-byok/issues/371) follow the system theme and set it as default. | C | 默认系统主题已随 v1.2.1 发布；跨端口偏好丢失已本地修复并原生验证 | 2026-12-11 macOS 隔离应用复现并修复端口变化后主题丢失；改用已有设置表和首屏脚本，换端口重启保留浅色。前端 33 项、完整工作区 1151 项通过（0 失败、51 既有忽略），Clippy/构建通过；系统实时变化、Windows/Linux 原生与原作者环境仍待验，新增补丁未发布。见 [原修复](history/issues/2026-11-06-issue371-system-theme.md) 与 [原生续修](history/issues/2026-12-11-issue371-native-theme.md)。 |
| ◐（实现与局部实测完成） | [#134](https://github.com/leookun/cursor-byok/issues/134) 添加一个打开cursor 的快捷键按钮 | C | PR #27 已合入；macOS 原生分发、四语言布局及四组 CI 通过 | 复用 opener，仅允许 `cursor://`；普通浏览器隐藏。820×558 复测修复俄语工具栏挤出，原生权限失败及其他 URI 拒绝已验。冷启动、缺少 handler、Windows/Linux GUI 未验，见 [实现与验收](history/issues/2026-11-06-issue134-open-cursor.md)。 |
| ◐（原生去重路径已验） | [#119](https://github.com/leookun/cursor-byok/issues/119) 有个小建议，更新提示关闭之后就不要弹出来了，可以用户手动点击 版本更新 | C | 同版本原生自动提醒跨重启/换端口保持去重；签名更新安装待验 | 独立 macOS `.app` 四次有效运行验证更新领取、同版本换端口重启不再提醒、新版本提醒、无更新不提醒、手动检查保留；退出码均为 0，临时 SQLite 领取值持久化。未下载/安装合成清单对应更新包，真实签名安装流程与其他平台待验。见[原生验收](history/issues/2026-12-11-issue119-native-update.md)、[持久化修复](history/issues/2026-12-11-issue119-persistence.md)及[此前浏览器验证](history/issues/2026-11-06-issue119-update-notification.md)。 |
| ◐ | [#370](https://github.com/leookun/cursor-byok/issues/370) Import modal scrollbar is not working | D | PR #29 已合入；浏览器、构建及最终提交四组 CI 通过 | 120 个模型时内部视口被撑高导致滚动失效；修正两层高度收缩，滚轮/拖拽、短内容、表格/详情回归通过。原报告正文为空；macOS 原生 120 模型滚轮/拖动、固定按钮和取消焦点已通过，原作者环境及 Windows/Linux 原生待验，见[原生验收](history/issues/2026-12-11-issue370-native-scroll.md)；异步导入焦点已另行 [复现修复并测试](history/issues/2026-11-06-import-dialog-focus.md)，见 [滚动修复记录](history/issues/2026-11-06-issue370-modal-scroll.md)。 |

### 配置与统计需求（8 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ◐ | [#324](https://github.com/leookun/cursor-byok/issues/324) 使用上的一些小痛点。 | B | 配置复制/导入导出和编辑时查看 API Key 已有实现；不同 URL 的同名模型可并存 | 管理页验证两个地址的同名模型可保存。相同配置导致的 HTTP 500 已本地修正，错误会指出重复模型。旧八位哈希冲突仍缺复现资料。[复核记录](history/issues/2026-12-10-issue324-recheck.md)。 |
| ◐ | [#471](https://github.com/leookun/cursor-byok/issues/471) 需求：增加一个配置备份功能 | C | 初版模型 JSON 备份由 PR #44 合入并随 v1.2.1 发布；当前 v2 的 macOS 原生导出、空数据目录导入及重复导入已实测通过 | 两模型、两渠道（含空渠道）、成员及发布范围恢复；模型相对顺序保留，重复导入无新增。另一台机器、Windows/Linux 原生选择器仍待验；插件配置不在本备份中。见 [初版记录](history/issues/2026-11-13-issue471-model-backup.md) · [当前原生验收](history/issues/2026-12-11-issue471-native-backup.md)。 |
| ☑（PR #39 已合入 main） | [#417](https://github.com/leookun/cursor-byok/issues/417) 增加自定义定价 | C | 已实现全局及逐模型 Token 价格；[PR #39](https://github.com/haohaomin/cursor-byok/pull/39) 已在当前 `main` 基线上通过本地验证并合入 | 以 `model_hash` 保存输入/输出/缓存读写单价；未设置覆盖时使用全局价格。插件模型暂沿用全局价格，见 [实现与验证](history/issues/2026-11-13-issue150-model-pricing.md)。 |
| ◐（现版功能已验证，实机待验） | [#254](https://github.com/leookun/cursor-byok/issues/254) 支持配置tab-server的baseurl，而不是内置一个 | C | 自定义服务地址、持久化及 HTTP/HTTPS 转发通过 | 本机 TLS 覆盖 HTTP/2、HTTP/1.1 的双向流及断线取消上传，真实 Cursor 和控制面账号待验。[验证记录](history/issues/2026-11-06-issue254-tab-baseurl-check.md)。 |
| ☑（PR #34、#39 已合入 main） | [#150](https://github.com/leookun/cursor-byok/issues/150) 提几个意见看看需求能否实现。 | C | #107 按模型分项统计见 [PR #34](https://github.com/haohaomin/cursor-byok/pull/34)，逐模型 Token 定价见 [PR #39](https://github.com/haohaomin/cursor-byok/pull/39)；两者本地验证通过 | 首页总价和模型明细按 `model_hash` 选择覆盖价，其他模型使用全局价格；插件模型暂不单独定价。真实供应商、插件独立定价和发布版本仍待验收。见 [统计记录](history/issues/2026-11-12-issue107-model-usage-breakdown.md) 与 [定价验证](history/issues/2026-11-13-issue150-model-pricing.md)。 |
| ◐ | [#146](https://github.com/leookun/cursor-byok/issues/146) Docker支持 | C | 独立服务镜像构建与用户目录修复已由 PR #123 合入并随 v1.2.60 交付 | Linux ARM64/x86_64 完整构建、非 root 启动、Web 页面、路由隔离、重建持久化与退出通过；最终 CI、四平台发布及全部资产/签名/清单核验通过。需从源码构建，未发布预构建镜像；Docker Desktop、真实供应商及宿主机接管未验收。[记录](history/issues/2026-12-04-issue146-docker.md) · [部署说明](docker.md)。 |
| ☑（PR #34 已合入 main） | [#107](https://github.com/leookun/cursor-byok/issues/107) 请问能不能在用量统计时候加个模型的分类 | C | 概览四项统计可按模型展开；Store、工作区和浏览器回归通过 | Git 自动提交的本地模型/直连路径已核对，真实 Cursor Git UI 未验。 |
| ◐ | [#99](https://github.com/leookun/cursor-byok/issues/99) 关于批量添加模型和token用量统计的一点建议 | C | 已通过 PR #45 合入发现模型后多选并批量添加，并随 v1.2.1 发布；Token 用量统计已由 #107/#150 覆盖 | 开发版修正切换连接后旧列表残留和重复模型报错。浏览器与回环目录验证通过，真实供应商和安装版待验。[批量添加验证](history/issues/2026-11-13-issue99-batch-models.md)。 |

### 社区讨论（1 项）

| 完成 | Issue / 原标题 | 分级 | 本地状态 | 下一步 / 证据线索 |
| --- | --- | --- | --- | --- |
| ☐ | [#292](https://github.com/leookun/cursor-byok/issues/292) 这个工具好像被之前不少卖cursor破解的拿去二开了😢 | D | 讨论，不计修复完成 | 社区分发讨论，单独保留，不进入代码修复队列。 |


## 维护约定

更新本表和对应证据，不再新增按日期命名的主清单。历史数量、旧 CI、旧冲突判断不作为当前版本验收。PR 风险和处理状态见 [PR 清单](pull-requests.md)。
