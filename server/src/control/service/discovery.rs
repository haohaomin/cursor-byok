//! Discovers configured provider model catalogs.
use super::DiscoveredModels;
use crate::{model::ProviderType, Error, Result};
use futures_util::StreamExt;
use reqwest::header::{HeaderName, HeaderValue};
use std::{collections::BTreeSet, time::Duration};
use url::Url;

const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
const MAX_PAGES: usize = 20;
const MAX_MODELS: usize = 5000;

#[cfg(test)]
mod tests;

pub(super) async fn discover_models_from_endpoint(
    client: &reqwest::Client,
    provider_type: ProviderType,
    base_url: &str,
    api_key: &str,
    custom_headers: &serde_json::Value,
) -> Result<DiscoveredModels> {
    let operation = async {
        let mut models = match provider_type {
            ProviderType::OpenAiChat | ProviderType::OpenAiResponses => {
                openai_models(client, base_url, api_key, custom_headers).await?
            }
            ProviderType::Anthropic => {
                anthropic_models(client, base_url, api_key, custom_headers).await?
            }
            ProviderType::Plugin => {
                return Err(Error::Config(
                    "plugin providers discover models through their plugin".into(),
                ))
            }
        };
        models.sort();
        models.dedup();
        Ok(DiscoveredModels { models })
    };
    tokio::time::timeout(DISCOVERY_TIMEOUT, operation)
        .await
        .map_err(|_| Error::Provider("model discovery timed out after 30 seconds".into()))?
}

fn model_discovery_url(base_url: &str) -> Result<Url> {
    let mut url = discovery_base_url(base_url)?;
    if url.host_str().is_none() {
        return Err(Error::Config(
            "model request URL must contain a host".into(),
        ));
    }
    // 在现有路径上追加，而不是整段替换：多数编程套餐的 API 挂在子路径下
    // （/api/anthropic、/coding、/api/paas/v4 等），直接 set_path("/v1/models")
    // 会把这些前缀吃掉，发现请求必然 404
    let path = url.path().trim_end_matches('/');
    let last = path.rsplit('/').next().unwrap_or("");
    let versioned = last.len() > 1
        && last.starts_with('v')
        && last[1..].bytes().all(|byte| byte.is_ascii_digit());
    let new_path = if let Some(parent) = path.strip_suffix("/chat/completions") {
        // 完整请求 URL：剥掉端点段（chat/completions 是两段），换成 models
        format!("{parent}/models")
    } else if let Some(parent) = path
        .strip_suffix("/responses")
        .or_else(|| path.strip_suffix("/messages"))
        .or_else(|| path.strip_suffix("/completions"))
    {
        format!("{parent}/models")
    } else if path.is_empty() {
        "/v1/models".to_string()
    } else if versioned {
        // 已带版本段（/v1、/api/v3、/api/paas/v4）：只补 models
        format!("{path}/models")
    } else {
        format!("{path}/v1/models")
    };
    url.set_path(&new_path);
    url.set_query(None);
    url.set_fragment(None);
    Ok(url)
}

fn model_discovery_urls(base_url: &str) -> Result<Vec<Url>> {
    let mut configured = discovery_base_url(base_url)?;
    let path = configured.path().trim_end_matches('/');
    let tail = path.rsplit('/').next().unwrap_or_default();
    if matches!(tail.to_ascii_lowercase().as_str(), "model" | "models") {
        // This is the explicitly configured catalog, not a path derived from
        // an inference URL. Keep its filters on this endpoint only.
        configured.set_fragment(None);
        return Ok(vec![configured]);
    }

    let primary = model_discovery_url(base_url)?;
    let versioned = tail.len() > 1
        && tail.starts_with('v')
        && tail[1..].bytes().all(|byte| byte.is_ascii_digit());
    let complete_request_url = [
        "/chat/completions",
        "/responses",
        "/messages",
        "/completions",
    ]
    .iter()
    .any(|suffix| path.to_ascii_lowercase().ends_with(suffix));
    if versioned || complete_request_url {
        return Ok(vec![primary]);
    }

    let Some(prefix) = primary.path().strip_suffix("/v1/models") else {
        return Ok(vec![primary]);
    };
    let mut fallback = primary.clone();
    fallback.set_path(&format!("{prefix}/models"));
    Ok(vec![primary, fallback])
}

