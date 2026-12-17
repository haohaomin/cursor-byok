# Issue #45 原生 Codebase Indexing 本地接入

2026-12-14，当前工作树已为本地 BYOK 身份接入 RepositoryService 的上传、索引和查询链路，复用 Semble 的本地嵌入模型。#45 调整为部分完成。真实 Cursor 索引设置页、搜索结果展示与多根工作区仍未验收。改动尚未提交或发布。

## 当前实现

以下为相关模块的职责，协议文件为手写子集，无生成代码。

```text
server/                                      # 原生 RPC 与持久化服务
├── migrations/0019_add_repository_indexes.sql  # 上传源文、同步状态与索引快照
├── migrations/0020_add_repository_path_key_hash.sql  # 握手路径密钥哈希
├── migrations/0023_repository_wire_key.sql    # 保留原始路径，按统一写法查找和删除
├── src/api/cursor/handlers.rs                 # 注册 RepositoryService 本地入口
├── src/cursor/services/repository/            # 本地仓库同步与检索
│   ├── mod.rs                                # 按身份路由与 RPC 分发
│   ├── proto.rs                              # 原生 protobuf 字段子集
│   ├── sync.rs                               # 路径校验、Merkle 比较与上传变更
│   ├── indexing.rs                           # 按一致版本构建索引并检索
│   ├── wire.rs                               # 有界 Connect/gzip 请求解码
│   ├── tests.rs                              # 协议、路由与真实模型回归
│   ├── tests/paths.rs                        # 多种路径写法的更新、删除和搜索回归
│   └── tests/rename.rs                       # 改名、文件树校验与过期握手回归
├── src/store/repositories.rs                  # SQLite 事务、同步编号和版本条件写入
└── src/search/search_provider.rs              # 共用已管理的本地模型加载入口
crates/semble-core/src/                       # 共用本地索引引擎
├── index/builder.rs                           # 上传快照增量嵌入、复用未变化向量
└── search/engine.rs                           # 使用同版本上传源文检索并返回片段
```

```text
Cursor 本地 BYOK 身份
  → RepositoryService HTTP 入口
  → 握手 → Merkle 比较 → 文件上传/修改/删除 → 索引创建 → 同步完成
                       ↓ SQLite 事务                 ↓
                  源文 + 版本号              本地 Potion 嵌入与索引快照
                                                     ↓
  ← 原生 protobuf/Connect 搜索结果 ← 关键词与向量混合检索

官方身份或缺少本地身份 → 既有 Cursor 上游转发
```

