# #470、#440 内置 Google 插件的模型测试

[#470 原图](2026-12-11-issue470-348-evidence.md)显示 Gemini 3.1 Pro 测试收到 HTTP 400 和 INVALID_ARGUMENT。[#440](https://github.com/leookun/cursor-byok/issues/440) 报告 Google 中的 Claude 无法使用。开发版已独立复现并修正选错模型、输出上限错误及项目缺失时发送固定项目名的问题。原帖缺少同次请求，无法证明两位作者遇到的根因。

```text
server/
├── src/
│   ├── control/service.rs                     # test_model 读取所选模型的输出上限
│   ├── plugin/wire.rs                         # 把当前请求的预算交给插件
│   ├── plugin/builtin.rs                      # 按清单版本更新随应用安装的模块
│   └── plugin/registry/model_catalog_tests.rs # 隔离运行同步目录和测试模型
└── plugins/build-in/antigravity-auth/
    ├── models.ts                              # 读取账号返回的模型 ID 和上限
    ├── oauth.ts                               # 允许授权完成后暂缺项目
    ├── resources.ts                           # 读取账号项目，支持查询与刷新
    └── provider.ts                            # 按选定模型发送请求，区分截断和完整结束
```

## 失败基线与修复

| 输入 | 修复前 | 开发版内置插件 0.1.14 |
| --- | --- | --- |
| 账号目录列出 `gemini-3.1-pro-high` | 发出 `gemini-pro-agent` | 原样发送目录 ID，移除其他硬编码的跨模型替换 |
| 模拟 Claude 目录上限 8192 | 发出 65536 | 使用目录与本次请求中较小的上限 |
| 宿主目录上限为 JSON null，当前请求为 128 | 第一版修正后会发出 0 | 使用 128。两者均未指定时沿用目录默认值 65536 |
| 授权时无法查询项目 | 保存固定项目名，后续沿用 | 保留授权。缺项目时先查询当前账号，成功推理后保存项目，失败不发模型请求 |
| 输出达到上限 | 报告正常结束 | 传给宿主 `length`，避免执行未完成的工具调用 |
| 已输出内容，连接在结束标志前关闭 | 补造正常结束 | 返回错误，插件不重放已输出内容 |

[Google 生成接口参考](https://aistudio.google.com/api-reference/generate-content)区分自然结束 STOP 和达到输出上限 MAX_TOKENS。此处用相同字段的模拟事件验证转换，不据此推断真实账号支持的模型、权限或限制。插件也接受明确的 `[DONE]` 结束标志。

## 隔离验证

- 使用临时 SQLite、独立 Deno 进程和内置打包模块。同步模拟目录后，通过管理端测试模型的后端方法分别调用 Gemini 和 Claude。模拟服务检查模型 ID、项目及输出上限，不匹配返回 HTTP 400。返回的两条结果分别为 `gemini-3.1-pro-high/16384` 和 `claude-opus-4-6-thinking/8192`。读取账号记录确认已保存查询所得项目，原有字段仍在。
- 首轮宿主插件 121 项通过。补充截断处理后，Google 插件 59 项通过，入口类型检查及改动文件格式检查通过。覆盖项目查询 401、403、503，目录 ID、预算、正常文本、工具输出及断流。
- 没有连接真实 Google 账号或推理服务。旧版本已保存的项目不自动改写，可在账号管理内刷新账号后重新同步模型。若仍失败，保留插件版本、模型 ID、失败阶段及脱敏错误。无需提供密钥或授权文件。

## #126 工具参数名与 Schema 关键字

在核对 [#126](https://github.com/leookun/cursor-byok/issues/126) 时发现 Google 插件将 properties 下的参数名当成 Schema 元数据。修复前，仓库自带的 AskQuestion 丢失 title。模拟 MCP 工具的 title、format、default、examples 等参数也被删除，名为 properties 的参数还导致额外生成名为 type 的参数，required 与实际声明不再一致。

转换时现只处理属性对应的子 Schema，属性名原样保留。顶层和数组元素中的嵌套声明通过，元数据仍按原规则移除。插件共 61 项通过。原帖缺少工具定义、模型及请求轨迹，尚无法确认其具体调用是否经过这个插件。
