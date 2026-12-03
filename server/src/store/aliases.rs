//! Atomic model-group configuration and member ordering.
mod calls;
mod preferences;
mod settings;

use std::collections::HashSet;

use sqlx::{Row, Sqlite, Transaction};

use super::{now_ms, Store};
use crate::{
    alias::{Alias, AliasInput, AliasSource, AliasTargetInput, ReturnMode, ALIAS_ID_PREFIX},
    Error, Result,
};

const COLUMNS: &str = "alias_id, display_name, description, sort_order, enabled, sticky, return_mode, created_at_ms, updated_at_ms";

impl Store {
    pub async fn aliases(&self) -> Result<Vec<Alias>> {
        let mut tx = self.pool.begin().await?;
        let rows = sqlx::query(&format!(
            "SELECT {COLUMNS} FROM model_aliases ORDER BY sort_order, alias_id"
        ))
        .fetch_all(&mut *tx)
        .await?;
        let mut aliases = Vec::with_capacity(rows.len());
        for row in rows {
            aliases.push(decode_alias(&mut tx, row).await?);
        }
        tx.commit().await?;
        Ok(aliases)
    }

    pub async fn alias(&self, id: &str) -> Result<Option<Alias>> {
        let mut tx = self.pool.begin().await?;
        let result = load_alias(&mut tx, id).await?;
        tx.commit().await?;
        Ok(result)
    }

    pub async fn create_alias(&self, input: &AliasInput) -> Result<Alias> {
        let input = crate::alias::normalize(input)?;
        let id = format!("{ALIAS_ID_PREFIX}{}", uuid::Uuid::new_v4());
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let now = now_ms();
        sqlx::query("INSERT INTO model_aliases(alias_id, display_name, description, sort_order, enabled, sticky, return_mode, created_at_ms, updated_at_ms)
            VALUES (?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM model_aliases), ?, ?, ?, ?, ?)")
            .bind(&id).bind(&input.display_name).bind(&input.description).bind(input.enabled)
            .bind(input.sticky).bind(input.return_mode.as_str()).bind(now).bind(now)
            .execute(&mut *tx).await?;
        save_targets(&mut tx, &id, &[], &input.targets).await?;
        let saved = load_alias(&mut tx, &id)
            .await?
            .expect("inserted group exists");
        tx.commit().await?;
        Ok(saved)
    }

    pub async fn update_alias(&self, id: &str, input: &AliasInput) -> Result<Alias> {
        let input = crate::alias::normalize(input)?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let current = load_alias(&mut tx, id)
            .await?
            .ok_or_else(|| Error::RunNotFound(format!("model group {id}")))?;
        sqlx::query("UPDATE model_aliases SET display_name = ?, description = ?, enabled = ?, sticky = ?, return_mode = ?, updated_at_ms = ? WHERE alias_id = ?")
            .bind(&input.display_name).bind(&input.description).bind(input.enabled).bind(input.sticky)
            .bind(input.return_mode.as_str()).bind(now_ms()).bind(id).execute(&mut *tx).await?;
        save_targets(&mut tx, id, &current.config.targets, &input.targets).await?;
        let saved = load_alias(&mut tx, id)
            .await?
            .expect("updated group exists");
        tx.commit().await?;
        Ok(saved)
    }

    pub async fn delete_alias(&self, id: &str) -> Result<()> {
        let _write = self.writes.lock().await;
        if sqlx::query("DELETE FROM model_aliases WHERE alias_id = ?")
            .bind(id)
            .execute(&self.pool)
            .await?
            .rows_affected()
            == 0
        {
            return Err(Error::RunNotFound(format!("model group {id}")));
        }
        Ok(())
    }

    pub async fn reorder_aliases(&self, ids: &[String]) -> Result<()> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let current: Vec<String> = sqlx::query_scalar("SELECT alias_id FROM model_aliases")
            .fetch_all(&mut *tx)
            .await?;
        let requested = ids.iter().collect::<HashSet<_>>();
        if requested.len() != ids.len() || requested != current.iter().collect() {
            return Err(Error::Config(
                "model groups changed; refresh before reordering".into(),
            ));
        }
        for (index, id) in ids.iter().enumerate() {
            sqlx::query(
                "UPDATE model_aliases SET sort_order = ?, updated_at_ms = ? WHERE alias_id = ?",
            )
            .bind(index as i64)
            .bind(now_ms())
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }
}