- 仓库身份与同步编号分开。根哈希变化时开始新同步，旧编号的上传被拒绝。同根哈希、同密钥重试时，若核对文件树后无需清理旧副本，则沿用当前同步编号。路径密钥哈希变化时单独重建该仓库索引。
- 索引写入同时匹配同步编号和源文版本。上传期间的旧构建、删除后重建仓库的旧构建均不能覆盖当前索引。同步失败计数或迭代上限未清除时不会标记完成。
- 支持初始化、Merkle 子树比较、单文件/批量更新、索引创建、同步完成、删除仓库、上传限制，以及 `SearchRepositoryV2`、`SemSearch`、`SemSearchFast`。不支持的本地 RPC 显式报错，避免将上传源文隐式发往上游。
- 上传与结果保留客户端线缆路径，另用上传的明文相对路径判断文件类型、分块和建立本地索引。目录删除按路径边界匹配。搜索 glob 作用于客户端线缆路径，结果位置为 1 基行号与 UTF-16 列，结束列为排除边界。
- 模型沿用现有默认 `minishlab/potion-code-16M-v2`，256 维。没有新增任意嵌入供应商、模型选择或外部嵌入 API 配置。
- 每仓库最多 20,000 文件、16 MiB 源文，单文件最多 1,000,000 字节。HTTP 与 Connect 解压后各限 64 MiB。相对路径允许客户端生成的前导 `./` 或 `.\`，拒绝绝对路径、空段和父目录跳转。多根路径按 `./工作区名/文件` 分开建立索引，线缆路径保留客户端原有分隔符。
- 源文、明文路径和向量持久化在应用 SQLite，未增加静态加密。嵌入和检索在本机执行，首次加载模型可能经现有网络客户端下载模型资产。官方身份的请求继续沿用既有上游行为。

## 验证

定向测试覆盖单根和多根路径、POSIX/Windows 分隔符、上传、修改、删除、重开 SQLite、向量复用、模型/向量失效重建、失败同步、Merkle 路径、身份路由、事务回滚、迁移 18→19、过期写入和有界 gzip 解码。真实本地模型专项使用已校验缓存资产，未调用外部嵌入 API。

独立服务端进程使用临时 HOME、SQLite 和回环端口 38545。合成 protobuf 探针执行握手、上传、索引创建、同步完成、自然语言查询、gzip Connect 查询及删除，检查持久化模型 ID 和 256 维向量。探针不是 Cursor 客户端。日志与结果留在工作树 `target/issue45-*.log` 及 `target/issue45-runtime/probe-result.json`、`probe-native-paths-result.json`、`probe-native-windows-result.json`。

补修前完整工作区曾有 1267 项通过，后补批量上传专项另有 1 项通过。原生路径补修改变了生产代码，原生路径阶段结果见下表，目录哈希补修后的最终结果见文末，不将多轮测试重复相加。命令为 `cargo test --offline --locked --workspace --all-targets --no-fail-fast -- --include-ignored`，指定本机 Deno 2.9.6 与隔离模型缓存。

| 范围 | 验证结果 |
| --- | --- |
| 全工作区 | 原生路径补修后 64 个目标共 1271 通过、0 失败、0 忽略，见 `target/issue45-workspace-native-final.log` |
| Repository 服务专项（原生路径阶段） | 9 通过、0 失败、0 忽略，包含真实模型与 POSIX/Windows 多根路径 |
| 失败基线 | 临时恢复旧路径校验，新用例以 `invalid repository relative path` 失败 |
| 独立服务端 HTTP | POSIX 与 Windows 路径的双根上传、同步、检索、gzip Connect 和单根删除均通过 |
| Rust 构建与静态检查 | 服务端二进制构建、全工作区 all-targets Clippy `-D warnings`、格式与 diff 检查通过 |

构建使用 `RUSTFLAGS='-C strip=none'` 避开本机 SQLx 宏 dylib 的符号剥离链接错误，没有修改仓库构建配置。

## 原生客户端证据与未验收范围

本机 Cursor 3.34.8 应用资源 SHA-256 为 `a12eac4d4e4f4509d73b703e267676f8c85c1c9cf49456cf50f99dd4954e753c`。

```text
Cursor.app/Contents/Resources/app/             # 已安装客户端资源
├── extensions/cursor-retrieval/               # 原生索引扩展
│   ├── package.json                 # 索引与检索扩展声明
│   ├── dist/main.js                 # 仓库同步调用与 RPC 描述
│   └── worker/dist/main.js           # 工作线程
└── out/                             # 工作台与 Agent 代码
```

静态包确认初始化、Merkle、上传、索引创建与同步完成链路，协议字段对照 `protocols/cursor/aiserver_v1.proto`。REA 完整清单识别 4,262 个相关文件，实际只分析少数选中脚本。`cursor-retrieval/dist/main.js` 语法解析完整，语义覆盖受资源限制。Evidence 位于会话工作区 `issue45/cursor-3.34.8-selected-evidence.json`，父记录 `ev_d46b4231ddfd1b35714233ed202d5d89375e6a4adb94277980519f659f0eb86e`。未选文件和运行时行为未知，不据静态描述推断 RPC 实际触发。

本轮电脑工具未获准访问 Cursor（本机显示名 Grok Build）。没有启动测试 Cursor，也没有修改现有客户端账号、设置或工作区。独立测试配置已准备，原生界面验收等待访问授权。

多根工作区的协议回归已通过，真实客户端请求、设置页索引状态仍需验证。其他未验收项包括搜索调用与卡片展示、结果路径/行号、可选 chunking 策略以及真实多根工作区。`GetEmbeddings`、`GetNumFilesToSend`、`GetLineNumberClassifications` 等方法未实现。`GetAvailableChunkingStrategies` 返回空列表，真实客户端对空列表的处理尚未验证。不能据合成探针把 #45 标记为完成。

## 原生路径补修

继续检查安装包发现，原先合成测试使用 `encrypted/invoice.rs`，漏掉客户端实际生成的前导 `./`。临时恢复旧路径校验后，新增用例因 `invalid repository relative path` 失败，修复后通过。早先全量测试不能证明这类客户端路径可用。

从同一安装包提取 `qH`、`pz`、`Wz` 函数，在隔离 Node VM 中验证 POSIX 和 Windows 的单根、多根路径生成及加密分段。`cursor-retrieval/dist/main.js` SHA-256 为 `dbad0f36854920d4816c5cf178f568fc8011fb832b885f1d3a402560a489c1ec`。提取函数、偏移、四组输入输出和脚本保存在工作树 `target/issue45-runtime/path-contract.{cjs,json}`。此验证没有启动 Cursor，不证明界面行为。

多根索引使用工作区名作为相对路径首段。客户端内部的多根绝对路径标记在上传前转为 `.`，此前推断“多根索引需要上传绝对路径”已纠正。服务端现在接受前导点路径，索引用路径去除该前缀并统一分隔符，返回客户端的路径保留原始分隔符。目录删除和 glob 比较均按规范化分隔符处理。

新增回归覆盖同名文件分属两个工作区、Merkle 根和子目录、文件哈希命中、glob 过滤、数据库重开及删除其中一个工作区。Windows 协议用例验证结果继续使用反斜杠，未进行 Windows 客户端实机验收。

独立 HTTP 探针随后分别使用 POSIX 与 Windows 路径上传两个工作区的同名文件，真实 Potion 模型检索均返回原有分隔符。删除其中一根后，仅保留另一根结果，gzip Connect 查询也通过。服务端使用隔离 HOME 和数据库，探针结束后已停止。

## 原生同步方法与目录哈希补修

再次核对 #45 原帖，其目标是通过其他嵌入模型恢复 Codebase Indexing。当前本地 Potion 接入符合这一方向。任意供应商和模型选择属于尚未实现的扩展能力，不将它额外设为原帖完成条件。

先从安装包提取 `getAbsolutePath`、`processSyncResult` 及路径函数，在临时文件系统与独立 HTTP 服务之间执行单根、多根的新增、修改、删除流程。合成 Merkle 提供器下搜索内容正确，但服务端返回空目录哈希，客户端会进入兜底分支，重新上传未变化文件。

继续检查发现，当前客户端 `syncFile` 和删除方法发送的 `ancestorSpline` 哈希均为空。单纯持久化祖先字段无法得到有效目录哈希。随后加载安装包自带的 `@anysphere/file-service`，仅在临时目录调用原生 `MerkleClient`，对照目录顺序变化和重复内容文件。确认目录哈希为直接子节点的哈希字符串排序、保留重复项、拼接后计算 SHA-256。

服务端现在从同一份 SQLite 文件快照构建 Merkle 树，一次构建用于请求内全部子树比较。目录哈希按深度自底向上计算，返回原有线缆路径，未知文件哈希向上保持未知。没有新增数据库字段或保存客户端空祖先哈希。

```text
repository/                                # 原生同步协议
├── mod.rs                                 # 每个子树请求读取一份文件快照并构建树，232 行
├── sync.rs                                # 从文件哈希推导目录哈希与比较结果，175 行
└── tests.rs                               # 协议回归，含原生哈希向量，772 行
```

上述行数包含空行与测试，无生成代码。

失败基线包括新增 Rust 原生哈希向量回归，以及原生 Merkle 模块驱动旧服务端的删除目录场景。前者目录命中失败，后者实际多上传了未修改的 `src/invoice.rs`。日志分别为 `target/issue45-merkle-baseline.log` 和 `target/issue45-runtime/client-sync-native-baseline.log`。

修复后，提取的同步方法和原生 Merkle 模块共同驱动独立 HTTP 服务，单根、多根各执行四轮。初始上传、修改并新增/删除文件、删除目录、无变更再同步全部通过。多根中未变化的 workspaceB 不再上传，删除目录和无变更两轮均零文件上传。每轮结果路径和内容与当前夹具逐一相符，最终无变更只需一次根比较。

方法夹具、原生哈希对照及输出保存在 `target/issue45-runtime/client-sync-native.cjs`、`client-sync-native-result.json`、`native-hash-contract.cjs` 和 `native-hash-contract.json`。夹具使用实际客户端同步方法与原生哈希模块，HTTP protobuf 桥接、文件上传调度及路径加密方案仍由测试脚本提供，没有启动 Cursor 扩展宿主或界面。服务端使用隔离 HOME 和 SQLite，没有改动现有账号、设置或工作区。原生 UI 验收仍待授权。

全量首轮的图像生成错误分类用例 `image_provider_errors_remain_typed_and_sanitized` 失败，断言为错误文字未含预期分类。未改动该模块，单独复测通过，原因尚未确认。首轮保存在 `target/issue45-workspace-merkle-final.log`，单项复测为 `target/issue45-image-error-recheck.log`。完整复跑将测试并发数设为 4，单独保留结果，不覆盖失败记录。Clippy 全工作区 all-targets `-D warnings`、格式和 diff 检查通过。

目录哈希补修后的最终完整工作区复跑为 **64 个目标、1273 项通过、0 失败、0 忽略**，退出码 0。沿用上述离线命令并加 `--test-threads=4`，日志 `target/issue45-workspace-merkle-recheck.log`。默认并发首轮为 1272 通过、1 失败，不与复跑重复相加。Repository 服务测试 11 项全部通过，包含真实本地模型和两项新增 Merkle 回归。最终全目标 Clippy 日志为 `target/issue45-clippy-merkle-final.log`，二进制构建日志为 `target/issue45-build-merkle.log`。隔离服务进程已停止，测试仓库和文件记录已清空。改动未提交、推送或发布，#45 保持部分完成。


## 搜索片段范围补修

继续检查安装包 Workbench 的 `codeBlockFromRemote` 方法，确认它将返回范围直接传入文本模型 `getValueInRange`。同包文本模型以 JavaScript 字符串偏移读取，结束位置为排除边界。服务端此前把结束列固定为 1，单行搜索结果转换后成为空串，多行结果丢失末行。

本轮只修改 RepositoryService 的结果转换，保持 Semble 内部 1 基、包含末行的行号约定。返回结束行仍为片段末行，结束列改为该行 UTF-16 长度加 1。中文按一个 UTF-16 单元、emoji 按代理对计数，CRLF 不计入行内长度。没有改动数据库或协议字段。

```text
repository/                                # 原生索引协议
├── indexing.rs                            # 检索结果映射为客户端行列范围，165 行
└── tests.rs                               # 加入单行、多行、中文 emoji 与 CRLF 回归，812 行
```

行数包含空行与测试，无生成代码。

新增 Rust 回归在修复前失败，结束列实际为 1，预期为 32，日志 `target/issue45-range-baseline.log`。独立旧服务端配合提取的 `codeBlockFromRemote` 也复现单行内容被读成空串，日志 `target/issue45-runtime/search-range-native-baseline.log`。

修复后的 Repository 专项 12 项通过，包含真实 Potion 模型。隔离 HTTP 验证使用当前服务端二进制、实际客户端转换方法和夹具文本模型，三组输入均完整保留片段、路径及资源释放次数。CRLF 转换保持客户端行尾形式，比较时只规范化换行。方法来源和原生文本模型边界证据保存在 `target/issue45-runtime/search-range-native-result.json`，Workbench SHA-256 为 `73c61cde5a858c14234c845a94199acc72ebede1e5049de089a09918513106d9`。脚本为同目录 `search-range-native.cjs`。

此验证没有启动 Cursor UI 或扩展宿主。搜索 RPC 的实际客户端调用点尚未观察到，不能据转换方法验证声称已完成原生搜索验收。静态检查还确认索引扩展会先加密 glob 的路径片段，当前服务端按线缆路径过滤与这一字段方向一致，未据此推断全部 glob 语义可用。

新二进制构建、全工作区 all-targets Clippy `-D warnings`、格式与 diff 检查通过。搜索范围补修后的完整工作区以 4 线程执行，**64 个目标、1274 项通过、0 失败、0 忽略**，退出码 0。日志为 `target/issue45-workspace-range-final.log`，不与补修前的 1273 项结果重复相加。构建和 Clippy 日志分别为 `target/issue45-build-range.log` 与 `target/issue45-clippy-range-final.log`。独立 HTTP 服务已停止，隔离数据库的仓库与文件表均为零，现有账号、设置及工作区未改动。没有提交、推送或发布，#45 保持部分完成。


## 加密路径过滤续验

从同一索引扩展安装包提取 AES-256-CTR 路径加密类、路径加解密与 glob 转换函数，使用固定的夹具密钥在独立 Node VM 中执行。上传携带真实加密路径和明文源码路径，查询携带实际函数生成的加密过滤条件，经过当前服务端 HTTP 与真实 Potion 模型检索后再解密结果路径。

POSIX、Windows × 单根、多根共四组，每组覆盖精确文件、目录递归、跨目录文件名、大括号目录集合、包含加排除和无命中六种查询，共 **24 项通过**。结果路径集合逐一与预期相符，没有发现需要新增生产修改的缺口。测试覆盖本轮列出的过滤形式，未验证全部 glob 语法。

脚本和完整输入输出位于 `target/issue45-runtime/encrypted-glob-native.cjs`、`encrypted-glob-native-result.json` 及 `encrypted-glob-native.log`。结果包含提取源码偏移和安装包 SHA-256。固定密钥仅用于夹具，未读取现有客户端路径密钥。HTTP protobuf 桥接与场景调度由脚本提供，没有启动 Cursor UI 或扩展宿主，也没有观察实际搜索 RPC 的触发。

隔离服务已停止，测试仓库和文件表均为零。现有账号、设置和工作区未改动，#45 继续保持部分完成。


随后将八轮原生同步夹具的测试加密方案替换为安装包提取的实际 AES 路径加密类。单根、多根的初始上传、增量修改、目录删除和无变更同步全部通过，未变化文件零重复上传，查询结果解密后与当前夹具路径及内容一致。脚本和结果另存 `target/issue45-runtime/client-sync-aes-native.cjs`、`client-sync-aes-native-result.json` 和 `client-sync-aes-native.log`，保留此前夹具记录。此补验仍使用脚本提供的上传调度和 HTTP protobuf 桥接，未执行扩展宿主或原生 UI。隔离服务已停止，测试仓库和文件记录清空。

## 原生上传调度与状态流转续验

在前述方法夹具上，进一步直接执行安装包中的完整索引任务类 `cX`、全局 `startFastRemoteSync` / `startCodebaseFastRemoteSync` 方法，以及原生队列、信号量、状态容器和 AES 路径加密代码。目录树仍由安装包的 `MerkleClient` 构建，真实本地服务负责上传、索引、SQLite 持久化与 Potion 查询。提取片段及其位置、源文件 SHA-256、事件顺序和断言结果保存在 `target/issue45-runtime/lifecycle-native-result.json`，源文件哈希与前述 retrieval 安装包一致。

```text
真实握手响应
  ├── EMPTY ─────────> 原生 startRepoUpload
  ├── OUT_OF_SYNC ───> 原生 startSync
  │                    ├── 原生 Merkle 子树比较与信号量
  │                    └── 原生删除与上传队列
  │                              ↓
  │                    等待所有上传任务结束
  │                              ↓
  │                    局部 creating-index
  │                              ↓
  │                    EnsureIndexCreated → 本地模型与 SQLite
  │                              ↓
  │                    局部 synced / 全局 synced
  │                              ↓
  │                    FastRepoSyncComplete → 服务端检查失败计数
  └── UP_TO_DATE ─────> 不再执行上传、删除或索引创建
