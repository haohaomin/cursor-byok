# #55：本地全局规则与目录规则合并

2026-12-11，基线 `2429068c`。独立复现并修正按正文去重导致全局规则丢失，以及同批本地规则重复追加的问题；不认定这是原报告的根因。新增修复仅本地，#55 保持部分完成。

## 原报告与本轮复现

[上游 #55](https://github.com/leookun/cursor-byok/issues/55) 本轮只读核对仍 OPEN、无评论。原报告是 frontend 下的任务错误读取 backend/AGENTS.md；仓库同时有全局与两个目录的 AGENTS.md。此前协议修复已保留规则来源和作用域，Cursor 3.24.12 的前端→后端→前端三轮曾未复现原症状，见[历史记录](2026-10-14-issue55-fix.md)。

本轮查看 `merge_local_rules` 时发现它把所有客户端规则的正文视为已存在的本地全局规则，没有区分来源和适用范围：

| 输入 | 修复前 | 修复后 |
| --- | --- | --- |
| 客户端 frontend 范围规则 + 相同正文的本地全局规则 | 全局规则丢失，只剩局部规则 | 局部范围原样保留，全局规则追加 |
| 带路径、其他工作区范围、frontmatter、环境或 AgentFetched 类型的规则 + 同正文全局规则 | 全局规则丢失 | 两者各自保留 |
| 两个本地文件含相同正文（含首尾空白差异） | 两条重复规则 | 一条全局规则；再次合并仍一条 |
| 已有无元数据的同正文规则或纯文本 cloud_rule | 已有规则足够 | 沿用去重 |

三个新增单元测试在修改生产代码前为 **6 通过 / 3 失败**：前两项期望 1 条全局规则而实际为 0，第三项期望 1 条而实际为 2。修复后专项 **9 通过 / 0 失败**。初次夹具把 `cloud_rule` 写成数组造成编译错误，改为实际的 `Option<String>` 后才取得上述基线；该编译错误不算生产故障。

## 改动与执行路径

```text
server/
├── src/cursor/compile/context.rs          # 合并本地规则；按正文和元数据区分语义
├── src/cursor/compile/rule_scope_tests.rs # 新增三项作用域、去重和历史回归
└── tests/local_rules_context.rs           # Transport 到模型请求的规则集成验证

客户端请求中的规则 + 本地 RuleStore 的 md 规则
  → merge_local_rules（只有无元数据的同正文规则可替代本地全局规则）
  → 请求上下文编译 → 内容变化则追加 request-context 消息
  → 模型请求（FakeProvider 捕获）；旧历史不改写
  → 检查点编码/解码保留上下文
```

没有移动模块、改变数据库结构或添加配置。新增本地规则后立即更新去重集合，避免同批重复。判断无元数据使用当前 `CursorRule` 的默认值比较，不逐个遗漏字段。

单元测试验证新增上下文后原模型历史仍为完整前缀、重复合并不会追加新上下文、检查点往返保持结构一致。集成测试使用生产 Transport、临时 SQLite 和 FakeProvider，同时保留带 backend 路径/范围的客户端规则以及一份全局规则；两个同正文的本地文件只产生一份全局规则。

## 验证

| 套件 | 通过 | 失败 | 忽略 |
| --- | ---: | ---: | ---: |
| lib（含规则专项 9 项） | 538 | 0 | 51 |
| checkpoint_recovery | 4 | 0 | 0 |
| compaction | 51 | 0 | 0 |
| local_rules_context | 2 | 0 | 0 |
| prefix_stability | 13 | 0 | 0 |
| rule_scope | 2 | 0 | 0 |
| 合计 | 610 | 0 | 51 |

上述是本轮实际结果，不计入其他轮次或已通过的专项重复次数。Clippy（lib 与 local_rules_context）、`cargo fmt --all -- --check`、`git diff --check` 均通过。

```sh
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo test --locked -p cursor-server --lib --test rule_scope --test local_rules_context --test prefix_stability --test checkpoint_recovery --test compaction
SDKROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk cargo clippy --locked -p cursor-server --lib --test local_rules_context -- -D warnings
cargo fmt --all -- --check
```

项目技能列出的旧 `runtime_modes` 测试目标在当前仓库不存在，调用返回缺失目标；当前模式模板/工具集合检查位于已通过的 `prefix_stability` 中，不将缺失目标记为通过。

## 状态与边界

- 本轮只证明规则合并、模型请求构造和历史稳定性；FakeProvider 不证明真实模型会遵循规则。
- 未重新操作真实 Cursor 的前后端任务、子代理或多工作区 UI。保留其他工作区元数据的夹具不代表完整多工作区验收。
- 原报告“误读另一目录规则”仍未复现；本轮“局部规则挤掉同正文全局规则”是另一个独立缺口。
- 主表重新逐行统计为 100 行、100 个唯一 Issue：13 已完成、49 部分完成、38 未完成；补充表另有 6 项。#55 仍为 B / 部分完成。
- 未推送、触发 GitHub Actions 或发布；未操作安装版应用及其数据。
