//! One atomic gateway snapshot; public views omit inbound and backend credentials.
use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::{now_ms, Store};
use crate::{Error, Result};

const KEY: &str = "mcp_gateway";
pub const MAX_MCP_BACKENDS: usize = 32;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct McpConfig {
    pub revision: String,
    pub enabled: bool,
    pub token: String,
    pub backends: Vec<McpBackend>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct McpBackend {
    pub id: String,
    pub name: String,
    pub url: String,
    pub enabled: bool,
    pub token: String,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct McpSettings {
    pub revision: String,
    pub enabled: bool,
    pub backends: Vec<McpBackendView>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct McpBackendView {
    pub id: String,
    pub name: String,
    pub url: String,
    pub enabled: bool,
    pub has_token: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpSettingsInput {
    pub revision: String,
    pub enabled: bool,
    #[serde(default)]
    pub rotate_token: bool,
    pub backends: Vec<McpBackendInput>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct McpBackendInput {
    pub id: Option<String>,
    pub name: String,
    pub url: String,
    pub enabled: bool,
    /// Omit to retain the saved credential; an empty string explicitly clears it.
    #[serde(default, deserialize_with = "super::present_string")]
    pub token: Option<String>,
}

impl McpConfig {
    fn view(&self) -> McpSettings {
        McpSettings {
            revision: self.revision.clone(),
            enabled: self.enabled,
            backends: self
                .backends
                .iter()
                .map(|b| McpBackendView {
                    id: b.id.clone(),
                    name: b.name.clone(),
                    url: b.url.clone(),
                    enabled: b.enabled,
                    has_token: !b.token.is_empty(),
                })
                .collect(),
        }
    }
}

fn invalid(message: &str) -> Error {
    Error::Config(message.into())
}

pub(crate) fn mcp_loopback_url(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(name)) => {
            name.trim_end_matches('.').eq_ignore_ascii_case("localhost")
        }
        Some(url::Host::Ipv4(ip)) => ip.is_loopback(),
        Some(url::Host::Ipv6(ip)) => ip.to_canonical().is_loopback(),
        None => false,
    }
}

pub(crate) fn resolve_backend(input: McpBackendInput, saved: &[McpBackend]) -> Result<McpBackend> {
    let name = input.name.trim();
    if name.is_empty()
        || name.len() > 64
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_- .".contains(&b))
    {
        return Err(invalid("MCP backend name must contain 1–64 ASCII letters, digits, spaces, dots, underscores or hyphens"));
    }
    if input.url.len() > 4096 {
        return Err(invalid("MCP backend URL is too long"));
    }
    let url = url::Url::parse(input.url.trim()).map_err(|_| invalid("Invalid MCP backend URL"))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid(
            "MCP backend requires an HTTP(S) URL without user credentials or a fragment",
        ));
    }
    if url.scheme() == "http" && !mcp_loopback_url(&url) {
        return Err(invalid(
            "Remote MCP backends require HTTPS; HTTP is allowed only for loopback addresses",
        ));
    }
    let previous = match input.id.as_ref() {
        Some(id) => Some(
            saved
                .iter()
                .find(|b| &b.id == id)
                .ok_or_else(|| invalid("MCP backend no longer exists; reload settings"))?,
        ),
        None => None,
    };
    let token = match input.token {
        Some(token) => token,
        None => {
            if previous.is_some_and(|b| b.url != url.as_str() && !b.token.is_empty()) {
                return Err(invalid("Changing the MCP backend URL requires explicitly replacing or clearing its credential"));
            }
            previous.map(|b| b.token.clone()).unwrap_or_default()
        }
    };
    if token.len() > 8192 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(invalid(
            "MCP bearer token must be at most 8192 visible ASCII characters without spaces",
        ));
    }
    Ok(McpBackend {
        id: previous
            .map(|b| b.id.clone())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: name.into(),
        url: url.into(),
        enabled: input.enabled,
        token,
    })
}

async fn read<'e>(executor: impl sqlx::Executor<'e, Database = sqlx::Sqlite>) -> Result<McpConfig> {
    let value: Option<String> =
        sqlx::query_scalar("SELECT value_json FROM service_settings WHERE setting_key = ?")
            .bind(KEY)
            .fetch_optional(executor)
            .await?;
    value
        .map(|v| {
            serde_json::from_str(&v)
                .map_err(|_| Error::Store("Invalid MCP gateway settings".into()))
        })
        .unwrap_or_else(|| Ok(McpConfig::default()))
}

impl Store {
    pub(crate) async fn mcp_config(&self) -> Result<McpConfig> {
        read(&self.pool).await
    }

    pub async fn mcp_settings(&self) -> Result<McpSettings> {
        Ok(self.mcp_config().await?.view())
    }

    pub async fn set_mcp_settings(&self, input: McpSettingsInput) -> Result<McpSettings> {
        if input.backends.len() > MAX_MCP_BACKENDS {
            return Err(invalid("At most 32 MCP backends may be configured"));
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let old = read(&mut *tx).await?;
        if input.revision != old.revision {
            return Err(invalid(
                "MCP settings changed; reload settings before saving again",
            ));
        }
        let mut names = BTreeSet::new();
        let mut ids = BTreeSet::new();
        let mut backends = Vec::with_capacity(input.backends.len());
        for input in input.backends {
            let backend = resolve_backend(input, &old.backends)?;
            if !names.insert(backend.name.to_ascii_lowercase()) || !ids.insert(backend.id.clone()) {
                return Err(invalid("MCP backend names and IDs must be unique"));
            }
            backends.push(backend);
        }
        let token = if input.rotate_token || old.token.is_empty() {
            format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            )
        } else {
            old.token
        };
        let config = McpConfig {
            revision: uuid::Uuid::new_v4().to_string(),
            enabled: input.enabled,
            token,
            backends,
        };
        sqlx::query("INSERT INTO service_settings(setting_key, value_json, updated_at_ms) VALUES (?, ?, ?) ON CONFLICT(setting_key) DO UPDATE SET value_json = excluded.value_json, updated_at_ms = excluded.updated_at_ms")
            .bind(KEY).bind(serde_json::to_string(&config)?).bind(now_ms()).execute(&mut *tx).await?;
        tx.commit().await?;
        Ok(config.view())
    }
}