async fn save_targets(
    tx: &mut Transaction<'_, Sqlite>,
    alias_id: &str,
    current: &[AliasTargetInput],
    requested: &[AliasTargetInput],
) -> Result<()> {
    // IDs identify a source, not a mutable slot. A source change is a new member
    // so an in-flight answer cannot give a different source its old preference.
    for target in requested {
        if let Some(id) = &target.id {
            let previous = current
                .iter()
                .find(|old| old.id.as_ref() == Some(id))
                .ok_or_else(|| {
                    Error::Config("unknown model group member; refresh before editing".into())
                })?;
            if previous.source != target.source {
                return Err(Error::Config(
                    "a changed source requires a new model group member".into(),
                ));
            }
        }
    }
    let retained = requested
        .iter()
        .filter_map(|target| target.id.as_deref())
        .collect::<HashSet<_>>();
    for old in current {
        let id = old.id.as_deref().expect("persisted member has an ID");
        if !retained.contains(id) {
            sqlx::query("DELETE FROM model_alias_targets WHERE alias_id = ? AND target_id = ?")
                .bind(alias_id)
                .bind(id)
                .execute(&mut **tx)
                .await?;
        }
    }
    // Vacate final positions before assigning the new order; UNIQUE remains
    // enforced throughout, including swaps and rollback after an invalid FK.
    sqlx::query("UPDATE model_alias_targets SET sort_order = sort_order + ? WHERE alias_id = ?")
        .bind((current.len() + requested.len() + 1) as i64)
        .bind(alias_id)
        .execute(&mut **tx)
        .await?;
    for (index, target) in requested.iter().enumerate() {
        if let Some(id) = &target.id {
            sqlx::query("UPDATE model_alias_targets SET sort_order = ?, enabled = ? WHERE alias_id = ? AND target_id = ?")
                .bind(index as i64).bind(target.enabled).bind(alias_id).bind(id).execute(&mut **tx).await?;
        } else {
            let (kind, hash, plugin) = match &target.source {
                AliasSource::Api { model_hash } => ("api", model_hash.as_deref(), None),
                AliasSource::Plugin { model_id } => ("plugin", None, Some(model_id.as_str())),
            };
            if let Some(hash) = hash {
                let exists: bool = sqlx::query_scalar(
                    "SELECT EXISTS(SELECT 1 FROM model_configs WHERE model_hash = ?)",
                )
                .bind(hash)
                .fetch_one(&mut **tx)
                .await?;
                if !exists {
                    return Err(Error::Config(
                        "model group API source no longer exists".into(),
                    ));
                }
            }
            sqlx::query("INSERT INTO model_alias_targets(target_id, alias_id, sort_order, enabled, source_type, model_hash, plugin_model_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
                .bind(uuid::Uuid::new_v4().to_string()).bind(alias_id).bind(index as i64)
                .bind(target.enabled).bind(kind).bind(hash).bind(plugin).execute(&mut **tx).await?;
        }
    }
    Ok(())
}

async fn load_alias(tx: &mut Transaction<'_, Sqlite>, id: &str) -> Result<Option<Alias>> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM model_aliases WHERE alias_id = ?"
    ))
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    match row {
        Some(row) => Ok(Some(decode_alias(tx, row).await?)),
        None => Ok(None),
    }
}

async fn decode_alias(
    tx: &mut Transaction<'_, Sqlite>,
    row: sqlx::sqlite::SqliteRow,
) -> Result<Alias> {
    let id: String = row.try_get("alias_id")?;
    let rows = sqlx::query("SELECT target_id, enabled, source_type, model_hash, plugin_model_id FROM model_alias_targets WHERE alias_id = ? ORDER BY sort_order")
        .bind(&id).fetch_all(&mut **tx).await?;
    let targets = rows
        .into_iter()
        .map(|row| {
            let source = match row.try_get::<&str, _>("source_type")? {
                "api" => AliasSource::Api {
                    model_hash: row.try_get("model_hash")?,
                },
                "plugin" => AliasSource::Plugin {
                    model_id: row.try_get("plugin_model_id")?,
                },
                _ => return Err(Error::Store("invalid model group source type".into())),
            };
            Ok(AliasTargetInput {
                id: Some(row.try_get("target_id")?),
                enabled: row.try_get("enabled")?,
                source,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Alias {
        id,
        config: AliasInput {
            display_name: row.try_get("display_name")?,
            description: row.try_get("description")?,
            enabled: row.try_get("enabled")?,
            sticky: row.try_get("sticky")?,
            return_mode: match row.try_get::<&str, _>("return_mode")? {
                "new_sessions" => ReturnMode::NewSessions,
                "immediate" => ReturnMode::Immediate,
                _ => return Err(Error::Store("invalid model group return mode".into())),
            },
            targets,
        },
        sort_order: row.try_get("sort_order")?,
        created_at_ms: row.try_get("created_at_ms")?,
        updated_at_ms: row.try_get("updated_at_ms")?,
    })
}
