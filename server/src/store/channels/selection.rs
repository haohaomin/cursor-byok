//! Reads a consistent channel selection and model catalog.
use super::*;
use crate::model::{CursorModelCatalog, ModelChannelSelection, ModelConfig};

pub(super) async fn read(tx: &mut Transaction<'_, Sqlite>) -> Result<ModelChannelSelection> {
    let row =
        sqlx::query("SELECT mode, channel_id FROM model_channel_selection WHERE singleton = 1")
            .fetch_one(&mut **tx)
            .await?;
    match row.try_get::<&str, _>("mode")? {
        "all" => Ok(ModelChannelSelection::All),
        "none" => Ok(ModelChannelSelection::None),
        "channel" => Ok(ModelChannelSelection::Channel {
            channel_id: row.try_get("channel_id")?,
        }),
        _ => Err(Error::Store("invalid model channel selection".into())),
    }
}

impl Store {
    pub(crate) async fn channel_peers(&self, parent: &str) -> Result<Vec<String>> {
        Ok(sqlx::query_scalar(
            "SELECT peer.model_hash FROM model_channel_members AS peer
            JOIN model_channel_members AS parent ON parent.channel_id = peer.channel_id
            WHERE parent.model_hash = ? AND peer.model_hash <> parent.model_hash",
        )
        .bind(parent)
        .fetch_all(&self.pool)
        .await?)
    }

    pub async fn select_model_channel(&self, selection: &ModelChannelSelection) -> Result<()> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin().await?;
        write(&mut tx, selection).await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn cursor_models(&self) -> Result<Vec<ModelConfig>> {
        Ok(self.cursor_model_catalog().await?.published)
    }

    pub async fn cursor_model_catalog(&self) -> Result<CursorModelCatalog> {
        let mut tx = self.pool.begin().await?;
        let selection = read(&mut tx).await?;
        let predicate = match &selection {
            ModelChannelSelection::All => "1 = 1",
            ModelChannelSelection::None => "1 = 0",
            ModelChannelSelection::Channel { .. } => {
                "model_hash IN (SELECT model_hash FROM model_channel_members WHERE channel_id = ?)"
            }
        };
        let sql = format!("SELECT {}, ({predicate}) AS channel_published FROM model_configs ORDER BY sort_order, display_name, model_hash", super::super::models::MODEL_COLUMNS);
        let mut query = sqlx::query(&sql);
        if let ModelChannelSelection::Channel { channel_id } = selection {
            query = query.bind(channel_id);
        }
        let mut all = Vec::new();
        let mut published = Vec::new();
        for row in query.fetch_all(&mut *tx).await? {
            let visible: bool = row.try_get("channel_published")?;
            let model = super::super::models::model_from_row(row)?;
            if visible {
                published.push(model.clone());
            }
            all.push(model);
        }
        tx.commit().await?;
        Ok(CursorModelCatalog { all, published })
    }
}

pub(super) async fn write(
    tx: &mut Transaction<'_, Sqlite>,
    selection: &ModelChannelSelection,
) -> Result<()> {
    let (mode, id) = match selection {
        ModelChannelSelection::All => ("all", None),
        ModelChannelSelection::None => ("none", None),
        ModelChannelSelection::Channel { channel_id } => {
            load(tx, channel_id).await?;
            ("channel", Some(channel_id.as_str()))
        }
    };
    sqlx::query("UPDATE model_channel_selection SET mode = ?, channel_id = ? WHERE singleton = 1")
        .bind(mode)
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}
