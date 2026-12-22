//! Snapshot export and atomic additive restore. Conflicts never overwrite settings.
use super::super::models::{insert_model, model_from_row, model_in, MODEL_COLUMNS};
use super::*;
use crate::model::{
    model_hash, normalize_model_input, ModelBackup, ModelChannelBackup, ModelConfigInput,
};
use std::collections::HashMap;

impl Store {
    pub async fn export_model_backup(&self) -> Result<ModelBackup> {
        let mut tx = self.pool.begin().await?;
        let catalog = read_catalog(&mut tx).await?;
        let rows = sqlx::query(&format!("SELECT {MODEL_COLUMNS} FROM model_configs ORDER BY sort_order, display_name, model_hash")).fetch_all(&mut *tx).await?;
        let models = rows
            .into_iter()
            .map(|row| Ok(model_from_row(row)?.to_input()))
            .collect::<Result<Vec<_>>>()?;
        tx.commit().await?;
        Ok(ModelBackup {
            format: "cursor-byok-models".into(),
            version: 2,
            models,
            channels: catalog
                .channels
                .into_iter()
                .map(|channel| ModelChannelBackup {
                    id: channel.id,
                    config: channel.config,
                    model_hashes: channel.model_hashes,
                })
                .collect(),
            selection: catalog.selection,
        })
    }

    pub async fn import_model_backup(&self, backup: &ModelBackup) -> Result<usize> {
        if backup.format != "cursor-byok-models" {
            return Err(Error::Config("unsupported model backup format".into()));
        }
        if backup.version != 2 {
            return Err(Error::Config(format!(
                "unsupported model backup version: {}",
                backup.version
            )));
        }
        if backup.models.is_empty() && backup.channels.is_empty() {
            return Err(Error::Config(
                "model backup contains no models or channels".into(),
            ));
        }
        let mut models = Vec::with_capacity(backup.models.len());
        let mut by_hash = HashMap::new();
        for input in &backup.models {
            let input = normalize_model_input(input)?;
            let hash = model_hash(&input)?;
            if by_hash.insert(hash.clone(), input.clone()).is_some() {
                return Err(Error::Config("backup contains duplicate models".into()));
            }
            models.push((hash, input));
        }
        let mut ids = HashSet::new();
        let mut members = HashSet::new();
        let mut channels = Vec::with_capacity(backup.channels.len());
        for channel in &backup.channels {
            if !ids.insert(channel.id.as_str())
                || channel
                    .id
                    .strip_prefix("channel_")
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .is_none()
            {
                return Err(Error::Config(
                    "backup channel IDs must be distinct UUIDs".into(),
                ));
            }
            let config = channel.config.normalized()?;
            for hash in &channel.model_hashes {
                let input = by_hash.get(hash).ok_or_else(|| {
                    Error::Config("backup channel refers to a missing model".into())
                })?;
                if !members.insert(hash) {
                    return Err(Error::Config(
                        "backup model belongs to multiple channels".into(),
                    ));
                }
                let mut expected = input.clone();
                config.apply_to(&mut expected);
                if normalize_model_input(&expected)? != *input {
                    return Err(Error::Config(
                        "backup member does not match its channel settings".into(),
                    ));
                }
            }
            channels.push((channel, config));
        }
        if let crate::model::ModelChannelSelection::Channel { channel_id } = &backup.selection {
            if !ids.contains(channel_id.as_str()) {
                return Err(Error::Config(
                    "backup selection refers to a missing channel".into(),
                ));
            }
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let current = read_catalog(&mut tx).await?;
        let mut channel_order = current
            .channels
            .iter()
            .map(|c| c.sort_order)
            .max()
            .unwrap_or(-1)
            + 1;
        for (channel, config) in channels {
            if let Some(existing) = current.channels.iter().find(|c| c.id == channel.id) {
                // Member order follows the destination's local model order. On an
                // additive restore, newly imported models follow existing models.
                let existing_members: HashSet<_> = existing.model_hashes.iter().collect();
                if existing.config != config
                    || existing_members != channel.model_hashes.iter().collect()
                {
                    return Err(Error::Config(
                        "backup channel conflicts with an existing channel".into(),
                    ));
                }
            } else {
                insert(&mut tx, &channel.id, &config, channel_order).await?;
                channel_order += 1;
            }
        }
        let existing_hashes: HashSet<String> =
            sqlx::query_scalar("SELECT model_hash FROM model_configs")
                .fetch_all(&mut *tx)
                .await?
                .into_iter()
                .collect();
        let legacy = if existing_hashes.iter().any(|key| key.len() == 8)
            && models
                .iter()
                .any(|(hash, _)| !existing_hashes.contains(hash) && !members.contains(hash))
        {
            legacy_models_by_current_hash(&mut tx).await?
        } else {
            HashMap::new()
        };
        let mut model_order: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM model_configs")
                .fetch_one(&mut *tx)
                .await?;
        let mut imported = 0;
        for (hash, mut input) in models {
            if existing_hashes.contains(&hash) {
                let existing = model_in(&mut tx, &hash).await?.to_input();
                input.sort_order = existing.sort_order;
                if existing != input {
                    return Err(Error::Config(
                        "backup model conflicts with an existing model".into(),
                    ));
                }
            } else {
                // A standalone model preserved by migration 0004 still has its
                // old key. A matching current hash alone is not equality:
                // compare every stored setting except the locally owned order.
                // Never adopt a legacy key for a new channel member.
                if !members.contains(&hash)
                    && legacy.get(&hash).is_some_and(|candidates| {
                        candidates.iter().any(|existing| {
                            let mut existing = existing.clone();
                            existing.sort_order = input.sort_order;
                            existing == input
                        })
                    })
                {
                    continue;
                }
                input.sort_order = model_order;
                model_order += 1;
                insert_model(&mut tx, &hash, &input, now_ms()).await?;
                imported += 1;
            }
        }
        for channel in &backup.channels {
            for hash in &channel.model_hashes {
                if let Some(existing) = channel_for_model(&mut tx, hash).await? {
                    if existing.id != channel.id {
                        return Err(Error::Config(
                            "backup model already belongs to another channel".into(),
                        ));
                    }
                } else {
                    sqlx::query(
                        "INSERT INTO model_channel_members(model_hash, channel_id) VALUES (?, ?)",
                    )
                    .bind(hash)
                    .bind(&channel.id)
                    .execute(&mut *tx)
                    .await?;
                }
            }
        }
        selection::write(&mut tx, &backup.selection).await?;
        tx.commit().await?;
        Ok(imported)
    }
}

async fn legacy_models_by_current_hash(
    tx: &mut Transaction<'_, Sqlite>,
) -> Result<HashMap<String, Vec<ModelConfigInput>>> {
    // Schema 1 required an eight-character key; migration 0004 copied it as
    // is. Only index reconstructible old rows, without modifying their keys,
    // settings, or anything that still refers to them.
    let rows = sqlx::query(&format!(
        "SELECT {MODEL_COLUMNS} FROM model_configs WHERE length(model_hash) = 8
         AND NOT EXISTS (SELECT 1 FROM model_channel_members
                         WHERE model_channel_members.model_hash = model_configs.model_hash)"
    ))
    .fetch_all(&mut **tx)
    .await?;
    let mut by_hash = HashMap::<String, Vec<ModelConfigInput>>::new();
    for row in rows {
        if let Ok(model) = model_from_row(row) {
            let input = model.to_input();
            if let Ok(hash) = model_hash(&input) {
                by_hash.entry(hash).or_default().push(input);
            }
        }
    }
    Ok(by_hash)
}
