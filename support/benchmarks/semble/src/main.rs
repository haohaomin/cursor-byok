//! Reproducible Semble and CodeGraph comparison on React and Vue.

#[cfg(test)]
mod adapter_latency_values_tests;
#[cfg(test)]
mod cache_size_tests;
mod case;
mod codegraph;
mod gates;
#[cfg(test)]
mod ground_truth_tests;
mod metrics;
mod report;
mod report_output;
mod repository;

use std::{
    collections::{BTreeSet, HashMap},
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use case::{ExpectedLocation, QueryCase, Suite};
use codegraph::{AdapterResult, AdapterTrack};
use report::{
    BenchmarkReport, Configuration, Environment, IndexMetrics, OverallReport, QueryReport,
    ResultSummary, SuiteReport, SystemReport, TrackReport,
};
use semble_core::{
    embedding::ModelAssets, ContentType, SearchEngine, SearchRequest, SearchResult, SembleConfig,
};

const TOP_K: usize = 10;
const TRACKS: [&str; 3] = ["natural_language", "literal", "symbol"];

fn main() {
    if let Err(error) = run() {
        eprintln!("semble-benchmark: {error}");
        std::process::exit(1);
    }
}

fn run() -> Result<(), String> {
    let args = Args::parse()?;
    if args.help {
        print_help();
        return Ok(());
    }
    report_output::validate(&args.json, &args.markdown)?;
    let suites = case::load_suites(&args.cases_dir)?;
    let sources = repository::resolve_sources(&suites, &args.sources_dir, &args.sources)?;
    let codegraph_sources = if args.semble_only {
        HashMap::new()
    } else {
        repository::prepare_competitor_sources(&suites, &sources, &args.codegraph_sources_dir)?
    };
    fs::create_dir_all(&args.cache_dir).map_err(|error| {
        format!(
            "create cache directory {}: {error}",
            args.cache_dir.display()
        )
    })?;
    if args.reset_indexes {
        remove_indexes(&args.cache_dir)?;
    }
    ModelAssets::ensure(&args.cache_dir).map_err(|error| error.to_string())?;

    let mut suite_reports = Vec::with_capacity(suites.len());
    for suite in &suites {
        println!("benchmarking {} at {}", suite.name, suite.commit);
        let source = sources
            .get(&suite.name)
            .ok_or_else(|| format!("missing source path for {}", suite.name))?;
        let codegraph_source = codegraph_sources.get(&suite.name).map(PathBuf::as_path);
        suite_reports.push(benchmark_suite(suite, source, codegraph_source, &args)?);
    }

    let report = BenchmarkReport {
        schema_version: 4,
        generated_at_unix_seconds: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
        environment: Environment {
            os: env::consts::OS.into(),
            architecture: env::consts::ARCH.into(),
            rustc: rustc_version(),
        },
        configuration: Configuration {
            top_k: TOP_K,
            repetitions: args.repetitions,
            tracks: TRACKS.iter().map(|track| (*track).to_owned()).collect(),
            relevance:
                "result path matches and result line range covers a labelled implementation line"
                    .into(),
        },
        overall: overall(&suite_reports),
        suites: suite_reports,
    };
    write_report(&args.json, &args.markdown, &report)?;
    println!("wrote {}", args.json.display());
    println!("wrote {}", args.markdown.display());
    if args.check {
        gates::check(&args.quality_gates, &report)?;
        println!("quality gates passed");
    }
    Ok(())
}

fn benchmark_suite(
    suite: &Suite,
    source: &Path,
    codegraph_source: Option<&Path>,
    args: &Args,
) -> Result<SuiteReport, String> {
    validate_ground_truth(suite, source)?;
    let semble = benchmark_semble(suite, source, args.repetitions, || {
        SearchEngine::load_default(SembleConfig::new(&args.cache_dir))
    })?;
    let mut systems = vec![semble];
    if let Some(codegraph_source) = codegraph_source {
        let codegraph = codegraph::benchmark(
            &args.codegraph,
            &args.codegraph_adapter,
            codegraph_source,
            suite,
            args.repetitions,
            TOP_K,
        )?;
        let cold_seconds = (codegraph.cold_index_ms / 1_000.0).max(f64::EPSILON);
        systems.push(SystemReport {
            system: "CodeGraph".into(),
            version: codegraph.version,
            index: IndexMetrics {
                cold_ready_ms: codegraph.cold_index_ms,
                cold_index_ms: codegraph.cold_index_ms,
                cached_load_ms: codegraph.adapter.load_ms,
                in_memory_prepare_ms: None,
                indexed_files: codegraph.adapter.stats.file_count,
                indexed_units: codegraph.adapter.stats.node_count,
                indexed_unit: "nodes".into(),
                indexed_edges: Some(codegraph.adapter.stats.edge_count),
                persisted_index_bytes: codegraph.persisted_index_bytes,
                source_bytes: None,
                units_per_second: codegraph.adapter.stats.node_count as f64 / cold_seconds,
                source_mib_per_second: None,
            },
            refresh_symbol_latency: None,
            tracks: codegraph
                .adapter
                .tracks
                .iter()
                .map(|track| codegraph_track(track, suite, args.repetitions))
                .collect::<Result<Vec<_>, _>>()?,
        });
    }
    Ok(SuiteReport {
        name: suite.name.clone(),
        repository: suite.repository.clone(),
        commit: suite.commit.clone(),
        systems,
    })
}

fn benchmark_semble(
    suite: &Suite,
    source: &Path,
    repetitions: usize,
    load: impl Fn() -> semble_core::Result<SearchEngine>,
) -> Result<SystemReport, String> {
    let model_started = Instant::now();
    let engine = load().map_err(|error| error.to_string())?;
    let model_load_ms = elapsed_ms(model_started.elapsed());
    let cold_started = Instant::now();
    let stats = engine
        .prepare(source, &[ContentType::Code])
        .map_err(|error| error.to_string())?;
    let cold_duration = cold_started.elapsed();
    let memory_started = Instant::now();
    let memory_stats = engine
        .prepare(source, &[ContentType::Code])
        .map_err(|error| error.to_string())?;
    let in_memory_prepare_ms = elapsed_ms(memory_started.elapsed());
    if memory_stats != stats {
        return Err(format!("{} in-memory index stats changed", suite.name));
    }
    drop(engine);

    let reload_started = Instant::now();
    let engine = load().map_err(|error| error.to_string())?;
    let model_reload_ms = elapsed_ms(reload_started.elapsed());
    let disk_started = Instant::now();
    let disk_stats = engine
        .prepare(source, &[ContentType::Code])
        .map_err(|error| error.to_string())?;
    let disk_index_load_ms = elapsed_ms(disk_started.elapsed());
    if disk_stats != stats {
        return Err(format!("{} persisted index stats changed", suite.name));
    }
    let tracks = vec![
        semble_track(
            &engine,
            source,
            suite,
            "natural_language",
            |query| &query.query,
            repetitions,
        )?,
        semble_track(
            &engine,
            source,
            suite,
            "literal",
            |query| &query.literal_query,
            repetitions,
        )?,
        semble_track(
            &engine,
            source,
            suite,
            "symbol",
            |query| &query.symbol_query,
            repetitions,
        )?,
    ];
    let refresh_symbol_latency = benchmark_refresh_symbol(&engine, source, suite, repetitions)?;
    let persisted_index_bytes = engine
        .persisted_local_index_bytes(source, &[ContentType::Code])
        .map_err(|error| error.to_string())?;
    let cold_seconds = cold_duration.as_secs_f64().max(f64::EPSILON);
    Ok(SystemReport {
        system: "Semble".into(),
        version: env!("CARGO_PKG_VERSION").into(),
        index: IndexMetrics {
            cold_ready_ms: model_load_ms + elapsed_ms(cold_duration),
            cold_index_ms: elapsed_ms(cold_duration),
            cached_load_ms: model_reload_ms + disk_index_load_ms,
            in_memory_prepare_ms: Some(in_memory_prepare_ms),
            indexed_files: stats.file_count,
            indexed_units: stats.chunk_count,
            indexed_unit: "chunks".into(),
            indexed_edges: None,
            persisted_index_bytes,
            source_bytes: Some(stats.source_bytes),
            units_per_second: stats.chunk_count as f64 / cold_seconds,
            source_mib_per_second: Some(stats.source_bytes as f64 / 1_048_576.0 / cold_seconds),
        },
        refresh_symbol_latency: Some(refresh_symbol_latency),
        tracks,
    })
}

fn benchmark_refresh_symbol(
    engine: &SearchEngine,
    source: &Path,
    suite: &Suite,
    repetitions: usize,
) -> Result<metrics::LatencyMetrics, String> {
    let mut samples = Vec::with_capacity(suite.queries.len() * repetitions);
    for case in &suite.queries {
        for _ in 0..repetitions {
            let started = Instant::now();
            engine
                .refresh(source, &[ContentType::Code])
                .map_err(|error| format!("refresh before symbol query {}: {error}", case.id))?;
            engine
                .search(SearchRequest {
                    query: case.symbol_query.clone(),
                    repo: source.to_path_buf(),
                    top_k: TOP_K,
                    max_snippet_lines: Some(0),
                    content: vec![ContentType::Code],
                })
                .map_err(|error| format!("symbol query after refresh {}: {error}", case.id))?;
            samples.push(elapsed_ms(started.elapsed()));
        }
    }
    Ok(metrics::latency(&samples))
}

fn validate_ground_truth(suite: &Suite, source: &Path) -> Result<(), String> {
    for case in &suite.queries {
        for expected in &case.expected {
            let path = source.join(&expected.path);
            let text = fs::read_to_string(&path).map_err(|error| {
                format!(
                    "ground truth {} / {} cannot read {}: {error}",
                    suite.name,
                    case.id,
                    path.display()
                )
            })?;
            let lines = text.lines().count();
            if expected.line > lines {
                return Err(format!(
                    "ground truth {} / {} points past {} lines in {}",
                    suite.name, case.id, lines, expected.path
                ));
            }
        }
    }
    Ok(())
}

fn semble_track(
    engine: &SearchEngine,
    source: &Path,
    suite: &Suite,
    name: &str,
    query_text: fn(&QueryCase) -> &str,
    repetitions: usize,
) -> Result<TrackReport, String> {
    let mut queries = Vec::with_capacity(suite.queries.len());
    let mut samples = Vec::with_capacity(suite.queries.len() * repetitions);
    for case in &suite.queries {
        let (report, durations) =
            benchmark_semble_query(engine, source, case, query_text(case), repetitions)?;
        queries.push(report);
        samples.extend(durations);
    }
    Ok(track_report(name, queries, samples))
}

fn benchmark_semble_query(
    engine: &SearchEngine,
    source: &Path,
    case: &QueryCase,
    query: &str,
    repetitions: usize,
) -> Result<(QueryReport, Vec<f64>), String> {
    let mut samples = Vec::with_capacity(repetitions);
    let first_results = engine
        .search(SearchRequest {
            query: query.to_owned(),
            repo: source.to_path_buf(),
            top_k: TOP_K,
            max_snippet_lines: Some(0),
            content: vec![ContentType::Code],
        })
        .map_err(|error| format!("warm query {}: {error}", case.id))?
        .results;
    for _ in 0..repetitions {
        let started = Instant::now();
        engine
            .search(SearchRequest {
                query: query.to_owned(),
                repo: source.to_path_buf(),
                top_k: TOP_K,
                max_snippet_lines: Some(0),
                content: vec![ContentType::Code],
            })
            .map_err(|error| format!("query {}: {error}", case.id))?;
        samples.push(elapsed_ms(started.elapsed()));
    }
    let summaries = first_results
        .iter()
        .enumerate()
        .map(|(index, result)| summarize_semble(index + 1, result, &case.expected))
        .collect::<Vec<_>>();
    Ok((query_report(case, query, summaries, &samples), samples))
}

fn codegraph_track(
    track: &AdapterTrack,
    suite: &Suite,
    repetitions: usize,
) -> Result<TrackReport, String> {
    let mut samples = Vec::new();
    let mut queries = Vec::with_capacity(track.queries.len());
    let mut remaining: HashMap<_, _> = suite
        .queries
        .iter()
        .map(|case| (case.id.as_str(), case))
        .collect();
    for query in &track.queries {
        let case = remaining.remove(query.id.as_str()).ok_or_else(|| {
            format!(
                "CodeGraph track {} returned an unknown or repeated query id {:?}",
                track.name, query.id
            )
        })?;
        if query.durations_ms.len() != repetitions {
            return Err(format!(
                "CodeGraph track {} returned {} timing samples for query {:?}; expected {}",
                track.name,
                query.durations_ms.len(),
                query.id,
                repetitions
            ));
        }
        if let Some(index) = query
            .durations_ms
            .iter()
            .position(|sample| !sample.is_finite() || *sample < 0.0)
        {
            return Err(format!(
                "CodeGraph track {} returned invalid timing sample {} for query {:?}; expected finite nonnegative milliseconds",
                track.name,
                index + 1,
                query.id
            ));
        }
        let summaries = query
            .results
            .iter()
            .take(TOP_K)
            .enumerate()
            .map(|(index, result)| summarize_codegraph(index + 1, result, &case.expected))
            .collect();
        queries.push(query_report(
            case,
            &query.query,
            summaries,
            &query.durations_ms,
        ));
        samples.extend(query.durations_ms.iter().copied());
    }
    if let Some(id) = remaining.keys().min() {
        return Err(format!(
            "CodeGraph track {} omitted query id {id:?}",
            track.name
        ));
    }
    Ok(track_report(&track.name, queries, samples))
}

fn track_report(name: &str, queries: Vec<QueryReport>, samples: Vec<f64>) -> TrackReport {
    let ranks = queries
        .iter()
        .map(|query| query.first_relevant_rank)
        .collect::<Vec<_>>();
    TrackReport {
        name: name.into(),
        effect: metrics::effect(&ranks),
        query_latency: metrics::latency(&samples),
        queries,
    }
}

fn query_report(
    case: &QueryCase,
    query: &str,
    results: Vec<ResultSummary>,
    samples: &[f64],
) -> QueryReport {
    QueryReport {
        id: case.id.clone(),
        query: query.into(),
        first_relevant_rank: results
            .iter()
            .find(|result| result.relevant)
            .map(|result| result.rank),
        latency: metrics::latency(samples),
        expected: case
            .expected
            .iter()
            .map(|location| format!("{}:{}", location.path, location.line))
            .collect(),
        results,
    }
}

fn summarize_semble(
    rank: usize,
    result: &SearchResult,
    expected: &[ExpectedLocation],
) -> ResultSummary {
    summary(
        rank,
        &result.file_path,
        result.start_line,
        result.end_line,
        result.score,
        expected,
    )
}

fn summarize_codegraph(
    rank: usize,
    result: &AdapterResult,
    expected: &[ExpectedLocation],
) -> ResultSummary {
    let mut output = summary(
        rank,
        &result.path,
        result.start_line,
        result.end_line,
        result.score,
        expected,
    );
    if let Some(lines) = result.lines.as_ref() {
        output.relevant = expected.iter().any(|location| {
            same_source_path(&location.path, &result.path) && lines.contains(&location.line)
        });
    }
    output
}

// Compare the same path grammar used to open the ground truth, without filesystem I/O.
// Path equality handles repeated separators and inner dots; drop a leading dot as well.
fn same_source_path(left: &str, right: &str) -> bool {
    fn without_leading_dot(path: &str) -> &Path {
        let path = Path::new(path);
        path.strip_prefix(".").unwrap_or(path)
    }
    left == right || without_leading_dot(left) == without_leading_dot(right)
}

fn summary(
    rank: usize,
    path: &str,
    start_line: usize,
    end_line: usize,
    score: f32,
    expected: &[ExpectedLocation],
) -> ResultSummary {
    ResultSummary {
        rank,
        path: path.into(),
        start_line,
        end_line,
        score,
        relevant: expected.iter().any(|location| {
            same_source_path(&location.path, path)
                && start_line <= location.line
                && location.line <= end_line
        }),
    }
}

fn overall(suites: &[SuiteReport]) -> Vec<OverallReport> {
    let systems = suites
        .iter()
        .flat_map(|suite| suite.systems.iter().map(|system| system.system.as_str()))
        .collect::<BTreeSet<_>>();
    systems
        .into_iter()
        .flat_map(|system_name| {
            TRACKS.into_iter().map(move |track_name| {
                let ranks = suites
                    .iter()
                    .filter_map(|suite| {
                        suite
                            .systems
                            .iter()
                            .find(|system| system.system == system_name)
                    })
                    .filter_map(|system| {
                        system.tracks.iter().find(|track| track.name == track_name)
                    })
                    .flat_map(|track| track.queries.iter().map(|query| query.first_relevant_rank))
                    .collect::<Vec<_>>();
                OverallReport {
                    system: system_name.into(),
                    track: track_name.into(),
                    effect: metrics::effect(&ranks),
                }
            })
        })
        .collect()
}

fn elapsed_ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1_000.0
}

