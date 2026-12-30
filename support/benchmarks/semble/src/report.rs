//! Machine-readable comparison report structures and Markdown rendering.

use serde::Serialize;

use crate::metrics::{EffectMetrics, LatencyMetrics};

#[derive(Debug, Serialize)]
pub struct BenchmarkReport {
    pub schema_version: u32,
    pub generated_at_unix_seconds: u64,
    pub environment: Environment,
    pub configuration: Configuration,
    pub overall: Vec<OverallReport>,
    pub suites: Vec<SuiteReport>,
}

#[derive(Debug, Serialize)]
pub struct Environment {
    pub os: String,
    pub architecture: String,
    pub rustc: String,
}

#[derive(Debug, Serialize)]
pub struct Configuration {
    pub top_k: usize,
    pub repetitions: usize,
    pub tracks: Vec<String>,
    pub relevance: String,
}

#[derive(Debug, Serialize)]
pub struct OverallReport {
    pub system: String,
    pub track: String,
    pub effect: EffectMetrics,
}

#[derive(Debug, Serialize)]
pub struct SuiteReport {
    pub name: String,
    pub repository: String,
    pub commit: String,
    pub systems: Vec<SystemReport>,
}

#[derive(Debug, Serialize)]
pub struct SystemReport {
    pub system: String,
    pub version: String,
    pub index: IndexMetrics,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refresh_symbol_latency: Option<LatencyMetrics>,
    pub tracks: Vec<TrackReport>,
}

