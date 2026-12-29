<!-- Reproducible benchmark protocol for Semble's React and Vue evaluation. -->
# Semble / CodeGraph React/Vue 对比基准

这个基准在相同的 React、Vue 提交上比较 Semble 和本机安装的 CodeGraph。每条查询都人工标注到具体实现行，只有返回代码范围覆盖该行才算命中。

为了兼顾不同检索方式，效果分为三条轨道：

- `natural_language`：Semble `search` 对比 CodeGraph 官方推荐的 `codegraph_explore`；
- `literal`：多词代码片段、错误文本或相邻标识符组合，两边均通过各自的产品级搜索入口检索；
- `symbol`：Semble `search` 对比 CodeGraph `searchNodes`，输入相同精确符号名。

三条轨道复用相同的人工标注实现位置。每次运行还会检查标注文件存在且行号没有越界，避免失效真值产生虚假分数。

## 指标

性能包含：

- 冷启动到可查询、冷索引、索引单元吞吐；
- 持久索引加载时间；
- 缓存热查询 min、max、mean、标准差、P50、P95、P99；
- Semble 显式刷新索引后执行符号查询的独立延迟；
- 索引文件、代码块或图节点、图边、持久化索引体积。

效果包含：

- Recall@1、Recall@3、Recall@5、Recall@10；
- MRR@10；
- nDCG@10；
- 每条查询的首个命中排名和 Top 10 结果明细。

三条轨道分别使用同一查询条目的 `query`、`literal_query`、`symbol_query` 字段，按系统和轨道单独统计。每条查询的 `expected` 是可接受命中位置列表，返回代码实际覆盖任一标注行即可命中。设 `r` 为首个命中排名，Recall@K 在本报告中是全部查询中 `r ≤ K` 的比例（查询级命中率），而非对多个标注位置逐项计算的召回率。MRR@10 和 nDCG@10 分别是 `1/r` 和 `1/log2(r+1)` 在全部查询上的平均值；未命中或 `r > 10` 的查询，两项均记 0。这里 nDCG 是单一定位目标的首命中折扣，不累计多个相关结果。整体效果合并同一系统、同一轨道在各数据集上的查询计算，按查询数加权。

## 运行

需要本机 `PATH` 中存在 `codegraph`（或通过 `--codegraph PATH` 指定）。独立发行包可直接使用；如果通过 npm 安装，还需要在本机安装对应的平台依赖包，以便适配器使用发行包自带的 Node 和库。基准不会为适配器自动下载平台包。从工作区根目录运行：

```sh
cargo run --release -p semble-benchmark
```

需要用于 CI 或本地回归检查时增加 `--check`。跑分报告仍会正常生成，但任一 Semble 轨道低于 [`quality-gates.json`](./quality-gates.json) 中的公开质量下限时，命令会返回失败。完整双系统报告还要求 Semble 的缓存加载，以及符号查询的 P50、P95，均不超过 CodeGraph 的 90%：

```sh
cargo run --release -p semble-benchmark -- --check
```

只验证 Semble 查询效果和质量门槛、跳过耗时较长的 CodeGraph 重建时使用：

```sh
cargo run --release -p semble-benchmark -- --semble-only --check
```

工具默认自行拉取固定提交，并清空隔离的基准索引，模型缓存保留。CodeGraph 使用位于 `target` 下的独立 Git 工作副本，不会创建、覆盖或删除传入代码库中的 `.codegraph`。已有精确提交的干净工作区可以复用。若存在已暂存、未暂存的修改或未被 Git 忽略的新文件，命令会拒绝比较，以免两套系统读取不同的源码；请改用干净的工作区，无需丢弃本地修改：

```sh
cargo run --release -p semble-benchmark -- \
  --source react=/path/to/react \
  --source vue=/path/to/vue \
  --repetitions 5
```

结果写入 `results/latest.json` 和 `results/latest.md`。JSON 用于后续回归比较，Markdown 用于人工审阅。运行时环境、提交、参数和逐查询结果都会写进报告。

## 解读限制

这是代码定位基准，不评价生成答案本身。`codegraph_explore` 的图扩展和源码读取计入实际工具耗时，因此这是产品路径对比，不是内部算法微基准。Semble 同时持久化增量构建快照与可直接反序列化的运行时索引；本地查询和显式 `refresh` 都会先发现源码并检查文件元数据（修改时间和大小）。符合条件时复用索引，有变化时增量处理。缓存查询的耗时包括该检查；单独记录的 `refresh＋symbol` 包含先显式刷新、再执行普通符号查询的两次检查。CodeGraph 的加载指标打开已准备图数据库。CodeGraph 的独立 callers、callees、impact 能力不在本次范围内。标注集规模较小，适合防止检索质量回退，不应被解释为覆盖所有 React/Vue 开发问题的总体准确率。常规热查询每条先执行一次不计时预热，以该次返回结果计算效果并生成逐查询结果明细；随后按 `--repetitions` 记录耗时（默认五次，未命中样本也纳入）。单独的 Semble refresh＋symbol 不计入常规查询耗时或效果。报告中的标准差用于识别抖动，但跨版本性能比较仍应在同一机器、同一电源状态下至少重复三轮。