#[cfg(test)]
fn directory_size(path: &Path) -> Result<u64, String> {
    if !path.exists() {
        return Ok(0);
    }
    let mut total = 0_u64;
    let mut pending = vec![path.to_path_buf()];
    while let Some(directory) = pending.pop() {
        for entry in fs::read_dir(&directory)
            .map_err(|error| format!("read {}: {error}", directory.display()))?
        {
            let entry = entry.map_err(|error| format!("read directory entry: {error}"))?;
            let metadata = entry
                .metadata()
                .map_err(|error| format!("inspect {}: {error}", entry.path().display()))?;
            if metadata.is_dir() {
                pending.push(entry.path());
            } else if metadata.is_file() {
                total = total.saturating_add(metadata.len());
            }
        }
    }
    Ok(total)
}

fn remove_indexes(cache_dir: &Path) -> Result<(), String> {
    let indexes = cache_dir.join("indexes");
    if indexes.file_name().and_then(|name| name.to_str()) != Some("indexes") {
        return Err(format!(
            "refusing to remove unexpected path {}",
            indexes.display()
        ));
    }
    if indexes.exists() {
        fs::remove_dir_all(&indexes)
            .map_err(|error| format!("reset benchmark indexes {}: {error}", indexes.display()))?;
    }
    Ok(())
}

