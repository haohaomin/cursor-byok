# Issue #444：摘要运行期间的实时输入

日期：2026-12-11，生产逻辑基线 `79e53098`。本轮四项新增回归均通过，没有复现新的生产缺陷。修正了前轮报告把“压缩开始前的新上下文”写成“摘要期间的新上下文”的不准确描述。

## 时序与归属

```text
server/tests/compaction/live_input.rs    # 四种摘要期间输入的受控场景
server/src/run/engine/compaction.rs      # 暂存输入、重试摘要和提交替换历史
server/src/run/messages.rs              # 上下文/用户事件持久化、去重和交付确认
```

同一个 Run 内，先用一条新上下文中断普通模型调用；随后供应商返回上下文超限，触发摘要。只有第三个模型请求（摘要）已开始，夹具才提交第二批上下文和用户事件。摘要由显式 gate 控制，测试不依赖睡眠猜测。

```text
普通调用 → 新输入 before → 上下文超限 → 摘要请求挂起
  → 新输入 during
      ├─ InsertMessages：等待摘要完成
      └─ BreakMessages：取消当前摘要调用，重试同一份摘要源
  → 摘要成功：提交压缩历史，再追加 during
  → 摘要失败：保留原历史，仍追加 during
  → 持久化与检查点屏障完成 → Applied 确认
  → 重新连接 SQLite → 同一完整历史
```

这里没有切换连接或创建替代 Run。两个上下文的边界也不同：压缩提交时只保留开始前最新的上下文；随后到达的 during 属于新的追加事件，因此允许在历史尾部再出现一个更新的上下文，不应为追求“始终仅一个上下文”而修改已提交前缀。

## 新增断言

| 摘要期间输入 | 摘要结果 | 验证 |
| --- | --- | --- |
| 普通插入 | 成功 | Applied；上下文紧邻用户事件、各一次；后续模型请求含新输入 |
| 中断插入 | 成功 | 同上；旧摘要调用已取消，重试源逐项相同 |
| 普通插入 | 失败 | Applied；原上下文与历史仍在，没有提交摘要替换；失败原因保持 summary unavailable |
| 中断插入 | 失败 | 同上；摘要重试源相同，已接收输入未被失败吞掉 |

四项均断言精确模型请求次数、一次输入提交事件、最新上下文顺序，以及重新连接同一临时 SQLite 数据库后历史完全相等。FakeProvider 返回固定摘要；本轮不测试摘要内容质量，也不覆盖真实 Cursor UI、Grok/grok2api、断线或取消。

## 验证与状态

命令使用 `SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`，Cargo 附加 `--config 'profile.dev.package.sqlx-macros.strip="none"'`。

```sh
cargo test --locked -p cursor-server --test compaction live_input
cargo test --locked -p cursor-server --test compaction --test interrupt
cargo clippy --locked -p cursor-server --test compaction --test interrupt -- -D warnings
cargo fmt --all -- --check
```

压缩套件 56 项、中断套件 24 项，共 80 项通过，0 失败；补强完整历史前缀断言后，四项新增回归再次通过，Clippy 与格式检查通过。日志汇总见机器记录（原始材料仅本地保留）。没有修改生产行为；只增加测试并修正生产代码注释及文档的时序表述。

只读核对上游 #444 仍 OPEN、无评论，最后更新 2026-09-12；原文为 grok2api 接入 Grok Free 后压缩导致遗忘、循环执行任务。上述回归验证当前服务端消息保留边界，不能证明原作者供应商问题解决，#444 保持部分完成。未推送、触发 Actions 或发布，未操作安装版应用及其数据。