fn discovery_base_url(base_url: &str) -> Result<Url> {
    let mut url = Url::parse(base_url)
        .map_err(|error| Error::Config(format!("invalid model request URL: {error}")))?;
    let scheme = match url.scheme() {
        "ws" => Some("http"),
        "wss" => Some("https"),
        _ => None,
    };
    if let Some(scheme) = scheme {
        url.set_scheme(scheme).expect("special URL scheme");
        // The HTTP catalog is not the exact configured WebSocket target.
        url.set_query(None);
    }
    Ok(url)
}

async fn openai_models(
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    custom_headers: &serde_json::Value,
) -> Result<Vec<String>> {
    let mut last_error = None;
    for url in model_discovery_urls(base_url)? {
        match openai_models_at(client, url, api_key, custom_headers).await {
            Ok(models) => return Ok(models),
            Err(error) if missing_endpoint(&error) => last_error = Some(error),
            Err(error) => return Err(error),
        }
    }
    Err(last_error.unwrap_or_else(|| Error::Provider("no model discovery URL available".into())))
}

async fn openai_models_at(
    client: &reqwest::Client,
    url: Url,
    api_key: &str,
    custom_headers: &serde_json::Value,
) -> Result<Vec<String>> {
    let mut request = client.get(url);
    if !api_key.is_empty() {
        request = request.bearer_auth(api_key);
    }
    let body = read_page(apply_discovery_headers(request, custom_headers)?).await?;
    model_ids(body.get("data").unwrap_or(&body))
}

async fn anthropic_models(
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    custom_headers: &serde_json::Value,
) -> Result<Vec<String>> {
    let mut last_error = None;
    for url in model_discovery_urls(base_url)? {
        match anthropic_models_at(client, url, api_key, custom_headers).await {
            Ok(models) => return Ok(models),
            Err(error) if missing_endpoint(&error) => last_error = Some(error),
            Err(error) => return Err(error),
        }
    }
    Err(last_error.unwrap_or_else(|| Error::Provider("no model discovery URL available".into())))
}

async fn anthropic_models_at(
    client: &reqwest::Client,
    mut url: Url,
    api_key: &str,
    custom_headers: &serde_json::Value,
) -> Result<Vec<String>> {
    // Pagination always belongs to discovery; otherwise an explicit URL
    // containing an old cursor or limit can send duplicate parameters.
    fn pagination_key(key: &str) -> bool {
        matches!(key, "limit" | "after_id" | "before_id")
    }
    if url.query_pairs().any(|(key, _)| pagination_key(&key)) {
        let filters: Vec<_> = url
            .query_pairs()
            .into_owned()
            .filter(|(key, _)| !pagination_key(key))
            .collect();
        url.query_pairs_mut().clear().extend_pairs(filters);
    }
    let mut after_id = None::<String>;
    let mut found = BTreeSet::new();
    let mut cursors = BTreeSet::new();
    for page in 0..MAX_PAGES {
        let mut request = client
            .get(url.clone())
            .query(&[("limit", "100")])
            .header("anthropic-version", "2023-06-01");
        if !api_key.is_empty() {
            request = request.header("x-api-key", api_key);
        }
        if let Some(after_id) = &after_id {
            request = request.query(&[("after_id", after_id)]);
        }
        let body = read_page(apply_discovery_headers(request, custom_headers)?)
            .await
            .map_err(|error| {
                if page == 0 {
                    error
                } else {
                    // An error after a successful first page must not restart discovery
                    // against a different endpoint and silently return another catalog.
                    Error::Provider(format!("model discovery pagination failed: {error}"))
                }
            })?;
        found.extend(model_ids(body.get("data").unwrap_or(&body))?);
        if found.len() > MAX_MODELS {
            return Err(Error::Provider(
                "model discovery exceeded the model limit (5000)".into(),
            ));
        }
        let has_more = match body.get("has_more") {
            Some(serde_json::Value::Bool(value)) => *value,
            None | Some(serde_json::Value::Null) => false,
            _ => {
                return Err(Error::Provider(
                    "model discovery has_more must be a boolean".into(),
                ))
            }
        };
        if !has_more {
            return Ok(found.into_iter().collect());
        }
        after_id = body
            .get("last_id")
            .and_then(serde_json::Value::as_str)
            .filter(|value| !value.trim().is_empty())
            .map(str::to_owned);
        let Some(cursor) = &after_id else {
            return Err(Error::Provider(
                "Anthropic model response has_more without last_id".into(),
            ));
        };
        if !cursors.insert(cursor.clone()) {
            return Err(Error::Provider(
                "model discovery returned a repeated pagination cursor".into(),
            ));
        }
    }
    Err(Error::Provider(
        "model discovery exceeded the page limit (20)".into(),
    ))
}

