//! Persists the latest measured request prefix independently of call logs.
use sqlx::Row;

use crate::{model::ContextUsageAnchor, Error, Result};

use super::Store;

impl Store {
    pub(crate) async fn context_usage(
        &self,
        conversation_id: &str,
    ) -> Result<Option<ContextUsageAnchor>> {
        let row = sqlx::query(
            "SELECT context_input_tokens, message_count, request_digest
             FROM conversation_context_usage WHERE conversation_id = ?",
        )
        .bind(conversation_id)
        .fetch_optional(&self.pool)
        .await?;
        row.map(|row| {
            let digest: Vec<u8> = row.try_get("request_digest")?;
            Ok(ContextUsageAnchor {
                context_input_tokens: row.try_get::<i64, _>("context_input_tokens")? as u64,
                message_count: usize::try_from(row.try_get::<i64, _>("message_count")?)
                    .map_err(|error| Error::Store(error.to_string()))?,
                request_digest: digest
                    .try_into()
                    .map_err(|_| Error::Store("invalid context usage digest".into()))?,
            })
        })
        .transpose()
    }

    pub(crate) async fn save_context_usage(
        &self,
        conversation_id: &str,
        anchor: ContextUsageAnchor,
    ) -> Result<()> {
        let tokens = i64::try_from(anchor.context_input_tokens)
            .map_err(|error| Error::Store(error.to_string()))?;
        let count =
            i64::try_from(anchor.message_count).map_err(|error| Error::Store(error.to_string()))?;
        let _write = self.writes.lock().await;
        sqlx::query(
            "INSERT INTO conversation_context_usage
             (conversation_id, context_input_tokens, message_count, request_digest)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(conversation_id) DO UPDATE SET
             context_input_tokens = excluded.context_input_tokens,
             message_count = excluded.message_count,
             request_digest = excluded.request_digest",
        )
        .bind(conversation_id)
        .bind(tokens)
        .bind(count)
        .bind(anchor.request_digest.as_slice())
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ConversationId;

    #[tokio::test]
    async fn measured_prefix_survives_reopen_and_statistics_cleanup() {
        let directory = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", directory.path().join("test.db").display());
        let store = Store::connect(&url).await.unwrap();
        let conversation = ConversationId::new("usage-test");
        store.ensure_conversation(&conversation).await.unwrap();
        assert_eq!(
            store.context_usage(conversation.as_str()).await.unwrap(),
            None
        );
        let mut anchor = ContextUsageAnchor {
            context_input_tokens: 100,
            message_count: 2,
            request_digest: [1; 32],
        };
        store
            .save_context_usage(conversation.as_str(), anchor)
            .await
            .unwrap();
        anchor.context_input_tokens = 200;
        anchor.request_digest = [2; 32];
        store
            .save_context_usage(conversation.as_str(), anchor)
            .await
            .unwrap();
        store.clear_all_statistics_storage().await.unwrap();
        store.pool.close().await;
        let reopened = Store::connect(&url).await.unwrap();
        assert_eq!(
            reopened.context_usage(conversation.as_str()).await.unwrap(),
            Some(anchor)
        );
        assert_eq!(
            reopened
                .context_usage("another-conversation")
                .await
                .unwrap(),
            None
        );
        assert!(reopened
            .save_context_usage("unknown-conversation", anchor)
            .await
            .is_err());
        for (tokens, count, digest) in [
            (-1, 2, vec![0; 32]),
            (1, -1, vec![0; 32]),
            (1, 2, vec![0; 31]),
        ] {
            assert!(sqlx::query("UPDATE conversation_context_usage SET context_input_tokens = ?, message_count = ?, request_digest = ? WHERE conversation_id = ?")
                .bind(tokens).bind(count).bind(digest).bind(conversation.as_str()).execute(&reopened.pool).await.is_err());
        }
        assert_eq!(
            reopened.context_usage(conversation.as_str()).await.unwrap(),
            Some(anchor)
        );
    }
}
