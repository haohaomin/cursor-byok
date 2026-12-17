# #192、#473 编辑前收到脱敏读取结果

2026-12-16，基于 `111231ca` 的隔离树。核对 [#192](https://github.com/leookun/cursor-byok/issues/192)、[#473](https://github.com/leookun/cursor-byok/issues/473) 的正文、评论和关联记录。原帖缺少实际工具回执，无法判断是否触发该问题。

## 受控复现

编辑前的普通 Read 请求收到 `redacted_read_result`。旧实现接收它作为完整原文。模拟客户端在两行文件中将第一行 old 改为 new，截获的整文件写入请求第二行仍为脱敏占位符 `[REDACTED]`。测试未写入真实文件。3.34.8 的 Agent Exec 安装包有独立的普通和脱敏协议映射。本次合成了请求和回执不匹配的情形，尚未观察到真实客户端自动发送该组合。

```text
server/src/cursor/tools/
├── codec/response.rs            # 编辑预读按回执类型决定是否可用
├── edit.rs                      # 普通回执继续检查局部读取、截断、二进制和内容
└── tool_call_result/exec/mod.rs # 编辑失败生成相应错误，普通 Read 仍可展示脱敏结果
```

脱敏预读直接结束本次工具，模型和编辑卡片都收到错误，不产生文件快照。判定只看协议类型，普通原文中的同名字样不会导致拒绝。未按文件字节数与返回文本长度进行推测。

## 验证

[写入保护](../../../server/tests/write_guard.rs)先复现再通过，覆盖 StrReplace、Write 和 EditNotebook，以及重复回执。写入保护 13 项、计划编辑 17 项、工具执行 37 项、工具展示 66 项通过。

[两种协议回放](reproductions/issue192_redacted.py)用临时 SQLite、Chat 和 Responses 模拟服务。每组模拟五次请求。两次脱敏预读均无写入请求，普通 Read 收到脱敏内容仍可展示，普通原文含同名字样时 StrReplace 正常发出一次写请求。错误状态、卡片、模型前缀、检查点和数据库一致。未操作正式客户端、模型或文件。
