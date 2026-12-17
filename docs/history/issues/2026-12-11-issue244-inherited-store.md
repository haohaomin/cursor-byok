# #244：父代理存储继承信息丢失

日期：2026-12-11；基线：`1002d75e`。已用独立 protobuf 字段编码复现 BYOK 丢失客户端提交的继承路径，并补齐解码及模型上下文投影。#244 保持部分完成，本轮补丁尚未推送或发布。

## 原生契约与失败基线

本机 Cursor 为 3.33.38。只读检查安装包确认：

- `MountedAgentStore` 字段 5 是 `optional string inherited_from_path`。
- 原生提示函数 `ffe` 将 self 存储的此字段解释为指向父代理存储的符号链接；模型应知道共享关系，不能把它当成独立副本。
- 此信息属于客户端已挂载环境，不是 Task 的创建参数，也不意味着服务端可以挂载或读取该路径。

REA CLI 完成了包清点，但 `dist/main.js` 静态分析超过单 worker 1024 MiB 堆上限；本次字段和提示结论来自另外标明的 Python 原文定位。没有把不完整 REA 图当作完整调用链证据。使用已有 Node 24.22.3 运行 CLI，没有修复 MCP 注册、改动安装包或应用数据。文件摘要、定位与原文证据（原始材料仅本地保留）。

新增失败用例独立编码字段 5，再交给仓库的 `MountedAgentStore` 解码。基线为 **0 通过、1 失败**：上下文中保留 `/remote/self` 与 `read_only=true`，却没有 `/remote/parent-a` 的继承属性。

## 修改路径

```text
protocols/cursor/                       # 客户端 wire 契约
├── agent_v1.proto                     # 活跃生成类型：补字段 5
└── aiserver_v1.proto                  # 同名协议快照：同步字段声明
server/src/cursor/compile/              # 请求环境转为稳定模型上下文
├── agent_stores.rs                    # 保留并转义继承路径；解释共享语义
└── agent_store_tests.rs               # 独立 wire 输入及前缀/去重/转义回归
server/tests/compaction/                # 真实传输、临时 SQLite 与确定性模型夹具
└── agent_stores.rs                    # 继承变化、恢复和压缩保留
```

```text
Cursor 已挂载环境中的字段 5
→ protobuf 解码 → request-context:* 追加消息
→ 模型请求 / SQLite / 客户端检查点
→ 新连接恢复；压缩时仅保留最新上下文
```

继承路径是客户端路径，只做 XML 转义，不在 BYOK 主机上解析、访问或改写。客户端未提供该字段时，原有挂载上下文文本保持不变。上下文变化追加新事件，不改稳定系统提示或已提交的历史。

## 验证

定向挂载测试 **8 项通过**（6 项单元 + 2 项传输/压缩）。覆盖独立 wire 字段、继承 A→B→A、相同上下文去重、继承字段移除、只读切换、全部卸载、检查点往返、注册表重建后的恢复、提示与历史前缀不变、XML 转义及压缩后最新继承信息保留。

扩展回归 **588 项通过、0 失败、51 忽略**：服务端单元 516、checkpoint_recovery 4、compaction 50、cursor_prompt_overrides 5、prefix_stability 13。挂载专项已包含在此结果中，不重复计数。执行命令：

```sh
cargo test --locked -p cursor-server --lib --test cursor_prompt_overrides --test prefix_stability --test checkpoint_recovery --test compaction --config 'profile.dev.package.sqlx-macros.strip="none"'
cargo clippy --locked -p cursor-server --lib --tests --config 'profile.dev.package.sqlx-macros.strip="none"' -- -D warnings
cargo fmt --all -- --check
git diff --check
```

以上检查均通过。项目技能示例中的 `runtime_modes` 测试目标在当前目录不存在，实际模式渲染断言由 `prefix_stability` 覆盖，另运行现有 `cursor_prompt_overrides`。未重复桌面构建及无关工作区套件；没有将前轮全量工作区结果计为本轮验收。

## 边界

客户端请求为合成消息，模型为 FakeProvider，存储为临时 SQLite；未执行真实 Cursor 挂载、符号链接或共享文件访问，也未验证真实模型会如何使用该信息。动态挂载、权限/冲突屏障、云端跨代理通信和完整项目编排仍未完成。不能把元数据保留等同于共享存储功能全部验收。

清单主表仍为 100 项：13 已完成、46 部分完成、41 未完成；另有 6 项补充记录。未推送、触发 GitHub Actions 或发布。