#[derive(Debug, Serialize)]
pub struct IndexMetrics {
    pub cold_ready_ms: f64,
    pub cold_index_ms: f64,
    pub cached_load_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_memory_prepare_ms: Option<f64>,
    pub indexed_files: usize,
    pub indexed_units: usize,
    pub indexed_unit: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub indexed_edges: Option<usize>,
    pub persisted_index_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_bytes: Option<u64>,
    pub units_per_second: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_mib_per_second: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct TrackReport {
    pub name: String,
    pub effect: EffectMetrics,
    pub query_latency: LatencyMetrics,
    pub queries: Vec<QueryReport>,
}

#[derive(Debug, Serialize)]
pub struct QueryReport {
    pub id: String,
    pub query: String,
    pub first_relevant_rank: Option<usize>,
    pub latency: LatencyMetrics,
    pub expected: Vec<String>,
    pub results: Vec<ResultSummary>,
}

#[derive(Debug, Serialize)]
pub struct ResultSummary {
    pub rank: usize,
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub score: f32,
    pub relevant: bool,
}

pub fn markdown(report: &BenchmarkReport) -> String {
    let mut output = String::new();
    let has_codegraph = report.suites.iter().any(|suite| {
        suite
            .systems
            .iter()
            .any(|system| system.system == "CodeGraph")
    });
    let (title, method) = if has_codegraph {
        ("# Semble 与 CodeGraph 检索对比基准", "对比：natural_language、literal 使用 CodeGraph explore；symbol 使用 CodeGraph searchNodes")
    } else {
        ("# Semble 检索基准", "本次仅测试 Semble，未运行 CodeGraph")
    };
    output.push_str(title);
    output.push_str("\n\n");
    output.push_str(&format!(
        "- 环境：{} {}，{}\n- 查询：Top {}，每条重复 {} 次\n- natural_language：英文行为描述；literal：多词代码/错误字面片段；symbol：精确符号名\n- {method}\n- 判定：返回代码范围必须覆盖人工标注的实现行\n\n",
        report.environment.os,
        report.environment.architecture,
        report.environment.rustc,
        report.configuration.top_k,
        report.configuration.repetitions
    ));
    output.push_str("## 整体效果\n\n");
    output.push_str("| 系统 | 查询轨道 | Recall@1 | Recall@5 | Recall@10 | MRR@10 | nDCG@10 |\n");
    output.push_str("| --- | --- | ---: | ---: | ---: | ---: | ---: |\n");
    for item in &report.overall {
        output.push_str(&format!(
            "| {} | {} | {:.1}% | {:.1}% | {:.1}% | {:.3} | {:.3} |\n",
            plain_table_cell(&item.system),
            plain_table_cell(&item.track),
            item.effect.recall_at_1 * 100.0,
            item.effect.recall_at_5 * 100.0,
            item.effect.recall_at_10 * 100.0,
            item.effect.mrr_at_10,
            item.effect.ndcg_at_10,
        ));
    }
    output.push_str("\n## 性能对比\n\n");
    output.push_str("冷启动就绪包含运行时加载和首次索引；Semble 本地缓存查询仍会发现源码文件并核对文件元数据（修改时间和大小），符合条件时复用索引。refresh＋symbol 单独记录显式刷新与随后符号查询的总时长，两步各自检查源码；查询耗时均为持久进程中的实际工具处理耗时，不含 CLI 进程启动。每条查询先预热一次。\n\n");
    output.push_str("| 数据集 | 系统 | 冷启动就绪 | 缓存加载 | 自然语言 P50 / P95 / σ | 字面 P50 / P95 / σ | 缓存符号 P50 / P95 / σ | 刷新＋符号 P50 / P95 | 文件 / 索引单元 | 索引体积 |\n");
    output.push_str("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n");
    for suite in &report.suites {
        for system in &suite.systems {
            let natural = track(system, "natural_language");
            let literal = track(system, "literal");
            let symbol = track(system, "symbol");
            output.push_str(&format!(
                "| {} | {} {} | {:.1} ms | {:.1} ms | {:.2} / {:.2} / {:.2} ms | {:.2} / {:.2} / {:.2} ms | {:.2} / {:.2} / {:.2} ms | {} | {} / {} {}{} | {:.2} MiB |\n",
                plain_table_cell(&suite.name),
                plain_table_cell(&system.system),
                plain_table_cell(&system.version),
                system.index.cold_ready_ms,
                system.index.cached_load_ms,
                natural.query_latency.p50_ms,
                natural.query_latency.p95_ms,
                natural.query_latency.stddev_ms,
                literal.query_latency.p50_ms,
                literal.query_latency.p95_ms,
                literal.query_latency.stddev_ms,
                symbol.query_latency.p50_ms,
                symbol.query_latency.p95_ms,
                symbol.query_latency.stddev_ms,
                system
                    .refresh_symbol_latency
                    .as_ref()
                    .map(|latency| format!("{:.2} / {:.2} ms", latency.p50_ms, latency.p95_ms))
                    .unwrap_or_else(|| "—".into()),
                system.index.indexed_files,
                system.index.indexed_units,
                plain_table_cell(&system.index.indexed_unit),
                system
                    .index
                    .indexed_edges
                    .map(|edges| format!(" / {edges} edges"))
                    .unwrap_or_default(),
                as_mib(system.index.persisted_index_bytes),
            ));
        }
    }
    output.push_str("\n## 分数据集效果\n\n");
    output.push_str("| 数据集 | 系统 | 轨道 | Recall@1 / @5 / @10 | MRR@10 | nDCG@10 |\n");
    output.push_str("| --- | --- | --- | ---: | ---: | ---: |\n");
    for suite in &report.suites {
        for system in &suite.systems {
            for track in &system.tracks {
                output.push_str(&format!(
                    "| {} | {} | {} | {:.1}% / {:.1}% / {:.1}% | {:.3} | {:.3} |\n",
                    plain_table_cell(&suite.name),
                    plain_table_cell(&system.system),
                    plain_table_cell(&track.name),
                    track.effect.recall_at_1 * 100.0,
                    track.effect.recall_at_5 * 100.0,
                    track.effect.recall_at_10 * 100.0,
                    track.effect.mrr_at_10,
                    track.effect.ndcg_at_10,
                ));
            }
        }
    }
    for suite in &report.suites {
        // Match the tables' display of a multi-line dataset label without
        // changing its stored name or dropping the system/track from the heading.
        let heading_name = suite.name.replace("\r\n", " ").replace(['\r', '\n'], " ");
        for system in &suite.systems {
            for track in &system.tracks {
                output.push_str(&format!(
                    "\n## {} · {} · {} 明细\n\n",
                    heading_name, system.system, track.name
                ));
                output.push_str("| 查询 | 首个命中 | P50 / P95 / σ | Top 1 |\n");
                output.push_str("| --- | ---: | ---: | --- |\n");
                for query in &track.queries {
                    let rank = query
                        .first_relevant_rank
                        .map(|rank| rank.to_string())
                        .unwrap_or_else(|| "未命中".into());
                    let top = query
                        .results
                        .first()
                        .map(|result| {
                            format!("{}:{}-{}", result.path, result.start_line, result.end_line)
                        })
                        .unwrap_or_else(|| "—".into());
                    output.push_str(&format!(
                        "| {} | {} | {:.2} / {:.2} / {:.2} ms | {} |\n",
                        table_code_cell(&query.id),
                        rank,
                        query.latency.p50_ms,
                        query.latency.p95_ms,
                        query.latency.stddev_ms,
                        table_code_cell(&top)
                    ));
                }
            }
        }
    }
    if has_codegraph {
        output.push_str("\n## 公平性说明\n\n");
        output.push_str("自然语言和多词字面轨道调用 CodeGraph 官方推荐的 codegraph_explore，包含图扩展和最终源码读取；符号轨道调用 searchNodes。Semble 三条轨道都调用同一个混合搜索接口。所有查询共享同一组人工标注实现位置，未针对系统选择不同真值。两者输出粒度不同，因此本报告适合比较达到同一代码位置的效果和实际工具延迟，不代表各内部算法的微基准。CodeGraph 的独立 callers、callees 和 impact 能力不属于本次范围。\n");
    } else {
        output.push_str("\n## 解读说明\n\nSemble 三条轨道均使用同一个混合搜索接口。本报告没有跨系统比较数据。\n");
    }
    output
}

fn track<'a>(system: &'a SystemReport, name: &str) -> &'a TrackReport {
    system
        .tracks
        .iter()
        .find(|track| track.name == name)
        .expect("every system report contains all benchmark tracks")
}