fn write_report(json: &Path, markdown: &Path, report: &BenchmarkReport) -> Result<(), String> {
    let encoded = serde_json::to_vec_pretty(report)
        .map_err(|error| format!("serialize benchmark report: {error}"))?;
    report_output::write_both(json, markdown, &encoded, &report::markdown(report))
}

fn rustc_version() -> String {
    Command::new("rustc")
        .arg("--version")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .unwrap_or_else(|| "unknown".into())
}

struct Args {
    cases_dir: PathBuf,
    sources_dir: PathBuf,
    codegraph_sources_dir: PathBuf,
    cache_dir: PathBuf,
    json: PathBuf,
    markdown: PathBuf,
    codegraph_adapter: PathBuf,
    codegraph: String,
    quality_gates: PathBuf,
    sources: HashMap<String, PathBuf>,
    repetitions: usize,
    reset_indexes: bool,
    check: bool,
    semble_only: bool,
    help: bool,
}

impl Args {
    fn parse() -> Result<Self, String> {
        let root =
            env::current_dir().map_err(|error| format!("read current directory: {error}"))?;
        let mut parsed = Self {
            cases_dir: root.join("support/benchmarks/semble/cases"),
            sources_dir: root.join("target/semble-benchmark-sources"),
            codegraph_sources_dir: root.join("target/semble-benchmark-codegraph-sources"),
            cache_dir: root.join("target/semble-benchmark-cache"),
            json: root.join("support/benchmarks/semble/results/latest.json"),
            markdown: root.join("support/benchmarks/semble/results/latest.md"),
            codegraph_adapter: root.join("support/benchmarks/semble/codegraph_adapter.cjs"),
            codegraph: "codegraph".into(),
            quality_gates: root.join("support/benchmarks/semble/quality-gates.json"),
            sources: HashMap::new(),
            repetitions: 5,
            reset_indexes: true,
            check: false,
            semble_only: false,
            help: false,
        };
        let mut arguments = env::args().skip(1);
        while let Some(argument) = arguments.next() {
            match argument.as_str() {
                "--cases-dir" => parsed.cases_dir = value(&mut arguments, &argument)?.into(),
                "--sources-dir" => parsed.sources_dir = value(&mut arguments, &argument)?.into(),
                "--codegraph-sources-dir" => {
                    parsed.codegraph_sources_dir = value(&mut arguments, &argument)?.into()
                }
                "--cache-dir" => parsed.cache_dir = value(&mut arguments, &argument)?.into(),
                "--json" => parsed.json = value(&mut arguments, &argument)?.into(),
                "--markdown" => parsed.markdown = value(&mut arguments, &argument)?.into(),
                "--codegraph" => parsed.codegraph = value(&mut arguments, &argument)?,
                "--codegraph-adapter" => {
                    parsed.codegraph_adapter = value(&mut arguments, &argument)?.into()
                }
                "--quality-gates" => {
                    parsed.quality_gates = value(&mut arguments, &argument)?.into()
                }
                "--source" => {
                    let source = value(&mut arguments, &argument)?;
                    let (name, path) = source
                        .split_once('=')
                        .ok_or_else(|| "--source must be NAME=PATH".to_owned())?;
                    parsed.sources.insert(name.into(), path.into());
                }
                "--repetitions" => {
                    parsed.repetitions = value(&mut arguments, &argument)?
                        .parse()
                        .map_err(|_| "--repetitions must be a positive integer".to_owned())?;
                }
                "--keep-indexes" => parsed.reset_indexes = false,
                "--check" => parsed.check = true,
                "--semble-only" => parsed.semble_only = true,
                "-h" | "--help" => parsed.help = true,
                _ => return Err(format!("unknown argument {argument}")),
            }
        }
        if parsed.repetitions == 0 {
            return Err("--repetitions must be greater than zero".into());
        }
        Ok(parsed)
    }
}