```

成功场景共 16 轮，覆盖单根/多根与单文件/批量模式的四种组合，每种执行初次上传、修改并新增/删除、删除目录及无变更同步。批量模式实际产生多文件上传与一次四子树请求。每轮搜索路径和内容均与夹具文件系统一致，未变化根没有重复上传，删除目录轮零上传，无变更轮没有子树请求。断言同时检查上传队列已清空后才请求创建索引，创建索引返回后才标记局部同步并上报完成，之后握手为 `UP_TO_DATE`。

另有 4 个独立故障场景，均由 API 适配边界注入，不作为真实网络故障实测。

| 注入场景 | 原生客户端结果 | 服务端下一次握手 |
| --- | --- | --- |
| 第一次上传返回可重试失败 | 原生调度重试成功，失败计数归零 | `UP_TO_DATE` |
| 上传均返回永久失败 | 全局仍为 `synced`，完成请求包含 5 个上传失败 | `OUT_OF_SYNC` |
| 创建索引抛出异常 | 局部与全局进入错误，完成状态为失败 | `OUT_OF_SYNC` |
| 首个上传响应后中止 | 返回未完成，不创建索引、不上报完成 | `OUT_OF_SYNC` |

永久上传失败时，安装版客户端的全局状态确实仍设为 `synced`。本地服务已根据非零失败计数拒绝确认同步完成，后续握手继续要求同步。此处记录客户端显示状态的风险，没有修改安装包，也没有据服务端防护宣称界面已经正确显示失败。

脚本、输出和执行日志为 `target/issue45-runtime/lifecycle-native.cjs`、`lifecycle-native-result.json`、`lifecycle-native.log`，最终 **20 轮全部通过**。该补验取代前述夹具自行提供的上传调度，仍由脚本提供 HTTP protobuf 桥接、API 适配、通知与进度收集，缓存配置查询返回无变更。编码夹具仅覆盖 UTF-8，未运行扩展宿主、界面或实际搜索 RPC 触发入口。本轮没有新增生产代码或永久 Rust 测试，完整工作区结果仍为前节的 1274 项，不将 20 轮夹具重复计入。

隔离服务已停止，38545 端口关闭，隔离 SQLite 的仓库与文件表均为零。未修改现有账号、设置或工作区，未提交、推送或发布。#45 继续保持部分完成，原生设置页和搜索展示验收仍等待此前未获准的电脑访问权限。

## 文件编码与 Merkle 哈希续验

前述调度验证仅使用 UTF-8。为核实旧编码文件是否反复要求同步，继续从同一 retrieval 安装包提取 webpack 模块表及加载器，仅加载原包的 `iconv-lite`、`jschardet` 模块和实际 `Iz` 解码函数，没有执行应用入口或扩展宿主。随后在临时目录使用原生 `MerkleClient` 对照上传哈希。

七组样例包括 UTF-8、UTF-8 BOM、UTF-16LE BOM、UTF-16BE BOM、Windows-1251、GB18030 和非法 UTF-8 字节。每组都断言客户端上传哈希等于原生文件哈希，全部通过。UTF-8 BOM 会先去除再计算哈希。旧编码通过 UTF-8 替换解码文本计算哈希，正文另行转码，因此正文的 UTF-8 SHA-256 通常不等于上传哈希。服务端当前原样保存上传哈希，这一行为经验证符合当前客户端。不能依据本组夹具推断所有编码探测都准确，GB18030 样例被识别为 GB2312，非法 UTF-8 样例被识别为 ISO-8859-2。

```text
原始文件字节
  ├── 原生 MerkleClient ──────────────────────> 文件哈希
  └── 实际 Iz 解码
        ├── hashSource → 实际 tz SHA-256 ─────> 相同文件哈希 → SQLite hash
        └── contents → 旧编码转码后的正文 ─────> SQLite content → 本地索引与搜索
