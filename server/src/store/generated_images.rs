//! Only opted-in, confirmed outputs. Previews and references belong to the conversation store.
use super::Store;
use crate::{Error, Result};

impl Store {
    pub(crate) async fn save_generated_image(
        &self,
        conversation_id: &str,
        mime: &str,
        data: &[u8],
    ) -> Result<()> {
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO generated_images(conversation_id, mime_type, data) VALUES (?, ?, ?)",
        )
        .bind(conversation_id)
        .bind(mime)
        .bind(data)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub(crate) async fn generated_image_ids(&self, conversation_id: &str) -> Result<Vec<i64>> {
        Ok(sqlx::query_scalar(
            "SELECT image_id FROM generated_images WHERE conversation_id = ? ORDER BY image_id",
        )
        .bind(conversation_id)
        .fetch_all(&self.pool)
        .await?)
    }

    pub(crate) async fn generated_image(
        &self,
        conversation_id: &str,
        image_id: i64,
    ) -> Result<(String, Vec<u8>)> {
        sqlx::query_as("SELECT mime_type, data FROM generated_images WHERE conversation_id = ? AND image_id = ?")
            .bind(conversation_id)
            .bind(image_id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(|| Error::RunNotFound("generated image".into()))
    }
}
