# 本机 Agent 管理应用

应用 API 让本机 Agent 通过 HTTP 读取和修改 Cursor BYOK 的模型、插件、调用记录与设置。入口默认关闭，地址为当前服务的 `/byok/app/v1`。当前实现与发布进度见 [PR #491 记录](history/pull-requests/2026-12-03-pr491-app-api.md)。

## 开启与调用

1. 打开「系统设置 → 应用 API」，开启接口。
2. 按需开启「要求密钥验证」，选择 `Authorization: Bearer` 或 `X-Api-Key`。
3. 输入或生成新密钥，**保存前复制密钥**；保存后只保留“已设置”的状态，不再显示密钥正文。
4. 保存后，将卡片中的基础地址和所选请求头交给本机 Agent。

例如基础地址为 `http://127.0.0.1:54322/byok/app/v1` 时：

```http
GET /byok/app/v1/models HTTP/1.1
Host: 127.0.0.1:54322
Authorization: Bearer YOUR_APP_API_KEY
```

选择 `X-Api-Key` 时，把最后一行换成 `X-Api-Key: YOUR_APP_API_KEY`。只接受当前选择的验证方式；模型服务商密钥和外部模型 API 密钥不能代替应用 API 密钥。未要求验证时可省略请求头。

基础地址使用当前窗口连接的实际服务端口。设置新端口后，地址会在应用重启并连接新服务后变化。

## 可用路径

路径相对基础地址，使用与桌面管理页面相同的请求和响应格式。

| 路径示例 | 方法 | 用途 |
| --- | --- | --- |
| `/models` | GET / POST | 查询模型 / 添加模型（请求体含 `models` 数组） |
| `/models/{model_hash}` | PUT / DELETE | 更新 / 删除模型；更新可能返回新的 hash，后续操作使用返回值 |
| `/models/discover` | POST | 查询供应商模型目录 |
| `/channels` | GET | 查询渠道及成员列表。删除前核对目标渠道的 `id` 和 `model_hashes`。 |
| `/channels/{id}` | DELETE | 请求体必须包含确认过的全部成员，例如 `{"model_hashes":["hash-a","hash-b"]}`。空渠道传 `{"model_hashes":[]}`。 |
| `/llm-calls?limit=20` | GET | 查询调用记录 |
| `/plugins` | GET | 查询插件 |
| `/plugins/{id}/resources/...` | 对应管理方法 | 资源管理；可能触发供应商请求 |
| `/settings/app-api` | GET / PUT | 查询 / 修改本接口设置 |
| `/settings/compaction` | GET / PATCH | 查询 / 修改压缩配置 |
| `/settings/desktop` | GET / PATCH | 查询桌面配置 / 仅保存编辑的启动与 Dock 偏好 |
| `/settings/compaction/prompt-files` | GET | 开发版返回本机提示词目录 `directory` 和文件名数组 `files` |
| `/harness/cursor/status` | GET | 查询 Cursor 接入状态 |

删除渠道时，服务端在同一个事务内核对并删除成员。缺少 `model_hashes` 或传入 `null` 会被拒绝，空数组只适用于空渠道。成员顺序可以变化。若成员增减、被替换或请求中有重复 ID，接口返回 `409 channel_members_changed`，保留渠道、模型和发布选择。请重新调用 `GET /channels`，让用户核对新列表后再提交删除请求，勿自动重试。

调用详情中的“查询 Cursor 本地历史”只在本机管理界面提供，App API 不开放此能力。用户主动查询时按请求 ID 只读查找缺失内容，已有记录始终优先。若同一请求有多次调用或无法核实回复所属的用户消息，则不展示推测的回复。

完整路由见 [管理接口实现](../server/src/control/mod.rs)。该入口不包含桌面专用 IPC 或窗口操作。自定义插件安装仍须通过原生目录选择取得安装授权，应用 API 密钥不能替代该授权。

v1.2.45 起提供模型组 `/aliases`（GET/POST）、`/aliases/{id}`（PUT/DELETE）、`/aliases/order`（PUT，`ids` 数组）、`/aliases/settings`（GET/PUT/PATCH）和 `/aliases/metrics`（GET）。创建/更新体为 `display_name`、`description`、`enabled`、`sticky`、`return_mode` 和有序 `targets`；成员含稳定 `id`、`enabled` 与 `source`（`{"type":"api","model_hash":"..."}` 或 `{"type":"plugin","model_id":"..."}`）。创建成员时省略 `id`，更新时保留返回的值。行为与统计口径见 [模型组说明](model-groups.md)。

### 模型组计时设置

`PATCH /aliases/settings` 只保存请求中指定的字段，例如 `{"connect_timeout_seconds":18}`。支持 `rate_limit_seconds`、`transient_seconds`、`authorization_seconds`、`connect_timeout_seconds` 和 `first_token_timeout_seconds`，值须为符合[模型组设置范围](model-groups.md)的整数。不接受 `null` 或未知字段。先验证合并后的整组设置，再一次写入并返回整组；空对象不写入。原有 PUT 仍替换整组，省略的字段使用默认值。

## 压缩提示词文件

开发版通过 `PATCH /settings/compaction` 设置 `{"auto_compaction_prompt_file":"tasks.md"}`。传空字符串清空选择，省略字段保持原值。`null`、路径和保留设备名无效。同一请求中的任一设置校验失败时，其他设置也不会写入。

目录接口按名称最多列出 256 个可选文件名，包含目录内仍有效的已选文件，不返回内容。保存时校验名称，压缩时读取文件。手动摘要、自动压缩及模式编辑器的优先级见[文件说明](compaction-prompts.md)。打开文件夹仅限桌面端。

## 自动压缩预留空间

压缩配置的 `auto_compaction_reserve_tokens` 为整数或 `null`：`null` 表示按模型上下文的 10% 自动预留；固定值为 1–1000000 token，并另外扣除已解析的模型输出上限。PATCH 省略此字段会保留当前值，显式发送 `null` 恢复自动模式。新 Run（含 Resume）读取一次，当前 Run 的重试不受中途修改影响。固定值与输出额度占满已知窗口时，新 Run 明确报错并保留历史；可在「系统设置 → 自动压缩设置」清空预留值后重试。

## 静默启动与 Dock 偏好

`PATCH /settings/desktop` 接受 `{"silent_start":true}` 或 `{"show_dock_icon":false}`，也可同时提供两个布尔值。省略的字段保持原值；不接受 `null` 或未知字段。返回完整的已保存配置。多个客户端分别修改不同偏好时应使用 PATCH；原有 PUT 仍会替换整组配置。应用 API 只保存偏好，不执行原生窗口操作。

## 密钥与生效时机

应用 API 设置响应只返回 `enabled`、`auth_required`、`auth_method`、`has_api_key`。PUT 必须明确提供前三个字段；`api_key` 可省略以保留当前密钥，传空字符串会清除密钥，`null` 无效。开启接口且要求验证时，密钥不能为空。

密钥更新与其他设置写入一个 SQLite 事务。并发修改验证方式时，不会把旧密钥写回。每个新请求读取当前设置；关闭或轮换密钥会影响后续请求，已经通过验证的操作可能继续完成。

| 状态 | 新请求结果 |
| --- | --- |
| 默认 / 已关闭 | 403 |
| 已开启，未要求验证 | 执行对应管理操作 |
| 已开启，缺少或错误密钥 / 使用错误请求头 | 401 |
| 配置损坏或无法读取 | 500，拒绝执行 |
| 非回环监听（包括 `0.0.0.0`、`::`、局域网地址） | 403，且不转发到 Cursor 代理 |

应用 API 仅用于可信本机环境。桌面内部管理接口仍供本机应用使用，因此此密钥不是隔离其他本机进程的安全边界。应用 API 可以读写配置、访问模型及插件资料；密钥保存在本机数据库中，请妥善保管数据库和密钥。没有开放远程管理，也没有以应用密钥绕过现有的原生权限要求。