/// Format one literal GFM code span, retaining the table's pipe escaping.
fn table_code_cell(value: &str) -> String {
    let content = table_cell(value);
    let fence_len = content
        .as_bytes()
        .split(|byte| *byte != b'`')
        .map(|run| run.len())
        .max()
        .unwrap_or(0)
        + 1;
    let fence = "`".repeat(fence_len);
    // Code spans remove one surrounding space when both are present (unless
    // all content is spaces). Outer padding also separates literal edge ticks.
    let pad = if content.starts_with('`')
        || content.ends_with('`')
        || (content.starts_with(' ')
            && content.ends_with(' ')
            && content.bytes().any(|byte| byte != b' '))
    {
        " "
    } else {
        ""
    };
    format!("{fence}{pad}{content}{pad}{fence}")
}

/// GFM table syntax still recognizes a pipe inside an inline-code span.
fn table_cell(value: &str) -> std::borrow::Cow<'_, str> {
    if value.contains(['|', '\r', '\n']) {
        value
            .replace("\r\n", " ")
            .replace(['\r', '\n'], " ")
            .replace('|', r"\|")
            .into()
    } else {
        value.into()
    }
}

/// Keep literal pipe-adjacent backslashes and backticks in ordinary cells.
/// Code spans use table_cell directly because their inline grammar differs.
fn plain_table_cell(value: &str) -> std::borrow::Cow<'_, str> {
    if !(value.contains('`') || value.contains('\\') && value.contains('|')) {
        return table_cell(value);
    }
    let mut escaped = String::with_capacity(value.len());
    let mut backslashes = 0;
    for ch in value.chars() {
        if ch == '\\' {
            backslashes += 1;
            continue;
        }
        let copies = if matches!(ch, '|' | '`') {
            backslashes * 2
        } else {
            backslashes
        };
        escaped.extend(std::iter::repeat_n('\\', copies));
        if ch == '`' {
            escaped.push('\\');
        }
        escaped.push(ch);
        backslashes = 0;
    }
    escaped.extend(std::iter::repeat_n('\\', backslashes));
    table_cell(&escaped).into_owned().into()
}

