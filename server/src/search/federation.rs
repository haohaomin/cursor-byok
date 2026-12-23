//! Aggregates and ranks results from search sources.
use std::{cmp::Ordering, collections::HashMap};

use futures_util::future::join_all;

use crate::store::Store;

use super::{catalog, SearchEngine, SearchHit};

const RRF_K: f64 = 60.0;
const MAX_RESULTS: usize = 15;

#[derive(Clone)]
pub struct WebSearch {
    client: SearchClient,
    engines: Vec<SearchEngine>,
}

#[derive(Clone)]
enum SearchClient {
    Managed(Store),
    Direct(reqwest::Client),
}

#[derive(Debug, thiserror::Error)]
#[error("web search failed: {0}")]
pub struct SearchError(String);

impl WebSearch {
    pub fn built_in() -> Self {
        Self::with_engines(catalog::engines())
    }

    pub(crate) fn managed(store: Store) -> Self {
        Self {
            client: SearchClient::Managed(store),
            engines: catalog::engines(),
        }
    }

    pub fn with_engines<I, E>(engines: I) -> Self
    where
        I: IntoIterator<Item = E>,
        E: Into<SearchEngine>,
    {
        Self {
            client: SearchClient::Direct(
                reqwest::Client::builder()
                    .http1_only()
                    .build()
                    .expect("build search client"),
            ),
            engines: engines.into_iter().map(Into::into).collect(),
        }
    }

    pub fn engine_ids(&self) -> Vec<&'static str> {
        self.engines.iter().map(SearchEngine::id).collect()
    }

    pub async fn search(&self, query: &str) -> Result<Vec<SearchHit>, SearchError> {
        let query = query.trim();
        if query.is_empty() {
            return Err(SearchError("query is empty".into()));
        }
        let client = match &self.client {
            SearchClient::Managed(store) => crate::network::client(store)
                .await
                .map_err(|error| SearchError(format!("HTTP client failed: {error}")))?,
            SearchClient::Direct(client) => client.clone(),
        };
        let responses = join_all(
            self.engines
                .iter()
                .map(|engine| engine.search(&client, query)),
        )
        .await;
        let mut merged = HashMap::<String, SearchHit>::new();
        let mut failures = Vec::new();
        for (engine, response) in self.engines.iter().zip(responses) {
            match response {
                Ok(results) if !results.is_empty() => {
                    tracing::debug!(
                        engine = engine.id(),
                        results = results.len(),
                        "search engine completed"
                    );
                    merge(&mut merged, engine.id(), results)
                }
                Ok(_) => {
                    tracing::debug!(engine = engine.id(), "search engine returned no results");
                    failures.push(format!("{} (no results)", engine.id()));
                }
                Err(error) => {
                    tracing::warn!(engine = engine.id(), %error, "search engine failed");
                    failures.push(format!("{} ({error})", engine.id()));
                }
            }
        }
        if merged.is_empty() {
            return Err(SearchError(format!(
                "no results from engines: {}",
                failures.join(", ")
            )));
        }
        let mut results = merged.into_values().collect::<Vec<_>>();
        results.sort_by(|left, right| {
            right
                .score
                .partial_cmp(&left.score)
                .unwrap_or(Ordering::Equal)
                .then_with(|| left.url.cmp(&right.url))
        });
        results.truncate(MAX_RESULTS);
        Ok(results)
    }
}

impl Default for WebSearch {
    fn default() -> Self {
        Self::built_in()
    }
}

