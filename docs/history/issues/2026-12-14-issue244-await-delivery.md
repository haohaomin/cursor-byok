# #244、#300 的 Await 回包和超时

2026-12-14，工作树 `codex/issue318-status`，基线 `111231ca`。在[后台通知](2026-12-14-issue244-notification-threads.md)和[终端文件解析](2026-12-14-issue300-await.md)之后，复现了客户端抛错或不回包导致的等待问题。两个 Issue 仍为部分完成。

## 五条失败基线

| 场景 | 修复前 | 开发版 |
| --- | --- | --- |
| 子代理状态查询收到 Throw | 收到 0 张 Await 完成卡片 | 返回一张带原错误的 Await 卡片 |
| 收到完成状态，补读记录时收到 Throw | 收到 0 张 Await 完成卡片 | 保留完成状态和路径，长度为 0 |
| 状态查询一直没有回包 | 测试推进到截止时间后仍收不到结果 | 返回观察超时错误，不推断任务状态 |
| 补读记录一直没有回包 | 已经拿到的运行中状态无法交付 | 保留状态和路径，清理读取请求 |
| 记录只含截断标记和文件元数据 | 已知 123456 字节，报告为 0 | 优先使用正的文件大小，范围与 blob 回包同样适用 |

原来 Throw 会直接生成通用 MCP 工具错误，跳过等待者，导致通用结果与等待者争用同一工具调用。正常回包和关闭流原本由等待者接管。未收到任何回包时，等待者只等待单次响应通道，连接保持期间没有独立的截止时间。

```text
server/src/cursor/
├── conversation/runtime.rs       # 请求上下文先处理自己的控制消息，其他交给对应工具
└── tools/
    ├── codec/response.rs         # Throw 与 StreamClose 根据执行阶段交付一次结果
    └── await_task/
        ├── mod.rs                # 保存执行编号和截止时间，超时撤销该次观察
        ├── shell.rs              # 逐次读取完整终端文件，检查退出信息与匹配条件
        └── output.rs             # 已有子代理状态独立于补读结果
```

```text
模型 Await → 父 Run 注册等待者
  ├── 无任务 ID → 按指定时长计时
  ├── 数字 ID → 每次 Read 最多等 30 秒 → 核对完整文件
  └── 子代理 ID → 等待指定时长加 30 秒
         ├── 未获得状态 → 工具错误
         └── 已获得状态 → 若有路径，额外 Read 最多再等 30 秒
                  ├── 读到正数 file_size → 使用文件大小
                  ├── 只有正文 → 使用返回文本的 UTF-16 长度
                  └── 读失败、超时或缺少内容 → 长度 0
      → 当前调用只交付一次 → 卡片与 SQLite → 父 Run 续答
```

30 秒是本维护版本给单次客户端往返设置的上限，来自本次工程选择。它独立于模型指定的观察时长。零等待仍发起一次真实检查。客户端慢于上限时，状态查询可能报错，补读可能缺少长度。服务端按单调时钟从注册请求起计时，未发出的过期请求会在出队时跳过。撤销观察不会向后台进程或子代理发送停止指令。迟到回包按唯一执行编号丢弃。相同模型调用 ID 再次使用时也不能消费上一轮回复。

Shell 仍拒绝用截断或范围正文判定退出。已经收到 Shell 退出事件后再收到 Throw，保留退出结果和钩子上下文。索引采集的异常也会通过原执行者关闭辅助卡片。未修改数据库结构。

## 对照

[原生方法脚本](reproductions/issue244_await.mjs)在 Node 隔离环境中执行 Cursor 3.34.8 Agent Host 的长度转换、读取、可选读取和两种状态映射。安装包 `9972.js` 的 SHA-256 为 `5407daeec865846a5b4b63194093071b2b23ee68023e03663b01a9747593dd5c`。REA 分析四段，解析失败为零，证据 `ev_177677e98c8446e1d15c3a4bad2b65cc9d0d9e34c179e63007e99d9c0e46718f`。两种状态各六组通过。即使客户端返回别名，卡片沿用请求中的任务 ID。模拟了执行器和消息构造器，未运行完整 Agent Host。

[回环脚本](reproductions/issue244_await.py)通过[共用服务](reproductions/cursor_loopback.py)运行本机二进制、Connect、临时 SQLite 和模拟模型。首先单独检查五种输入，两种协议均为五张卡片、五条工具结果、六次模型请求、一次运行。模型收到的结果逐条匹配数据库，连续请求保留历史前缀。按脚本收到读取或查询请求至解码卡片计，Chat 两次漏回包分别为 30.045 秒和 29.988 秒，Responses 为 29.994 秒和 29.986 秒。抽取共用脚本后，[读取回归](reproductions/issue473_output.py)的两种协议各四次调用均通过。准备脚本时漏导入 JSON、查询使用了旧列名，两次夹具错误已修正，均未计入服务故障。

随后在第四次调用等待补读时，另一条连接向同一父会话投递该子代理的完成通知。两种协议各追加一次通知，下一次模型请求均只包含一份标记，仍为一条 Run、六次模型请求、五份存储结果。补读分别等待了 30.002 秒和 30.011 秒。通知没有打断等待，也没有产生重复续答。当前脚本包含这项并发对照。

[等待单测](../../../server/src/cursor/tools/await_task/tests.rs)使用 Tokio 测试时钟验证超时，另有[传输测试](../../../server/tests/await_tools.rs)验收卡片、历史与用户中断。等待、索引、钩子和工具轮次定向 73 项通过，其中 6 项各复跑五次。全工作区 64 个目标共 1,394 项通过，0 失败，0 忽略。按目标与用例名保留上轮全部 1,387 项，新增 7 项。严格 Clippy 通过。

## 复跑

```sh
cargo test --locked --offline -p cursor-server --lib -- --include-ignored cursor::tools::await_task::tests:: cursor::tools::semble::tests::
cargo test --locked --offline -p cursor-server --test await_tools --test hook_context --test tool_round -- --include-ignored
cargo build --locked --offline -p cursor-server --bin cursor-server
node docs/history/issues/reproductions/issue244_await.mjs
python3 -B docs/history/issues/reproductions/issue473_output.py
python3 -B docs/history/issues/reproductions/issue244_await.py
```

需要本地模型缓存和 protoc。若 protoc 不在 PATH，可设置 PROTOC 和 PROTOC_INCLUDE。未验证原生界面、远端网络、真实供应商、完整项目编排或 20 分钟 Shell 审批。不能据此确认原帖的界面延迟根因。