```

将这七组文件加入原生调度 HTTP 夹具，单根/多根与单文件/批量的四种组合各执行四轮，共 **16 轮通过**。每轮搜索均返回与实际客户端解码一致的正文，比较仅去除片段末尾不包含的空白。其他目录修改时，七组编码文件没有重复上传，最终握手均为 `UP_TO_DATE`。脚本仍提供 HTTP protobuf 桥接和 API 适配，没有执行原生搜索触发入口或 UI。

原生编码证据保存在 `target/issue45-runtime/encoding-native.cjs`、`encoding-native-result.json` 和 `encoding-native.log`。带编码文件的调度夹具与结果为 `encoding-lifecycle-native.cjs`、`encoding-lifecycle-native-result.json`、`encoding-lifecycle-native.log`。均使用前述同一安装包 SHA-256。

新增永久回归 `transcoded_uploads_preserve_native_merkle_hashes`，固定三组原生捕获向量，验证转码正文与上传哈希独立保留，并可命中文件 Merkle 比较。`server/src/cursor/services/repository/tests.rs` 现为 868 行，含测试与空行，不含生成代码。本轮没有生产逻辑修改。

编码阶段 Repository 专项 **13 项通过、0 失败、0 忽略**，含真实 Potion 模型，日志为 `target/issue45-encoding-tests.log`。服务端 lib/tests Clippy `-D warnings`、格式与 diff 检查通过，Clippy 日志为 `target/issue45-encoding-clippy.log`。

编码阶段完整工作区使用 4 线程并包含忽略项，64 个目标共 **1275 项通过、0 失败、0 忽略**，退出码 0，日志为 `target/issue45-workspace-encoding-final.log`。后续路径密钥修复的结果单列。

## 路径密钥变化时重建索引

复现了同一仓库文件内容不变、路径密钥切换后错误返回 `UP_TO_DATE` 的情况。客户端会跳过上传，检索却返回旧密钥加密的路径。修复前回归 `path_key_change_replaces_obsolete_wire_paths_even_with_unchanged_content` 得到 1，预期为 3。失败日志为 `target/issue45-path-key-baseline.log`。

```text
server/                                            # 本地仓库同步
├── migrations/0020_add_repository_path_key_hash.sql # 新增可空的路径密钥哈希，保留既有记录
├── src/cursor/services/repository/                 # Cursor RPC
│   ├── proto.rs                                   # 握手接收字段 5 和 6
│   ├── mod.rs                                     # 校验 SHA-256 格式并统一大小写
│   └── tests.rs                                   # 重开、换密钥、非法字段和搜索结果回归
└── src/store/repositories.rs                      # 事务内切换仓库索引及同步编号
```

握手读取 `path_key_hash` 与 `path_key_hash_type`，未读取或保存原始路径密钥。没有声明密钥的请求使用 NULL。已声明 SHA-256 时必须提供 64 位十六进制哈希，非法组合在进入存储前被拒绝。迁移 0020 保留 0019 原有数据，既有记录的密钥哈希未知。首次提供哈希、换哈希或从已声明切换到未声明时，该仓库的旧索引与已上传副本在同一事务内失效，握手返回 `EMPTY`，客户端重新上传。工作区原文件不会被修改。重新上传成功前该仓库可能暂时没有检索结果。

```text
同一仓库、同一根哈希
  密钥 A → 完成同步 → 重开并使用 A → UP_TO_DATE
         → 换为 B → 撤销 A 的同步编号 → EMPTY → 全量上传 → UP_TO_DATE
         → 换回 A → 新的同步编号      → EMPTY → 全量上传 → UP_TO_DATE
