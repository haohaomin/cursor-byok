# PR #194：渠道管理按当前架构实现

2026-12-04。来源 [上游 PR #194](https://github.com/leookun/cursor-byok/pull/194)，评估 head `4dff94b95b7132311119cc0e1b0fe7fd0766e2b3`。旧 Go/Vue 补丁不直接采用；本次在 Rust/React 架构实现剩余渠道需求，模型发现边界已由 PR #119 / v1.2.56 单独交付。

当前状态：[本 fork PR #120](https://github.com/haohaomin/cursor-byok/pull/120) 已合入，最终分支/PR/主线 CI 全部通过；v1.2.57 四平台发布及全部资产、签名和更新清单核验完成。真实 Cursor、供应商账号及原生安装包交互未验收。

## 行为

| 场景 | 本次实现 |
| --- | --- |
| 空渠道、改名与凭据轮换 | 独立 UUID 身份；空渠道可保存、排序和选择；改名不换渠道 ID |
| 连接配置 | 渠道统一管理协议、地址、完整 URL、密钥和自定义请求头；成员编辑不能覆盖渠道字段 |
| 发布到 Cursor | 明确选择全部 API 模型、不发布 API 模型或单个渠道；默认全部，保留既有未分配模型 |
| 删除当前渠道 | 删除成员模型，保留调用历史，并转为不发布 API 模型；不会自动切到其他渠道 |
| 成员管理 | 手动添加、仅添加勾选的发现模型、复制、原子移动、成员及渠道排序、批量推理强度 |
| 渠道测速 | 只获取模型目录并显示耗时；不调用推理，不保存模型；失败可重试，配置变更后丢弃迟到结果 |
| 模型组和插件 | 独立发布；模型组仍可引用其他渠道模型。渠道选择是目录控制，不是访问权限边界 |
| 已运行任务 | 切换发布范围不终止当前 Run；后台完成、恢复和压缩继续；新用户轮次拒绝隐藏的直接 API 模型及有效显式子代理覆盖 |
| 备份 | 版本 2 保存模型、空渠道、顺序、成员和发布选择；原子增量导入，冲突整批撤回；明确拒绝版本 1 |

修改成员连接字段时沿用现有模型 hash 规则；成员关系、模型组外键一同更新。已打开的 Cursor 选择器可能持有旧 ID，需要重新选择模型。只切换发布范围不会改连接字段或模型 ID。

## 当前模块边界

```text
server/
├── migrations/0017_add_model_channels.sql   # 渠道、成员关系和发布选择约束
├── model/
│   ├── channel.rs                         # 渠道输入规范化与领域类型
│   └── backup.rs                          # 版本 2 备份结构
├── store/
│   ├── channels.rs                        # 渠道 CRUD、顺序和事务入口
│   └── channels/
│       ├── models.rs                      # 成员添加、移动、推理设置
│       ├── selection.rs                   # 一致快照中的全部/发布模型
│       └── backup.rs                      # 一致导出与冲突回滚导入
├── control/
│   ├── channels.rs                        # 同源管理 HTTP 路由
│   └── service/channels.rs                # 管理协调与目录计时
└── cursor/
    ├── services/model_catalog.rs          # 目录和默认模型的发布过滤
    └── compile/run.rs                     # 新用户轮次的模型选择校验
apps/desktop/src/features/models/
├── CursorSettingsPage.tsx                 # 页面组合、模型编辑与备份入口
├── CursorModelRows.tsx                    # API/插件模型行
└── channels/
    ├── ChannelEditor.tsx                 # 连接表单
    ├── useChannelControls.tsx            # 弹窗动作、发布选择与目录测速
    └── useChannelSections.tsx            # 扁平虚拟列表、折叠与排序
```

移除旧 `CursorModelCards.tsx` 和推导 hostname/type 分组；未增加依赖或第二套管理 IPC。现有模型写入 helper 被渠道事务复用，既有迁移保持不变，升级到 0017 后原模型保留。

```text
React 表单 → 同源管理 API → 规范化 → SQLite 单次事务 → 刷新页面快照
                                      ↓
                        Cursor 目录/默认模型 → 新用户轮次校验
                                      ↓
                         原有运行与 provider 链路（未改提示词）
运行中切换渠道 → 仅改变后续目录/新轮次 → 当前 Run 继续
后台完成通知 → 新恢复 Run → 保留原模型和历史前缀
```

## 验证

失败基线复现了渠道 API 不存在、隐藏模型仍被发布/接受、备份没有导出接口，以及缺少发布字段的版本 2 备份会意外切为全部模型。修复后：

- SQLite 六项：升级保留、空渠道/重启/选择、凭据轮换与模型组外键、编辑/移动冲突、导入写入中途失败后整批回滚。
- 管理 API 27 项：空渠道 CRUD、目录请求的实际回环 HTTP、带路径前缀和自定义请求头、无推理/无配置写入、备份往返及错误版本/成员引用/缺少发布选择或渠道字段拒绝。
- Cursor 三项新增协议测试：目录/默认模型过滤、模型组独立、新轮次拒绝与恢复保留；关联 conversation/store/prefix 52 项通过。
- 另增加运行中切换渠道的集成测试：第一轮 provider 在流中等待时选择 None，再完成并交付后台通知；两次调用仍使用原模型，历史前缀保持。
- 审查前提交 `8e3cccdf19f0d4c56d63d5c8c47491e34598b71e` 的全工作区 60 个 suite：996 passed / 0 failed / 50 ignored，包含运行中切换、导入中途回滚和缺字段拒绝回归。
- workspace/all-targets Clippy（`-D warnings`）和格式通过；前端 `npm run check` 通过。
- 真实 React + 合成 HTTP 浏览器 16 组渠道流程通过；既有模型系统提示词 11 组回归通过。中英文 820×558 布局、Esc 保留父弹窗草稿已检查。测速失败重试和迟到响应也有回归。
- 审查前桌面 debug/no-bundle 构建通过；本机 SQLx proc-macro strip 配置需使用已有的 `--config 'profile.dev.package.sqlx-macros.strip="none"'`。

[结构化证据](2026-12-04-pr194-channel-management-evidence.json) · [使用说明](../../model-channels.md)

这些测试使用临时 SQLite、回环 HTTP 和 FakeProvider/合成管理响应，没有实际登录供应商、发送付费模型请求、操作正式 Cursor 或运行安装包。不据此声称原作者环境和所有供应商已经验收。

## 审查补修：客户端缓存的子代理选择

PR #120 的审查发现仅校验父模型和有效显式覆盖，没有检查 `selected_subagent_models`。新增失败基线证明：父模型已发布、第二个子代理模型隐藏时，请求仍被接受。当前上下文还会合并 `selected_subagent_model_details`，因此两类字段都需要校验。

补修在同一新用户轮次边界校验全部已选模型 ID；不改写上下文或历史，也不把此校验加到后台完成、恢复、压缩或子代理续跑。四项专项、100 项关联回归、workspace/all-targets Clippy、格式及补修后的桌面构建通过；初版分支/PR CI 成功，最终提交和主线 CI 全部通过，结果见结构化证据；未把旧 head 的通过记录当作补修后的完整 CI。

## 交付核验

- 最终 head `58a3fb8f32fd2910d489590824a05b2390bf9efa`；分支 CI 47310766122、PR CI 47310776340 均通过，Linux 工作区为 57 suite / 995 passed / 0 failed / 50 ignored，平台范围与本地 macOS 记录分别保存。审查线程已按补修结果解决。
- PR #120 合并 `aba9c4ff7dd745006c3b0fe15eca9fa30c8ba905`；[主线 CI](https://github.com/haohaomin/cursor-byok/actions/runs/47313192887) 第二次尝试成功。第一次仅 macOS 因 GitHub ARM 运行器容量不足、始终未分配机器而取消；只重跑该 job，没有改代码。
- [四平台发布](https://github.com/haohaomin/cursor-byok/actions/runs/47316791963)成功；v1.2.57 提交 `53925a90c06b3e1b4dcc315bcdc4d82e849d6080` 位于 main，只比已测试的合并提交多五个版本文件。
- 正常 Release，核验时为 Latest；20 项资产 SHA-256、7 份 Minisign 签名、latest.json / portable-latest.json / update.json 全部实际下载核验。中文发布说明已回读，没有运行或安装下载包。

[发布证据](../releases/2026-12-04-v1.2.57-evidence.json)。
