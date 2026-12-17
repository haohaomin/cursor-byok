# #104 多根工作区里的文件、目录和终端附件

2026-12-14，开发分支 `codex/issue318-status`，基线 `111231ca`。两个行为测试在修复前均失败，开发版已修复。[上游 #104](https://github.com/leookun/cursor-byok/issues/104)仍开放，正文只提到多项目工作区。这里验证用户在当前消息中指定的附件，原生 Set up workspace 流程和远程访问仍待验，保留部分完成。

## 复现和修复

| 输入 | 修复前模型收到 | 修复后模型收到 |
| --- | --- | --- |
| 两份同名同内容的 `src/index.ts`，分别给出不同的相对路径 | 两个完全相同的文件块 | 各自的 `path` 和 `relative_path` |
| 完整终端附件同时给出标题和路径 | 标题与正文 | 标题、路径与正文 |
| 正在生成时追加后端目录树和只含路径的前端目录 | 两个目录均缺失 | 后端目录含 `api/handler.ts`，前端保留路径，没有推断文件 |

```text
server/src/cursor/compile/
├── break_messages.rs  # 既有入口，把首次请求、追问及用户注入编译为当轮运行时消息
├── context.rs         # 保留客户端给出的文件相对路径和终端路径，按顺序附上目录
└── folder.rs          # 只格式化已附带的目录树，处理截断、转义、排序及跨平台路径
server/tests/user_hook_context/
└── selections.rs      # 多根工作区、重传、重开 SQLite、恢复历史和后续消息隔离
```

客户端 SelectedContext → 当轮消息 → 持久化与检查点 → 供应商请求。未改动系统提示、工具权限、工作区根列表或数据库结构。目录名称及同级文件按名称排序。未展开的目录标注省略，已有统计按文件数降序、扩展名升序列出前三项。目录清单每份最多 10,000 UTF-8 字节，超长时先折叠子目录，再按完整行截断并标记省略。根目录路径单独保留。服务端不会遍历本机文件、读取目录内文件正文或展开终端命令元数据。

## 验证

本轮 Rust 工作区离线测试按目标和测试名逐项对照。上轮 1,348 项均保留，加上四项附件回归，共 64 个目标、1,352 项通过，零失败、零忽略。下列 Rust 测试已计入总数。全工作区 Clippy 严格检查和格式检查通过。

- 两项集成回归使用临时 SQLite 和模拟供应商。运行中追问换序号重传，随后重开数据库并恢复检查点。三次请求的系统提示相同，前一次完整历史是后一次的精确前缀，目录只进入指定用户消息，工作区上下文总计一份。
- 两项目录单测覆盖 Windows 分隔符、特殊字符、未展开目录、扩展名统计、消息重新编码、多字节文件名和大目录折叠。
- 独立开发服务经本机 BidiAppend、RunSSE 调用模拟 OpenAI Chat。乱序补齐和已结束消息重传两组各有两次模型调用。直接检查 HTTP 请求，文件相对路径、目录、代码行列及适用的终端路径各出现一次，首轮请求消息完整保留。两个临时监听端口已关闭。
- [Cursor Agent Host 对照脚本](reproductions/issue104_attachments.mjs)固定 Cursor 3.34.8 文件哈希，隔离执行目录格式化函数和附件分支。四组验证嵌套目录、无树、Windows 路径及大目录，另检查终端路径传给格式化函数。REA CLI 6.9.0 解析两个片段，零解析错误，证据 `ev_d770a98ec9000899a48aa3bffba59501646d999a7bd6f47a19ee806c356f28e8`。这些片段不能证明客户端在每次选择时都会填充字段。

本地实现对仅路径的目录仍提供路径，原生片段跳过无树附件。原生目录折叠阈值按 JavaScript 字符串长度计算，开发版按 UTF-8 字节限制输出。未连接真实供应商或访问正式数据库。

```sh
cargo test --offline --locked -p cursor-server --lib compile::context::folder
cargo test --offline --locked -p cursor-server --test user_hook_context selections::attachments_
node docs/history/issues/reproductions/issue104_attachments.mjs
```