```

永久回归还覆盖了 0019 升级、约束失败时事务回滚、旧同步编号的迟到上传及旧索引写入、相同密钥重试。Repository 与存储层共 **21 项通过、0 失败、0 忽略**，含真实 Potion 模型。定向修复、专项、构建和全工作区全目标 Clippy 日志分别为 `target/issue45-path-key-fixed.log`、`target/issue45-path-key-tests.log`、`target/issue45-path-key-build.log`、`target/issue45-path-key-clippy.log`。Clippy 使用 `-D warnings`。

隔离 HTTP 验证使用同一安装包的原生 AES、密钥哈希方法、Merkle 模块和同步调度。单根与多根分别使用单文件和批量上传，每组依次使用 A、A、B、B、A、A，四组共 **24 轮通过**。每组内容根哈希保持不变，三次首次使用或切换密钥均得到独立同步编号，所有查询路径均可用本轮密钥解读，紧接着的同密钥握手没有重复上传。后续进一步执行安装包的 `getServerStatus`、`constructMerkleTree`、`handshakeWithRetry`、`tryHandshake`，复跑相同矩阵。以最后的 24 轮为准，不重复累计。对应脚本与结果在 `target/issue45-runtime/` 下，文件名前缀为 `path-key-native`、`handshake-key-native`，分别包含 `.cjs`、`-result.json` 和 `.log`。HTTP protobuf 编解码和应用 API 仍由夹具提供，采用隐私模式、无远程仓库的临时目录，未运行真实扩展宿主。

## 修复前的纯改名复现

同一目录内将 `src/invoice.rs` 改名为 `src/renamed.rs`，保留内容。四种单根/多根和单文件/批量组合均复现旧路径。原生客户端普通首次握手没有附加文件树，改名前后文件数、根哈希、256 维 SimHash 与夹具编码的整个握手请求完全相同。服务端按协议返回 `UP_TO_DATE`，该轮没有上传或删除，搜索仍返回旧路径。另用同一原生 Merkle 实例开启增量构建并注入删除和创建事件，断言本地树已包含新路径，四种组合仍然复现。这里只模拟了文件事件，未运行实际文件监听器。

在改名后的文件中修改内容，四组均进入增量同步并恢复新路径。单独对隔离仓库执行 `RemoveRepositoryV2` 并重新同步也能恢复正确路径。普通握手中缺少可区分两种状态的信息，未强制每轮重新上传。后续通过第二次握手取得文件树，见下节。对应证据位于 `target/issue45-runtime/`，前缀为 `handshake-native`、`incremental-rename-native` 和 `rename-rebuild-native`。这些验证中的旧路径为预期复现结果，不能计作功能通过。

隔离数据库已经从 0019 升级到 0020，仓库与文件表最终都为零，外键检查无异常，服务已停止且 38545 端口已关闭。未修改现有账号、设置或实际工作区文件。原生 UI 和搜索触发入口仍待电脑访问授权，#45 继续保持部分完成。所有改动均在本地，未提交、推送或发布。

路径密钥修复后，使用四线程重跑完整工作区全部目标并包含忽略项，**64 个目标、1277 项通过、0 失败、0 忽略**，退出码 0。日志为 `target/issue45-workspace-path-key-final.log`。格式与 diff 检查通过。

## 纯改名修复与验证

原生目录哈希仅对排序后的子项哈希求摘要。仅靠首轮握手无法发现同目录改名或目录互换。安装版客户端的 `handshakeWithRetry` 收到 `EMPTY_WITH_COPY_AVAILABLE` 后，会通过 `getServerStatus` 提供带加密路径和内容哈希的文件树。服务端只复用同一仓库、同一路径密钥下的本地副本。没有跨仓库复制，没有读取原始路径密钥。

```text
FastRepoInitHandshakeV2
├── 新仓库或密钥变化 → EMPTY → 上传
├── 未声明 num_files → 沿用根哈希判定，无法识别纯改名
└── 已有同密钥仓库且声明文件数 → EMPTY_WITH_COPY_AVAILABLE
    → 客户端再次握手，提交 do_copy 和 local_codebase_root_info
    → 校验文件数、父子路径、同级唯一性、逐层摘要、待同步根与密钥
    ├── 文件一致且索引已完成 → UP_TO_DATE
    └── 有变更或上次未完成 → OUT_OF_SYNC
        → Merkle 比较 → 补传缺项 → 重新索引 → 确认完成