fn merge(merged: &mut HashMap<String, SearchHit>, engine: &'static str, results: Vec<SearchHit>) {
    for (rank, mut result) in results.into_iter().enumerate() {
        let score = 1.0 / (RRF_K + rank as f64 + 1.0);
        match merged.get_mut(&result.url) {
            Some(existing) => {
                // Reciprocal Rank Fusion sums one term per ranked list. One
                // engine listing a URL more than once is still one list, so
                // only its best rank counts; a later repeat contributes
                // nothing but its snippet.
                if !existing.engines.contains(&engine) {
                    existing.score += score;
                    existing.engines.push(engine);
                }
                if result.chunk.len() > existing.chunk.len() {
                    existing.chunk = result.chunk;
                }
            }
            None => {
                result.score = score;
                merged.insert(result.url.clone(), result);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        search::HtmlEngine,
        store::{ProxyMode, ProxySettingsInput},
    };

    fn test_engine(id: &'static str) -> SearchEngine {
        HtmlEngine::new(
            id,
            format!("http://search.invalid/{id}?q={{query}}"),
            ".item",
            "a",
            "a",
            ".snippet",
        )
        .into()
    }

    async fn set_test_proxy(store: &Store, label: &'static str) -> tokio::task::JoinHandle<()> {
        use axum::{
            http::{StatusCode, Uri},
            Router,
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        store
            .set_proxy_settings(ProxySettingsInput {
                mode: ProxyMode::Custom,
                address: format!("http://{}", listener.local_addr().unwrap()),
                ..Default::default()
            })
            .await
            .unwrap();
        let router = Router::new().fallback(move |uri: Uri| async move {
            assert_eq!(uri.host(), Some("search.invalid"));
            assert_eq!(uri.query(), Some("q=private-query"));
            match uri.path() {
                "/empty" => (StatusCode::OK, String::new()),
                "/down" => (StatusCode::SERVICE_UNAVAILABLE, "private-body".into()),
                "/duckduckgo" => (
                    StatusCode::ACCEPTED,
                    r#"<form id="challenge-form">private-body</form>"#.into(),
                ),
                "/working" => (StatusCode::OK, format!(
                    r#"<div class="item"><a href="https://example.org/result">{label}</a></div>"#
                )),
                _ => panic!("unexpected engine"),
            }
        });
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() })
    }

    #[tokio::test]
    async fn managed_search_uses_the_current_proxy_and_keeps_partial_results() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("search.db").display()
        ))
        .await
        .unwrap();
        let mut web = WebSearch::managed(store.clone());
        web.engines = vec![
            test_engine("down"),
            test_engine("duckduckgo"),
            test_engine("working"),
        ];
        for label in ["first", "second"] {
            let proxy = set_test_proxy(&store, label).await;
            let hits = web.search("private-query").await.unwrap();
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].title, label);
            assert_eq!(hits[0].engines, ["working"]);
            proxy.abort();
        }
    }

    #[tokio::test]
    async fn managed_search_distinguishes_empty_results_from_http_errors() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::connect(&format!(
            "sqlite://{}",
            directory.path().join("search.db").display()
        ))
        .await
        .unwrap();
        let proxy = set_test_proxy(&store, "unused").await;
        let mut web = WebSearch::managed(store);
        web.engines = vec![
            test_engine("empty"),
            test_engine("down"),
            test_engine("duckduckgo"),
        ];
        let error = web.search("private-query").await.unwrap_err().to_string();
        proxy.abort();
        assert!(error.contains("down (HTTP 503"), "{error}");
        assert!(error.contains("empty (no results)"), "{error}");
        assert!(
            error.contains("duckduckgo (human verification required)"),
            "{error}"
        );
        assert!(!error.contains("private"));
        assert!(!error.contains("search.invalid"));
    }

    #[tokio::test]
    async fn unreachable_search_engine_does_not_echo_query_or_address() {
        let port = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = port.local_addr().unwrap();
        drop(port);
        let web = WebSearch {
            client: SearchClient::Direct(reqwest::Client::builder().no_proxy().build().unwrap()),
            engines: vec![HtmlEngine::new(
                "local",
                format!("http://{addr}/?q={{query}}"),
                ".item",
                "a",
                "a",
                ".snippet",
            )
            .into()],
        };
        let error = web.search("private-query").await.unwrap_err().to_string();
        assert!(error.contains("local (connection failed)"), "{error}");
        assert!(!error.contains("private-query"));
        assert!(!error.contains("127.0.0.1"));
    }

    fn hit(url: &str, engine: &'static str, chunk: &str) -> SearchHit {
        SearchHit::new("title", url, chunk, vec![engine])
    }

    fn rrf(rank: usize) -> f64 {
        1.0 / (RRF_K + rank as f64 + 1.0)
    }

    #[test]
    fn an_engine_that_lists_one_url_twice_contributes_a_single_rrf_term() {
        let mut merged = HashMap::new();
        merge(
            &mut merged,
            "duckduckgo",
            vec![
                hit("https://example.com/p", "duckduckgo", "short"),
                hit("https://example.com/p", "duckduckgo", "longer snippet"),
            ],
        );

        let entry = &merged["https://example.com/p"];
        assert_eq!(entry.engines, vec!["duckduckgo"]);
        assert_eq!(entry.score, rrf(0));
        assert_eq!(entry.chunk, "longer snippet");
    }

    #[test]
    fn two_engines_that_agree_on_a_url_still_sum_both_ranks() {
        let mut merged = HashMap::new();
        merge(
            &mut merged,
            "google",
            vec![hit("https://example.com/p", "google", "a")],
        );
        merge(
            &mut merged,
            "bing",
            vec![
                hit("https://example.com/other", "bing", "b"),
                hit("https://example.com/p", "bing", "c"),
            ],
        );

        let entry = &merged["https://example.com/p"];
        assert_eq!(entry.engines, vec!["google", "bing"]);
        assert_eq!(entry.score, rrf(0) + rrf(1));
    }

    #[test]
    fn agreement_between_engines_outranks_one_engine_repeating_itself() {
        let mut merged = HashMap::new();
        merge(
            &mut merged,
            "duckduckgo",
            vec![
                hit("https://example.com/repeated", "duckduckgo", "a"),
                hit("https://example.com/repeated", "duckduckgo", "b"),
                hit("https://example.com/agreed", "duckduckgo", "c"),
            ],
        );
        merge(
            &mut merged,
            "brave",
            vec![hit("https://example.com/agreed", "brave", "d")],
        );

        assert!(
            merged["https://example.com/agreed"].score
                > merged["https://example.com/repeated"].score
        );
    }
}
