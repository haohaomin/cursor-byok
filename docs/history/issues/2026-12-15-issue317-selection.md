# #317 获取模型后保存并发布到 Cursor

[原帖](https://github.com/leookun/cursor-byok/issues/317)仍开放。两条评论分别提到刷新无变化和需要在 Cursor 配置下添加模型。时间线未见关联 PR。原帖没有同次目录或出站记录。工作树基线 `111231ca`。在[目录超时修复](2026-12-12-issue317-catalog-route.md)之外，复现了当前管理端单个添加模型的两个问题。

## 浏览器复现和修复

使用临时 HOME、独立服务和 SQLite。回环模拟服务只列出 `deepseek-chat`。测试浏览器只将管理端的 CA 状态模拟为就绪，未安装证书。渠道通过真实管理 API 创建。

| 操作 | 修改前 | 修改后 |
| --- | --- | --- |
| 逐字键入 deepseek-chat | 显示名称停在 d | 预览完整 ID，保存时使用完整 ID |
| 从已发现列表选择并保存，未填备注 | 提示名称和备注不能为空，弹窗未关闭，未保存 | 名称和备注均保存为 deepseek-chat |
| 在选择模型前手填名称和备注 | 需保留用户输入 | 两个自定义值都保留 |
| 点击第一个目录选项后批量添加 | 首个选项填入显示名，可能沿用到其他模型 | 空白字段分别取每个模型自己的 ID |

```text
apps/desktop/src/features/models/
├── CursorModelEditor.tsx   # 只修改模型 ID，在空白名称和备注处预览当前 ID
└── CursorSettingsPage.tsx  # 单个和批量共用保存校验，去除首尾空白后补齐字段
```

[浏览器回归](../../../apps/desktop/tests/browser/model-discovery.check.js)修改前等待保存弹窗关闭超时。修改后七组通过，含切换地址、密钥、关闭重开时迟到响应处理。真实管理端复测中，获取和选择后 API 模型列表均为零条，保存后有一条，名称和备注均完整，刷新后渠道仍显示此模型。前端 33 项测试、两组类型检查、Vite 和 Tauri debug 构建通过。校验消息同步四种语言。

## 从目录到模型请求

[服务回放](reproductions/issue317_selection.py)在 Chat 和 Responses 下各运行一次，模拟服务接收 HTTP。每组通过管理端创建渠道，依次核对 AvailableModels 和两个 GetUsableModels 入口。

1. 创建渠道、获取模型时，只能看到独立对照模型。获取上游目录没有触发推理，也没有新建本地模型。
2. 添加后，全部发布时两条模型各出现一次。不发布时三个目录查询均成功且均无这两条模型。
3. 选择该渠道并重启，目录只返回渠道中的模型。使用目录返回的 ID，分别通过 BidiAppend 与 RunSSE 的 requested_model 和双向 Run 的 model_details 发送消息。两次均收到完整回复，出站的模型名都为 deepseek-chat。

本地修复未发布。未连接真实 DeepSeek 服务，也未在原作者 Cursor 中复现，不能断定原帖卡在相同步骤。