```

在同一 SQLite 事务里比对路径和哈希，清理已消失或内容变化的本地记录，撤销旧同步编号并使旧索引版本失效。清理不触碰用户工作区。上传失败到重试成功之间，搜索可能暂缺变更文件。密钥或待同步根不一致的第二次握手会被拒绝。两次请求若密钥和根哈希都相同，协议没有额外编号区分并发的两份文件树。

代价是每次复用这类仓库都要多一次 RPC，传输整棵树的元数据，客户端可能短暂进入 `indexing-init-from-similar-codebase`。多根中仅一个工作区有文件时，原生虚拟根沿用该工作区摘要。先用清空后重添文件的夹具复现错误拒绝，再仅对顶层单目录接受该表示，仍逐层校验子目录。完全空树使用空字节串的 SHA-256。

新增 Rust 回归在修复前收到状态 1，预期 4。修复后服务与存储专项 **25 项通过**，含同内容不同路径、旧编号迟到上传、错误摘要、重复路径、错误文件数、单个非空根、Windows 分隔符及过期密钥和根哈希。日志为 `target/issue45-rename-baseline.log` 和 `target/issue45-rename-tests.log`。

下表均为提取安装版客户端方法、原生 Merkle 模块与本地服务的隔离 HTTP 验证。夹具提供 protobuf 桥、事件与状态观察，未启动真实扩展宿主。前六组各覆盖单根/多根与单文件/批量四种组合，共 **124 轮**，搜索路径和片段均匹配。结果位于 `target/issue45-runtime/tree-*-native-result.json`。

| 夹具 | 轮次 | 验证结果 |
| --- | ---: | --- |
| rename | 16 | 重建客户端后纯改名只上传改名文件，随后编辑和无变化同步正确 |
| incremental | 16 | 同一实例注入删除、创建、编辑事件，纯改名只上传改名文件 |
| mixed | 28 | 目录改名、改名同时编辑其他文件、目录互换、删除、新建分别上传 1、2、2、0、1 个文件 |
| empty | 24 | 清空、重添、改名唯一文件和无变化重试成功 |
| encoding | 16 | 七种编码文件保留原生哈希，改名其他文件时无需重传 |
| key | 24 | 两次更换密钥后使用新的同步编号和加密路径 |

另以 `tree-retry-native` 在单根单文件上传模式执行四组共 15 轮，包含故障轮。可重试上传在当轮恢复。永久上传失败、索引创建失败、中断后三组再次握手均返回 2，再次同步成功，最终搜索均只包含新路径。中断后夹具重建取消控制器。永久上传失败时客户端全局状态仍可能显示已同步，服务端没有确认完成。

服务端构建与全工作区全目标 Clippy 通过，日志分别为 `target/issue45-rename-build.log` 和 `target/issue45-rename-clippy.log`。隔离服务已停止，38545 端口无监听，仓库与文件表均为空，外键检查无异常。

## 使用安装版 protobuf 编解码器复核

在隔离 VM 内提取相同 SHA-256 的检索扩展所用 protobuf 运行时和消息类型。用原生消息类型分别对请求执行 `toBinary`、对响应执行 `fromBinary`。覆盖上传上限、两阶段握手、更新文件、Merkle 比较、索引创建、同步完成、三种搜索及删除仓库。保留夹具的本地 HTTP 传输、Connect 分帧和事件调度。

单根/多根与单文件/批量四组各执行首次建库、只改名、修改内容和无变化重试，共 **16 轮**。每轮对三个搜索接口分别执行无过滤、仅包含某个加密路径和排除该路径三种查询。共 **144 次搜索**，每个接口 48 次，片段、解密后路径、位置和过滤结果均通过断言。流式请求解码了数据帧和结束帧，结果取自 `SemSearchResponse.response`。脚本与结果保留在 `target/issue45-runtime/native-proto.cjs`、`tree-full-native.cjs`、`tree-full-native-result.json`。

静态检查检索扩展、桌面与 Glass 工作台和两个扩展宿主脚本，能定位接口描述和方法表，未找到三个搜索方法的直接调用。动态分发仍可能存在。上述查询由夹具发起，不能证明安装版 UI 会触发本地检索或展示卡片。测试结束后再次确认隔离库仓库和文件表均为空、外键检查无异常，服务已停止。

纯改名修复后使用四线程运行完整工作区所有目标并包含忽略项，**64 个目标、1281 项通过、0 失败、0 忽略**，退出码 0。日志为 `target/issue45-workspace-rename.log`。格式和 diff 检查通过。

## 混合路径与损坏缓存恢复

2026-12-14，基于 `111231ca` 的开发工作树。以下四个故障在本地先复现再修复，失败日志为 `target/issue45-paths-red.log` 和 `target/issue45-cache-corrupt-red.log`。

| 触发条件 | 修复前 | 修复后 |
| --- | --- | --- |
| 重开数据库后切换前导点和斜杠写法，再上传同一文件 | SQLite 唯一约束报错 2067 | 在事务内替换同一文件，返回最新上传的原始路径 |
| 批量操作中以另一种写法删除目录 | 已写入和待写入的文件各残留一份 | 删除该目录和后代，保留相似目录以及删除后新建的文件 |
| 包含或排除规则与上传路径写法不同 | `encrypted/**` 预期命中 1 个文件，实际为 0 | 文件树、更新、删除和路径过滤采用相同的匹配规则 |
| 索引 JSON 被截断或缺字段 | 搜索反复反序列化失败 | 首次查询从已保存的源文重建，重启后复用新缓存 |

迁移 0023 新增虚拟列 `wire_key` 和按仓库、路径匹配的索引。匹配时去掉一次 `./` 或 `.\`，把反斜杠转为正斜杠。删除将精确匹配和后代范围分开查询。0022 升级回归核对旧数据、中文、大小写、隐藏项、相似目录和仓库隔离，旧迁移未更改。

[路径查询复现脚本](reproductions/issue45_repository_paths.py)在 SQLite 3.54.1 内存库中写入两个各 20,000 个文件的仓库再执行迁移。运行 ANALYZE 前后，两条删除语句均使用 `repository_files_by_wire_key`，精确匹配 1 条，后代范围匹配 20 条。相似路径和另一个仓库完整保留，完整性及外键检查通过。

```text
读取同一事务内的文件、缓存、版本及同步编号
├── 缓存有效且版本相同 → 直接查询
└── 缓存无效或过期 → 从源文重建，按文件内容和模型决定向量复用
    ├── 版本和同步编号仍相同 → 保存快照并查询
    └── 已有新上传或新同步 → 重新读取，最多尝试三次
```

专项 36 项通过，包含同维度不同模型、缺失向量、截断 JSON、空对象和重开数据库。格式、全工作区 Clippy 和服务端构建通过。日志为 `target/issue45-cache-{green,clippy,build}.log`。

| 隔离 HTTP 验证 | 同步轮数 | 三个接口合计查询 | 结果 |
| --- | ---: | ---: | --- |
| 正常缓存，`target/issue45-runtime/paths-c61obov1/` | 16 | 336 | 路径、内容、范围及三种路径写法的包含和排除结果符合预期 |
| 每轮查询前截断缓存，`target/issue45-runtime/corrupt-97qwg03q/` | 16 | 336 | 首次查询后均已保存可读快照，共 16 次重建，无旧路径 |

两组目录均保留 `verify.cjs` 和 `tree-full-native-result.json`。使用安装版编解码器、本地 Potion 模型与合成身份，单根和多根分别执行单文件及批量同步。截断后直接查询，客户端无需重传文件。两次均已删除测试仓库，文件表为空，外键检查正常，隔离服务已停止。尚未验证真实客户端的设置页、搜索展示或多根工作区，仍固定使用 Potion。

路径修复后的首轮全量为 1,339 项通过、1 项失败。`image_provider_errors_remain_typed_and_sanitized` 再次出现分类文字断言失败。该用例使用回环模拟服务，单独复跑 10 次均通过。首轮日志为 `target/issue45-paths-group1.log`，复测为 `target/issue45-sanitize-1.log` 至 `-10.log`。原因未确定，未修改生图逻辑。

缓存修复后，离线运行工作区全部目标，包含默认忽略的测试。先单跑服务端库，再分组运行其余目标，每个进程使用 4 个测试线程。**64 个目标、1,341 项通过，0 失败、0 忽略、0 过滤**，包括上述生图用例。逐项目标和名称与 `target/issue172-final-workspace.log` 对照，原有 1,336 项全部保留，新增三条路径、一条迁移和一条缓存回归。最终日志为 `target/issue45-cache-group*.log`，专项和前次结果不重复计入。