fn value(arguments: &mut impl Iterator<Item = String>, option: &str) -> Result<String, String> {
    arguments
        .next()
        .ok_or_else(|| format!("{option} requires a value"))
}

fn print_help() {
    println!(
        "Semble and CodeGraph React/Vue benchmark\n\n\
         Options:\n\
           --cases-dir PATH       benchmark suite JSON directory\n\
           --sources-dir PATH     managed pinned Git checkouts\n\
           --codegraph-sources-dir PATH  isolated CodeGraph Git worktrees\n\
           --cache-dir PATH       isolated Semble model and index cache\n\
           --codegraph PATH       CodeGraph executable (default: codegraph)\n\
           --codegraph-adapter PATH  CodeGraph JSON adapter script\n\
           --quality-gates PATH   retrieval quality floor configuration\n\
           --source NAME=PATH     use an existing exact-commit checkout\n\
           --repetitions N        warm search repetitions per query (default 5)\n\
           --json PATH            JSON report path\n\
           --markdown PATH        Markdown report path\n\
           --keep-indexes         keep the existing Semble indexes\n\
           --check                fail when Semble misses a quality floor\n\
           --semble-only          skip CodeGraph for fast Semble iteration"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn score_adapter_output(ids: &[&str]) -> Result<TrackReport, String> {
        let one_sample = [1.0];
        let queries: Vec<_> = ids.iter().map(|&id| (id, one_sample.as_slice())).collect();
        score_adapter_output_with_samples(&queries, 1)
    }

    fn score_adapter_output_with_samples(
        inputs: &[(&str, &[f64])],
        repetitions: usize,
    ) -> Result<TrackReport, String> {
        let suite = Suite {
            name: "fixture".into(),
            repository: "local".into(),
            commit: "test".into(),
            queries: ["hit", "miss"]
                .into_iter()
                .map(|id| QueryCase {
                    id: id.into(),
                    query: id.into(),
                    literal_query: id.into(),
                    symbol_query: id.into(),
                    expected: vec![ExpectedLocation {
                        path: "lib.rs".into(),
                        line: 1,
                    }],
                })
                .collect(),
        };
        let queries: Vec<_> = inputs.iter().map(|&(id, durations_ms)| {
            let results = if id == "hit" {
                vec![serde_json::json!({"path":"lib.rs", "startLine":1, "endLine":1, "score":1.0})]
            } else { vec![] };
            serde_json::json!({"id":id, "query":id, "durationsMs":durations_ms, "results":results})
        }).collect();
        let track: AdapterTrack = serde_json::from_value(serde_json::json!({
            "name": "symbol", "queries":queries,
        }))
        .unwrap();
        codegraph_track(&track, &suite, repetitions)
    }

    #[test]
    fn adapter_cannot_omit_queries_from_its_quality_denominator() {
        let result = score_adapter_output(&["hit"]).unwrap_err();
        assert!(
            result.contains("symbol") && result.contains("miss"),
            "{result}"
        );
    }

    #[test]
    fn repeated_adapter_query_cannot_substitute_for_a_missed_query() {
        let result = score_adapter_output(&["hit", "hit"]).unwrap_err();
        assert!(
            result.contains("symbol") && result.contains("hit"),
            "{result}"
        );
    }

    #[test]
    fn no_results_is_a_scored_miss_and_adapter_order_does_not_matter() {
        let report = score_adapter_output(&["miss", "hit"]).unwrap();
        assert_eq!(report.effect.query_count, 2);
        assert_eq!(report.effect.recall_at_1, 0.5);
    }

    fn assert_adapter_latency_count_error(durations_ms: &[f64]) {
        let complete = [4.0, 5.0, 6.0, 7.0, 8.0];
        let error =
            score_adapter_output_with_samples(&[("hit", &complete), ("miss", durations_ms)], 5)
                .expect_err("a partial timing sample vector must not be reported as complete");
        assert_eq!(
            error,
            format!(
                "CodeGraph track symbol returned {} timing samples for query \"miss\"; expected 5",
                durations_ms.len()
            )
        );
    }

    #[test]
    fn adapter_latency_rejects_empty_samples() {
        assert_adapter_latency_count_error(&[]);
    }

    #[test]
    fn adapter_latency_rejects_short_samples() {
        assert_adapter_latency_count_error(&[4.0]);
    }

    #[test]
    fn adapter_latency_rejects_excess_samples() {
        assert_adapter_latency_count_error(&[3.0, 4.0, 5.0, 6.0, 7.0, 8.0]);
    }

    #[test]
    fn adapter_latency_accepts_complete_samples_for_hit_and_miss() {
        let miss = [4.0, 5.0, 6.0, 7.0, 8.0];
        let hit = [0.0, 4.0, 6.0, 8.0, 12.0];
        let report =
            score_adapter_output_with_samples(&[("miss", &miss), ("hit", &hit)], 5).unwrap();
        assert_eq!(report.effect.query_count, 2);
        assert_eq!(report.effect.recall_at_1, 0.5);
        assert_eq!(report.query_latency.samples, 10);
        assert_eq!(report.query_latency.mean_ms, 6.0);
        assert_eq!(report.query_latency.p50_ms, 6.0);
        assert_eq!(report.query_latency.p95_ms, 12.0);
        assert_eq!(report.queries[0].id, "miss");
        assert_eq!(report.queries[0].first_relevant_rank, None);
        assert_eq!(report.queries[0].latency.samples, 5);
        assert_eq!(report.queries[0].latency.p50_ms, 6.0);
        assert_eq!(report.queries[1].id, "hit");
        assert_eq!(report.queries[1].first_relevant_rank, Some(1));
        assert_eq!(report.queries[1].latency.samples, 5);
        assert_eq!(report.queries[1].latency.min_ms, 0.0);
    }

    #[test]
    fn relevance_requires_path_and_line_overlap() {
        let expected = [ExpectedLocation {
            path: "src/lib.rs".into(),
            line: 15,
        }];
        assert!(summary(1, "src/lib.rs", 10, 20, 1.0, &expected).relevant);
        assert!(!summary(1, "src/lib.rs", 16, 20, 1.0, &expected).relevant);
        assert!(!summary(1, "src/other.rs", 10, 20, 1.0, &expected).relevant);
    }

    fn score_adapter_top_k(result_count: usize, relevant_rank: Option<usize>) -> TrackReport {
        let suite = Suite {
            name: "top-k-fixture".into(),
            repository: "local".into(),
            commit: "test".into(),
            queries: vec![QueryCase {
                id: "q1".into(),
                query: "marker".into(),
                literal_query: "marker text".into(),
                symbol_query: "marker".into(),
                expected: vec![ExpectedLocation {
                    path: "target.rs".into(),
                    line: 1,
                }],
            }],
        };
        let track = AdapterTrack {
            name: "symbol".into(),
            queries: vec![codegraph::AdapterQuery {
                id: "q1".into(),
                query: "marker".into(),
                durations_ms: vec![2.0],
                results: (1..=result_count)
                    .map(|rank| AdapterResult {
                        path: if relevant_rank == Some(rank) {
                            "target.rs".into()
                        } else {
                            format!("fixture-{rank}.rs")
                        },
                        start_line: 1,
                        end_line: 1,
                        score: 1.0 / rank as f32,
                        lines: None,
                    })
                    .collect(),
            }],
        };
        codegraph_track(&track, &suite, 1).unwrap()
    }

    fn assert_adapter_top_k_window(result_count: usize, relevant_rank: Option<usize>) {
        let report = score_adapter_top_k(result_count, relevant_rank);
        let expected_count = result_count.min(TOP_K);
        let expected_rank = relevant_rank.filter(|rank| *rank <= expected_count);
        assert_eq!(report.effect.query_count, 1);
        assert_eq!(report.query_latency.samples, 1);
        assert_eq!(report.query_latency.mean_ms, 2.0);
        assert_eq!(report.queries.len(), 1);
        let query = &report.queries[0];
        assert_eq!(query.first_relevant_rank, expected_rank);
        assert_eq!(query.results.len(), expected_count);
        assert_eq!(query.latency.samples, 1);
        for (index, result) in query.results.iter().enumerate() {
            let rank = index + 1;
            let relevant = Some(rank) == expected_rank;
            assert_eq!(result.rank, rank);
            let expected_path = if relevant {
                "target.rs".to_owned()
            } else {
                format!("fixture-{rank}.rs")
            };
            assert_eq!(result.path, expected_path);
            assert_eq!(result.start_line, 1);
            assert_eq!(result.end_line, 1);
            assert_eq!(result.score, 1.0 / rank as f32);
            assert_eq!(result.relevant, relevant);
        }
        let expected_recall = if expected_rank.is_some() { 1.0 } else { 0.0 };
        let expected_mrr = expected_rank.map_or(0.0, |rank| 1.0 / rank as f64);
        let expected_ndcg = expected_rank.map_or(0.0, |rank| 1.0 / (rank as f64 + 1.0).log2());
        assert_eq!(report.effect.recall_at_10, expected_recall);
        assert_eq!(report.effect.mrr_at_10, expected_mrr);
        assert_eq!(report.effect.ndcg_at_10, expected_ndcg);
    }

    #[test]
    fn adapter_top_k_does_not_show_a_hit_outside_the_evaluation_window() {
        assert_adapter_top_k_window(TOP_K + 1, Some(TOP_K + 1));
    }

    #[test]
    fn adapter_top_k_preserves_the_final_in_window_hit_and_original_prefix() {
        assert_adapter_top_k_window(TOP_K + 2, Some(TOP_K));
    }

    #[test]
    fn adapter_top_k_preserves_empty_short_and_exact_length_results() {
        for (count, hit) in [(0, None), (3, Some(2)), (TOP_K, Some(TOP_K)), (TOP_K, None)] {
            assert_adapter_top_k_window(count, hit);
        }
    }

    fn empty_report() -> BenchmarkReport {
        BenchmarkReport {
            schema_version: 4,
            generated_at_unix_seconds: 0,
            environment: Environment {
                os: "test".into(),
                architecture: "test".into(),
                rustc: "test".into(),
            },
            configuration: Configuration {
                top_k: 1,
                repetitions: 1,
                tracks: Vec::new(),
                relevance: String::new(),
            },
            overall: Vec::new(),
            suites: Vec::new(),
        }
    }

    #[test]
    fn report_destinations_must_be_distinct_before_writing() {
        let dir = tempfile::tempdir().unwrap();
        let json = dir.path().join("report");
        let alias = dir.path().join("other-name");
        let original = b"existing report\x00kept byte-for-byte";
        fs::write(&json, original).unwrap();
        fs::hard_link(&json, &alias).unwrap();
        for other in [&json, &alias] {
            assert!(write_report(&json, other, &empty_report()).is_err());
            assert_eq!(fs::read(&json).unwrap(), original);
            assert_eq!(fs::read(other).unwrap(), original);
        }
    }

    #[test]
    fn failing_to_open_markdown_keeps_existing_json() {
        let dir = tempfile::tempdir().unwrap();
        let json = dir.path().join("report.json");
        fs::write(&json, b"prior report").unwrap();
        assert!(write_report(&json, dir.path(), &empty_report()).is_err());
        assert_eq!(fs::read(&json).unwrap(), b"prior report");
    }

    #[test]
    fn distinct_reports_are_written_in_their_requested_formats() {
        let dir = tempfile::tempdir().unwrap();
        let json = dir.path().join("nested/report.json");
        let md = dir.path().join("report.md");
        fs::write(&md, "outdated".repeat(1024)).unwrap();
        let report = empty_report();
        write_report(&json, &md, &report).unwrap();
        assert_eq!(
            fs::read(json).unwrap(),
            serde_json::to_vec_pretty(&report).unwrap()
        );
        assert_eq!(fs::read_to_string(md).unwrap(), report::markdown(&report));
    }

    #[test]
    fn directory_size_sums_nested_files() {
        let directory = tempfile::tempdir().unwrap();
        fs::create_dir(directory.path().join("nested")).unwrap();
        fs::write(directory.path().join("one"), [1_u8, 2]).unwrap();
        fs::write(directory.path().join("nested/two"), [3_u8, 4, 5]).unwrap();
        assert_eq!(directory_size(directory.path()).unwrap(), 5);
    }
}
