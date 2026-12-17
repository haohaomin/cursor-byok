# #346、#118、#311 从父 Task 到子模型 HTTP 请求

2026-12-15，分支 `codex/issue318-status`，基线 `111231ca`。重新核对 [#346](https://github.com/leookun/cursor-byok/issues/346)、[#118](https://github.com/leookun/cursor-byok/issues/118) 和 [#311](https://github.com/leookun/cursor-byok/issues/311)。三项仍开放，没有评论或关联 PR。前两项无正文，无法确认用户所说的 Fast 指模型名还是服务档位。

[参数派发](2026-12-14-issue346-subagent-parameters.md)和[按价选择](2026-12-14-issue311-explore.md)在本次 20 组联合验证中均符合预期。保留部分完成。没有改动生产逻辑。

## 边界

```text
临时 SQLite → 开发服务 AvailableModels → 3.34.8 Glass 生成候选和 Explore 设置
  → 父连接 Run → 回环模型发出 Task → 开发服务产生 SubagentArgs
    → Glass 按实际派发的 ID 和参数生成 RequestedModel
      → 带父请求和工具 ID 的独立子连接 Run → 记录发往模型的 HTTP 请求
    ← 子连接返回文本 → 模拟客户端回传 SubagentResult
  → 父连接继续 → 再次核对父模型、档位和历史前缀 → 核对两条 Run 和工具记录
```

[回环脚本](reproductions/issue346_handoff.py)驱动真实开发服务和两个连接。[工作台脚本](reproductions/issue337_effort.mjs)校验本地安装包哈希后，隔离执行模型候选过滤、Explore 设置提交、派发转换、选项解析和请求模型构造函数。使用临时偏好、空白新会话和普通模式，关闭实验性覆盖。客户端连接、参数与 Protobuf 之间的字段映射、父任务回包由脚本完成。模型端由本地 HTTP 服务模拟。

## 结果

父请求使用 XHigh 和 Fast，反向测试单独关闭父 Fast。子模型展示名含 Fast。每种情况均检查 Chat 和 Responses 的实际模型名、推理档位和 `service_tier`。关闭 Fast 时必须省略该字段。

| 条件 | 两种协议下的子请求 |
| --- | --- |
| 明确指定搜索模型 | 搜索模型，Max，关闭 Fast |
| 与父任务同模型，角色设置不同 | 父模型，Medium，关闭 Fast |
| 父任务关闭 Fast，角色开启 Fast | 搜索模型，Medium，开启 Fast |
| 指定继承 | 父模型，XHigh，开启 Fast |
| 启用比价，另有更便宜的渠道外候选 | 选同渠道搜索模型，Low，关闭 Fast |
| 隐藏同渠道低价候选 | 沿用父模型和父参数 |
| 关闭比价 | 沿用父模型和父参数 |
| Task 明确指定另一候选 | 另一候选，High，关闭 Fast |
| 普通子任务，另设 Explore 模型 | 沿用父模型和父参数 |
| 指定模型组 | 派发组 ID，实际命中首选搜索模型，Low，关闭 Fast |

最终 20 组共 60 次模型请求，40 条运行记录完成，20 条 Task 成功。每组从准备输入到父任务返回约 4.9–9.4 秒，含脚本和编解码时间。旧的简化解析 10 组、Glass 和 Desktop 目录解析各 288 组复跑通过。Desktop 未参与这 20 组父子连接验证。

```sh
cargo build --locked --offline -p cursor-server --bin cursor-server
node docs/history/issues/reproductions/issue337_effort.mjs
python3 -B docs/history/issues/reproductions/issue346_catalog.py
python3 -B docs/history/issues/reproductions/issue346_handoff.py
```

需要本地 Cursor 3.34.8 和 protoc。开发服务 SHA-256 为 `c8f417670e311e62ed7e4d4971a16e1e4ef898136d34b5f42e6b2942b9d15535`。本机日志为 `target/dec15-review/handoff-final.log`。未启动真实 Cursor 窗口，未使用真实账号，原生卡片、实际调度和账单仍待验证。