fn as_mib(bytes: u64) -> f64 {
    bytes as f64 / 1_048_576.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_keeps_query_ids_and_result_paths_in_their_own_table_cells() {
        let mut symbol = track_report("symbol");
        symbol.queries.push(QueryReport {
            id: "react|vue".into(),
            query: "target".into(),
            first_relevant_rank: Some(1),
            latency: symbol.query_latency.clone(),
            expected: vec!["src/a|b.rs:1".into()],
            results: vec![ResultSummary {
                rank: 1,
                path: "src/a|b.rs".into(),
                start_line: 1,
                end_line: 1,
                score: 1.0,
                relevant: true,
            }],
        });
        let report = BenchmarkReport {
            schema_version: 4,
            generated_at_unix_seconds: 0,
            environment: Environment {
                os: "test".into(),
                architecture: "test".into(),
                rustc: "test".into(),
            },
            configuration: Configuration {
                top_k: 10,
                repetitions: 1,
                tracks: vec![],
                relevance: "fixture".into(),
            },
            overall: vec![],
            suites: vec![SuiteReport {
                name: "unix|mac".into(),
                repository: "local".into(),
                commit: "fixture".into(),
                systems: vec![SystemReport {
                    system: "Semble".into(),
                    version: "1.0\r\ncustom".into(),
                    index: IndexMetrics {
                        cold_ready_ms: 0.,
                        cold_index_ms: 0.,
                        cached_load_ms: 0.,
                        in_memory_prepare_ms: None,
                        indexed_files: 1,
                        indexed_units: 1,
                        indexed_unit: "chunks".into(),
                        indexed_edges: None,
                        persisted_index_bytes: 0,
                        source_bytes: None,
                        units_per_second: 0.,
                        source_mib_per_second: None,
                    },
                    refresh_symbol_latency: None,
                    tracks: vec![
                        track_report("natural_language"),
                        track_report("literal"),
                        symbol,
                    ],
                }],
            }],
        };
        let md = markdown(&report);
        assert!(md.contains("| unix\\|mac | Semble 1.0 custom |"), "{md}");
        assert!(
            md.contains("| `react\\|vue` | 1 | 1.00 / 1.00 / 0.00 ms | `src/a\\|b.rs:1-1` |"),
            "{md}"
        );
    }

    fn assert_markdown_code_detail(id: &str, path: &str, expected_id: &str, expected_top: &str) {
        let mut report = fixture_report();
        let symbol = report.suites[0].systems[0]
            .tracks
            .iter_mut()
            .find(|track| track.name == "symbol")
            .unwrap();
        symbol.queries.push(QueryReport {
            id: id.into(),
            query: "marker".into(),
            first_relevant_rank: Some(1),
            latency: symbol.query_latency.clone(),
            expected: vec![format!("{path}:1")],
            results: vec![ResultSummary {
                rank: 1,
                path: path.into(),
                start_line: 1,
                end_line: 1,
                score: 1.0,
                relevant: true,
            }],
        });
        let md = markdown(&report);
        let row = md
            .lines()
            .find(|line| line.contains(" | 1 | 1.00 / 1.00 / 0.00 ms | "))
            .expect("fixture detail row");
        let expected = format!("| {expected_id} | 1 | 1.00 / 1.00 / 0.00 ms | {expected_top} |");
        println!("fixture-code-row: {row}");
        assert_eq!(row, expected.as_str());
    }

    #[test]
    fn markdown_code_detail_preserves_literal_embedded_backticks() {
        assert_markdown_code_detail(
            "id`phase",
            r"src/a`b\|c.rs",
            "``id`phase``",
            r"``src/a`b\\|c.rs:1-1``",
        );
    }

    #[test]
    fn markdown_code_detail_preserves_boundary_and_multiple_backtick_runs() {
        assert_markdown_code_detail(
            "`leading``trailing`",
            "src/a`b``c.rs",
            "``` `leading``trailing` ```",
            "```src/a`b``c.rs:1-1```",
        );
        assert_markdown_code_detail("trailing`", "src/a.rs", "`` trailing` ``", "`src/a.rs:1-1`");
    }

    #[test]
    fn markdown_code_detail_does_not_trim_literal_surrounding_spaces() {
        assert_markdown_code_detail(" a ", "src/a.rs", "`  a  `", "`src/a.rs:1-1`");
    }

    #[test]
    fn markdown_code_detail_retains_existing_pipe_and_backslash_controls() {
        assert_markdown_code_detail(
            "react|vue",
            "src/a|b.rs",
            r"`react\|vue`",
            r"`src/a\|b.rs:1-1`",
        );
        assert_markdown_code_detail(
            r"id\|phase",
            r"src/a\|b.rs",
            r"`id\\|phase`",
            r"`src/a\\|b.rs:1-1`",
        );
        assert_markdown_code_detail(
            "line\r\nbreak",
            r"src/a\b.rs",
            "`line break`",
            r"`src/a\b.rs:1-1`",
        );
        assert_markdown_code_detail("ordinary", "src/a.rs", "`ordinary`", "`src/a.rs:1-1`");
    }

    fn effect() -> EffectMetrics {
        EffectMetrics {
            query_count: 1,
            recall_at_1: 1.0,
            recall_at_3: 1.0,
            recall_at_5: 1.0,
            recall_at_10: 1.0,
            mrr_at_10: 1.0,
            ndcg_at_10: 1.0,
        }
    }

    fn assert_markdown_plain_label(name: &str, expected_name: &str) {
        let mut report = fixture_report();
        report.suites[0].name = name.into();
        let md = markdown(&report);
        let row = md
            .lines()
            .find(|line| {
                line.contains(
                    " | Semble | natural_language | 100.0% / 100.0% / 100.0% | 1.000 | 1.000 |",
                )
            })
            .expect("fixture plain effect row");
        let expected = format!(
            "| {expected_name} | Semble | natural_language | 100.0% / 100.0% / 100.0% | 1.000 | 1.000 |"
        );
        println!("fixture-plain-row: {row}");
        assert_eq!(row, expected.as_str());
        let performance_prefix = format!("| {expected_name} | Semble 0.1 |");
        assert!(
            md.lines()
                .any(|line| line.starts_with(performance_prefix.as_str())),
            "{md}"
        );
    }

    #[test]
    fn markdown_plain_label_preserves_literal_backslashes_before_a_pipe() {
        assert_markdown_plain_label(r"suite\|west", r"suite\\\|west");
        assert_markdown_plain_label(r"suite\\|west", r"suite\\\\\|west");
    }

    #[test]
    fn markdown_plain_label_preserves_literal_backticks() {
        assert_markdown_plain_label("suite`west`", r"suite\`west\`");
        assert_markdown_plain_label(r"suite\`west", r"suite\\\`west");
    }

    #[test]
    fn markdown_plain_label_retains_old_pipe_newline_and_other_text_controls() {
        assert_markdown_plain_label("suite|west", r"suite\|west");
        assert_markdown_plain_label("ordinary", "ordinary");
        assert_markdown_plain_label(r"alpha\beta", r"alpha\beta");
        assert_markdown_plain_label("line\r\nbreak", "line break");
        assert_markdown_plain_label(r"literal\*marker\*|west", r"literal\*marker\*\|west");

        // The literal backslash+pipe in a code span is a different context.
        let mut report = fixture_report();
        let symbol = report.suites[0].systems[0]
            .tracks
            .iter_mut()
            .find(|track| track.name == "symbol")
            .unwrap();
        symbol.queries.push(QueryReport {
            id: r"id\|phase".into(),
            query: "marker".into(),
            first_relevant_rank: Some(1),
            latency: symbol.query_latency.clone(),
            expected: vec![r"src/a\|b.rs:1".into()],
            results: vec![ResultSummary {
                rank: 1,
                path: r"src/a\|b.rs".into(),
                start_line: 1,
                end_line: 1,
                score: 1.0,
                relevant: true,
            }],
        });
        assert!(markdown(&report).lines().any(|line| {
            line == r"| `id\\|phase` | 1 | 1.00 / 1.00 / 0.00 ms | `src/a\\|b.rs:1-1` |"
        }));
    }

    fn track_report(name: &str) -> TrackReport {
        TrackReport {
            name: name.into(),
            effect: effect(),
            query_latency: LatencyMetrics {
                samples: 1,
                min_ms: 1.0,
                max_ms: 1.0,
                mean_ms: 1.0,
                stddev_ms: 0.0,
                p50_ms: 1.0,
                p95_ms: 1.0,
                p99_ms: 1.0,
            },
            queries: Vec::new(),
        }
    }

    fn fixture_report() -> BenchmarkReport {
        BenchmarkReport {
            schema_version: 4,
            generated_at_unix_seconds: 0,
            environment: Environment {
                os: "test".into(),
                architecture: "test".into(),
                rustc: "rustc test".into(),
            },
            configuration: Configuration {
                top_k: 10,
                repetitions: 3,
                tracks: vec!["natural_language".into(), "literal".into(), "symbol".into()],
                relevance: "location overlap".into(),
            },
            overall: vec![OverallReport {
                system: "Semble".into(),
                track: "natural_language".into(),
                effect: effect(),
            }],
            suites: vec![SuiteReport {
                name: "fixture".into(),
                repository: "repo".into(),
                commit: "commit".into(),
                systems: vec![SystemReport {
                    system: "Semble".into(),
                    version: "0.1".into(),
                    index: IndexMetrics {
                        cold_ready_ms: 1.0,
                        cold_index_ms: 1.0,
                        cached_load_ms: 1.0,
                        in_memory_prepare_ms: Some(1.0),
                        indexed_files: 1,
                        indexed_units: 2,
                        indexed_unit: "chunks".into(),
                        indexed_edges: None,
                        persisted_index_bytes: 3,
                        source_bytes: Some(4),
                        units_per_second: 5.0,
                        source_mib_per_second: Some(6.0),
                    },
                    refresh_symbol_latency: Some(LatencyMetrics {
                        samples: 1,
                        min_ms: 2.0,
                        max_ms: 2.0,
                        mean_ms: 2.0,
                        stddev_ms: 0.0,
                        p50_ms: 2.0,
                        p95_ms: 2.0,
                        p99_ms: 2.0,
                    }),
                    tracks: vec![
                        track_report("natural_language"),
                        track_report("literal"),
                        track_report("symbol"),
                    ],
                }],
            }],
        }
    }

    #[test]
    fn semble_only_files_describe_only_the_measured_system_and_suite() {
        let report = fixture_report();
        let tmp = tempfile::tempdir().unwrap();
        let json = tmp.path().join("result.json");
        let md = tmp.path().join("result.md");
        crate::write_report(&json, &md, &report).unwrap();
        let data: serde_json::Value =
            serde_json::from_slice(&std::fs::read(json).unwrap()).unwrap();
        assert_eq!(data["suites"][0]["systems"].as_array().unwrap().len(), 1);
        let rendered = std::fs::read_to_string(md).unwrap();
        assert_eq!(rendered.lines().next(), Some("# Semble 检索基准"));
        assert!(rendered.contains("未运行 CodeGraph"));
        assert!(!rendered.contains("使用 CodeGraph explore"));
        assert!(!rendered.contains("React/Vue"));
        assert!(rendered.contains("| fixture | Semble"));
        assert!(rendered.contains("natural_language"));
        for description in [rendered.as_str(), include_str!("../README.md")] {
            assert!(
                !description.contains("一秒刷新窗口"),
                "stale timing description"
            );
            assert!(
                description.contains("文件元数据"),
                "missing the local metadata check"
            );
        }
    }

    fn assert_detail_headings_for_suite_name(raw: &str, visible: &str) {
        let mut report = fixture_report();
        report.suites[0].name = raw.into();
        let md = markdown(&report);
        let actual: Vec<_> = md
            .lines()
            .filter(|line| line.starts_with("## ") && line.ends_with(" 明细"))
            .collect();
        let expected: Vec<_> = ["natural_language", "literal", "symbol"]
            .into_iter()
            .map(|track| format!("## {visible} · Semble · {track} 明细"))
            .collect();
        println!("fixture-suite-name: {raw:?}; rendered={md:?}");
        assert_eq!(
            actual,
            expected.iter().map(String::as_str).collect::<Vec<_>>()
        );

        // The table and machine-readable original name retain existing semantics.
        let perf_prefix = format!("| {visible} | Semble 0.1 |");
        assert!(
            md.lines()
                .any(|line| line.starts_with(perf_prefix.as_str())),
            "{md}"
        );
        assert_eq!(report.suites[0].name, raw);
        assert_eq!(
            serde_json::to_value(&report).unwrap()["suites"][0]["name"].as_str(),
            Some(raw)
        );
    }

    #[test]
    fn markdown_detail_heading_keeps_multiline_suite_labels_on_one_line() {
        for (raw, visible) in [
            ("Quarterly\nNotes", "Quarterly Notes"),
            ("Quarterly\r\nNotes", "Quarterly Notes"),
            ("Quarterly\rNotes", "Quarterly Notes"),
            ("月度\n笔记", "月度 笔记"),
        ] {
            assert_detail_headings_for_suite_name(raw, visible);
        }
    }

    #[test]
    fn markdown_detail_heading_retains_ordinary_single_line_suite_names() {
        assert_detail_headings_for_suite_name("Quarterly Notes", "Quarterly Notes");
        assert_detail_headings_for_suite_name("月度笔记", "月度笔记");
        assert_detail_headings_for_suite_name("Ordinary", "Ordinary");
    }

    #[test]
    fn comparative_report_retains_the_real_competitor_and_its_methods() {
        let mut report = fixture_report();
        let mut second = fixture_report().suites.remove(0).systems.remove(0);
        second.system = "CodeGraph".into();
        report.suites[0].systems.push(second);
        let rendered = markdown(&report);
        assert!(rendered.lines().next().unwrap().contains("CodeGraph"));
        assert!(rendered.contains("使用 CodeGraph explore"));
        assert!(rendered.contains("| fixture | CodeGraph"));
        assert!(!rendered.contains("React/Vue"));
        assert!(!rendered.contains("未运行 CodeGraph"));
    }
}
