//! Persists independently named channels and their connection settings.
mod backup;
mod models;
mod selection;

use super::{now_ms, Store};
use crate::{
    model::{ModelChannel, ModelChannelCatalog, ModelChannelInput, ModelType},
    Error, Result,
};
use sqlx::{Row, Sqlite, Transaction};
use std::{collections::HashSet, str::FromStr};

const COLUMNS: &str = "channel_id, name, sort_order, model_type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers_json, created_at_ms, updated_at_ms";

impl Store {
    pub async fn model_channels(&self) -> Result<ModelChannelCatalog> {
        let mut tx = self.pool.begin().await?;
        let catalog = read_catalog(&mut tx).await?;
        tx.commit().await?;
        Ok(catalog)
    }

    pub async fn model_channel(&self, id: &str) -> Result<ModelChannel> {
        let mut tx = self.pool.begin().await?;
        let channel = load(&mut tx, id).await?;
        tx.commit().await?;
        Ok(channel)
    }

    pub async fn create_model_channel(&self, input: &ModelChannelInput) -> Result<ModelChannel> {
        let input = input.normalized()?;
        let id = format!("channel_{}", uuid::Uuid::new_v4());
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let order: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM model_channels")
                .fetch_one(&mut *tx)
                .await?;
        insert(&mut tx, &id, &input, order).await?;
        let channel = load(&mut tx, &id).await?;
        tx.commit().await?;
        Ok(channel)
    }

    pub async fn update_model_channel(
        &self,
        id: &str,
        input: &ModelChannelInput,
    ) -> Result<ModelChannel> {
        let input = input.normalized()?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let current = load(&mut tx, id).await?;
        sqlx::query("UPDATE model_channels SET name = ?, model_type = ?, base_url = ?, use_full_url = ?, api_key = ?, openai_endpoint = ?, custom_headers_enabled = ?, custom_headers_json = ?, updated_at_ms = ? WHERE channel_id = ?")
            .bind(&input.name).bind(input.model_type.as_str()).bind(&input.base_url)
            .bind(input.use_full_url).bind(&input.api_key).bind(&input.openai_endpoint)
            .bind(input.custom_headers_enabled).bind(serde_json::to_string(&input.custom_headers)?)
            .bind(now_ms()).bind(id).execute(&mut *tx).await?;
        for hash in current.model_hashes {
            let mut model = super::models::model_in(&mut tx, &hash).await?.to_input();
            input.apply_to(&mut model);
            super::models::update_model_record(&mut tx, &hash, &model).await?;
        }
        let updated = load(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Returns false without changing publication or models if the reviewed
    /// membership no longer matches. Ordering changes do not affect deletion.
    pub async fn delete_model_channel(&self, id: &str, reviewed: &[String]) -> Result<bool> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let channel = load(&mut tx, id).await?;
        if reviewed.len() != channel.model_hashes.len()
            || reviewed.iter().collect::<HashSet<_>>()
                != channel.model_hashes.iter().collect::<HashSet<_>>()
        {
            return Ok(false);
        }
        // Removing the active channel must never expose another channel by accident.
        sqlx::query("UPDATE model_channel_selection SET mode = 'none', channel_id = NULL WHERE channel_id = ?")
            .bind(id).execute(&mut *tx).await?;
        for hash in channel.model_hashes {
            sqlx::query("UPDATE llm_calls SET model_hash = NULL WHERE model_hash = ?")
                .bind(&hash)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM model_configs WHERE model_hash = ?")
                .bind(&hash)
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query("DELETE FROM model_channels WHERE channel_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(true)
    }

    pub async fn reorder_model_channels(&self, ids: &[String]) -> Result<()> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let current: Vec<String> = sqlx::query_scalar("SELECT channel_id FROM model_channels")
            .fetch_all(&mut *tx)
            .await?;
        if ids.len() != current.len()
            || ids.iter().collect::<HashSet<_>>() != current.iter().collect::<HashSet<_>>()
        {
            return Err(Error::Config(
                "channel list changed; refresh before sorting".into(),
            ));
        }
        for (index, id) in ids.iter().enumerate() {
            sqlx::query(
                "UPDATE model_channels SET sort_order = ?, updated_at_ms = ? WHERE channel_id = ?",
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

pub(super) async fn channel_for_model(
    tx: &mut Transaction<'_, Sqlite>,
    hash: &str,
) -> Result<Option<ModelChannel>> {
    let id: Option<String> =
        sqlx::query_scalar("SELECT channel_id FROM model_channel_members WHERE model_hash = ?")
            .bind(hash)
            .fetch_optional(&mut **tx)
            .await?;
    match id {
        Some(id) => Ok(Some(load(tx, &id).await?)),
        None => Ok(None),
    }
}

async fn load(tx: &mut Transaction<'_, Sqlite>, id: &str) -> Result<ModelChannel> {
    let row = sqlx::query(&format!(
        "SELECT {COLUMNS} FROM model_channels WHERE channel_id = ?"
    ))
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| Error::RunNotFound(format!("channel {id}")))?;
    let model_hashes = sqlx::query_scalar("SELECT model_hash FROM model_configs WHERE model_hash IN (SELECT model_hash FROM model_channel_members WHERE channel_id = ?) ORDER BY sort_order, display_name, model_hash")
        .bind(id).fetch_all(&mut **tx).await?;
    Ok(ModelChannel {
        id: row.try_get("channel_id")?,
        sort_order: row.try_get("sort_order")?,
        config: ModelChannelInput {
            name: row.try_get("name")?,
            model_type: ModelType::from_str(row.try_get("model_type")?)?,
            base_url: row.try_get("base_url")?,
            use_full_url: row.try_get("use_full_url")?,
            api_key: row.try_get("api_key")?,
            openai_endpoint: row.try_get("openai_endpoint")?,
            custom_headers_enabled: row.try_get("custom_headers_enabled")?,
            custom_headers: serde_json::from_str(row.try_get("custom_headers_json")?)?,
        },
        model_hashes,
        created_at_ms: row.try_get("created_at_ms")?,
        updated_at_ms: row.try_get("updated_at_ms")?,
    })
}

async fn read_catalog(tx: &mut Transaction<'_, Sqlite>) -> Result<ModelChannelCatalog> {
    let ids: Vec<String> =
        sqlx::query_scalar("SELECT channel_id FROM model_channels ORDER BY sort_order, channel_id")
            .fetch_all(&mut **tx)
            .await?;
    let mut channels = Vec::with_capacity(ids.len());
    for id in ids {
        channels.push(load(tx, &id).await?);
    }
    let selection = selection::read(tx).await?;
    Ok(ModelChannelCatalog {
        channels,
        selection,
    })
}

async fn insert(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
    input: &ModelChannelInput,
    order: i64,
) -> Result<()> {
    let now = now_ms();
    sqlx::query("INSERT INTO model_channels(channel_id, name, sort_order, model_type, base_url, use_full_url, api_key, openai_endpoint, custom_headers_enabled, custom_headers_json, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id).bind(&input.name).bind(order).bind(input.model_type.as_str()).bind(&input.base_url)
        .bind(input.use_full_url).bind(&input.api_key).bind(&input.openai_endpoint)
        .bind(input.custom_headers_enabled).bind(serde_json::to_string(&input.custom_headers)?)
        .bind(now).bind(now).execute(&mut **tx).await?;
    Ok(())
}
