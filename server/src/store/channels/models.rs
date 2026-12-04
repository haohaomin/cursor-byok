//! Atomic channel membership, model creation and bulk reasoning updates.
use super::super::models::{insert_model, model_in, update_model_record};
use super::*;
use crate::model::{model_hash, normalize_model_input, ModelConfig, ModelConfigInput, ModelType};

impl Store {
    pub async fn create_channel_models(
        &self,
        id: &str,
        inputs: &[ModelConfigInput],
    ) -> Result<Vec<ModelConfig>> {
        if inputs.is_empty() {
            return Err(Error::Config("at least one model is required".into()));
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let channel = load(&mut tx, id).await?;
        let next_order: i64 =
            sqlx::query_scalar("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM model_configs")
                .fetch_one(&mut *tx)
                .await?;
        let mut created = Vec::with_capacity(inputs.len());
        for (index, input) in inputs.iter().enumerate() {
            let mut input = input.clone();
            channel.config.apply_to(&mut input);
            input.sort_order = next_order + index as i64;
            let input = normalize_model_input(&input)?;
            let hash = model_hash(&input)?;
            insert_model(&mut tx, &hash, &input, now_ms()).await?;
            sqlx::query("INSERT INTO model_channel_members(model_hash, channel_id) VALUES (?, ?)")
                .bind(&hash)
                .bind(id)
                .execute(&mut *tx)
                .await?;
            created.push(model_in(&mut tx, &hash).await?);
        }
        tx.commit().await?;
        Ok(created)
    }

    pub async fn move_channel_models(
        &self,
        id: Option<&str>,
        hashes: &[String],
    ) -> Result<Vec<ModelConfig>> {
        if hashes.is_empty() || hashes.iter().collect::<HashSet<_>>().len() != hashes.len() {
            return Err(Error::Config("select distinct models to move".into()));
        }
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let channel = match id {
            Some(id) => Some(load(&mut tx, id).await?),
            None => None,
        };
        // Read every source before updates so a collision cannot silently select
        // a model moved earlier in this transaction.
        let mut originals = Vec::with_capacity(hashes.len());
        for hash in hashes {
            originals.push(model_in(&mut tx, hash).await?);
        }
        let mut moved = Vec::with_capacity(hashes.len());
        for original in originals {
            let mut input = original.to_input();
            if let Some(channel) = &channel {
                channel.config.apply_to(&mut input);
            } else {
                input.group_name = None;
            }
            let next_hash = update_model_record(&mut tx, &original.model_hash, &input).await?;
            match &channel {
                Some(channel) => {
                    sqlx::query("INSERT INTO model_channel_members(model_hash, channel_id) VALUES (?, ?) ON CONFLICT(model_hash) DO UPDATE SET channel_id = excluded.channel_id")
                        .bind(&next_hash).bind(&channel.id).execute(&mut *tx).await?;
                }
                None => {
                    sqlx::query("DELETE FROM model_channel_members WHERE model_hash = ?")
                        .bind(&next_hash)
                        .execute(&mut *tx)
                        .await?;
                }
            }
            moved.push(model_in(&mut tx, &next_hash).await?);
        }
        tx.commit().await?;
        Ok(moved)
    }

    pub async fn set_channel_reasoning(
        &self,
        id: &str,
        effort: Option<&str>,
    ) -> Result<ModelChannel> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        let channel = load(&mut tx, id).await?;
        // Validate even for an empty channel.
        let mut probe = channel.config.model_input("reasoning-validation");
        set_effort(&mut probe, effort);
        normalize_model_input(&probe)?;
        for hash in channel.model_hashes {
            let mut input = model_in(&mut tx, &hash).await?.to_input();
            set_effort(&mut input, effort);
            update_model_record(&mut tx, &hash, &input).await?;
        }
        let channel = load(&mut tx, id).await?;
        tx.commit().await?;
        Ok(channel)
    }
}

fn set_effort(input: &mut ModelConfigInput, effort: Option<&str>) {
    match input.model_type {
        ModelType::OpenAi => input.reasoning_effort = effort.map(str::to_owned),
        ModelType::Anthropic => input.anthropic_thinking_effort = effort.map(str::to_owned),
    }
}