fn model_ids(value: &serde_json::Value) -> Result<Vec<String>> {
    let items = value
        .as_array()
        .ok_or_else(|| Error::Provider("model discovery returned no model array".into()))?;
    if items.len() > MAX_MODELS {
        return Err(Error::Provider(
            "model discovery exceeded the model limit (5000)".into(),
        ));
    }
    items
        .iter()
        .map(|item| {
            let id = match item {
                serde_json::Value::String(id) => Some(id.as_str()),
                serde_json::Value::Object(object) => object
                    .get("id")
                    .or_else(|| object.get("name"))
                    .and_then(serde_json::Value::as_str),
                _ => None,
            };
            id.filter(|id| !id.trim().is_empty())
                .map(str::to_owned)
                .ok_or_else(|| {
                    Error::Provider("model discovery returned an invalid model ID".into())
                })
        })
        .collect()
}

fn missing_endpoint(error: &Error) -> bool {
    matches!(error, Error::Http(error) if matches!(error.status(), Some(reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::METHOD_NOT_ALLOWED)))
}

async fn read_page(request: reqwest::RequestBuilder) -> Result<serde_json::Value> {
    let response = request
        .send()
        .await
        .map_err(|error| Error::Http(error.without_url()))?;
    if response.status().is_redirection() {
        return Err(Error::Provider(
            "model discovery redirects are not allowed; configure the final API URL".into(),
        ));
    }
    response
        .error_for_status_ref()
        .map_err(|error| Error::Http(error.without_url()))?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RESPONSE_BYTES as u64)
    {
        return Err(Error::Provider(
            "model discovery response exceeded the size limit (4 MiB)".into(),
        ));
    }
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| Error::Http(error.without_url()))?;
        if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(Error::Provider(
                "model discovery response exceeded the size limit (4 MiB)".into(),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body)
        .map_err(|_| Error::Provider("model discovery returned invalid JSON".into()))
}

fn apply_discovery_headers(
    mut request: reqwest::RequestBuilder,
    headers: &serde_json::Value,
) -> Result<reqwest::RequestBuilder> {
    let object = headers
        .as_object()
        .ok_or_else(|| Error::Config("custom headers must be an object".into()))?;
    for (name, value) in object {
        if name.eq_ignore_ascii_case("user-agent") {
            continue;
        }
        let value = value
            .as_str()
            .ok_or_else(|| Error::Config(format!("custom header {name} must be a string")))?;
        let name = HeaderName::try_from(name)
            .map_err(|error| Error::Config(format!("invalid header name: {error}")))?;
        let value = HeaderValue::try_from(value)
            .map_err(|error| Error::Config(format!("invalid header value: {error}")))?;
        request = request.header(name, value);
    }
    Ok(request)
}
