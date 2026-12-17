# 编辑之前的读取回执缺行

2026-12-17，隔离树基线 `111231ca`。关联 [#192](https://github.com/leookun/cursor-byok/issues/192)、[#473](https://github.com/leookun/cursor-byok/issues/473) 和 [#296](https://github.com/leookun/cursor-byok/issues/296) 的文件基线。

## 结果

回执声称共有四行，却只返回一行或空文本。客户端两个标志 `range_applied` 和 `truncated` 均为假。修复前两个协议各有三次错误的整文件写入请求。模拟客户端只记录请求，没有执行这些写入。

| 工具 | 受控输入 | 修复后 |
| --- | --- | --- |
| StrReplace | 只有包含目标的第一行 | 拒绝编辑，不生成写入 |
| Write | 现存文件读成空字符串 | 拒绝覆盖 |
| EditNotebook | 一行仍能解析的 Notebook JSON | 拒绝覆盖 |
| Read | 只有第一行 | 模型和卡片均收到错误，提示指定较小范围 |
| StrReplace 对照 | LF、CRLF、单独 CR 或未提供行数 | 四次均只替换目标，沿用原有换行规则 |

```text
server/src/cursor/tools/
├── text.rs                       # 检查可用行数，CRLF 计一次，允许最后一个空行
├── edit.rs                       # 预读缺行时结束编辑，不派发写入
└── tool_call_result/exec/read.rs # 普通读取缺行时生成一致的工具和卡片错误
```

这里只检查能从文本判断的行数不足。没有用文件字节数推断字符数，不因客户端省略行数或不统计末尾空行就拒绝。单行内部内容缺失、相同总行数下内容不同仍无法通过此检查发现。已明确截断及脱敏预读仍走各自的保护路径。

## 验证

- [写入保护测试](../../../server/tests/write_guard.rs)新增三项，两项先失败，一项正常输入对照通过。修复后 16 项全过。
- [Chat 与 Responses 复现](reproductions/issue192_partial.py)各执行八次，核对模型前缀、SQLite 工具历史、请求次序及实际写入参数。前四次均呈现错误，后四次正确派发。另复跑[客户端限制](reproductions/issue473_output.py)和[行尾及文件审阅](reproductions/issue296_endings.py)通过。
- 工作区 64 个 Rust 目标共 1,596 项通过，格式及严格 Clippy 通过。

原帖未提供对应的 Read 回执，无法判定模型绕用脚本、声称工具不可用或原生编辑历史缺失的原因。本次没有操作真实客户端、供应商或用户文件，不改变上游 #354、#513 的采用范围。
