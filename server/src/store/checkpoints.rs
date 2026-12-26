//! Persists immutable internal Conversation checkpoints.
use sha2::{Digest, Sha256};
use sqlx::{Sqlite, Transaction};

use crate::{
    model::{
        history_with_inputs, CanonicalMessage, CheckpointId, ConversationId, PreparedRun, RunId,
    },
    Error, Result,
};

use super::{now_ms, Store};

struct InputAppend {
    additions: Vec<CanonicalMessage>,
    digest: [u8; 32],
}

// Deduplicate and hash the same immutable history. Only the new suffix
// needs to survive while we wait for the writer.
fn prepare_inputs(
    history: Vec<CanonicalMessage>,
    messages: &[CanonicalMessage],
) -> Result<Option<InputAppend>> {
    let start = history.len();
    let mut full = history_with_inputs(history, messages)?;
    if full.len() == start {
        return Ok(None);
    }
    Ok(Some(InputAppend {
        digest: message_digest(&full)?,
        additions: full.split_off(start),
    }))
}

impl Store {
    pub async fn ensure_conversation(
        &self,
        conversation_id: &ConversationId,
    ) -> Result<CheckpointId> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let checkpoint = Self::ensure_conversation_tx(&mut tx, conversation_id).await?;
        tx.commit().await?;
        Ok(checkpoint)
    }

    pub async fn load_checkpoint_messages(
        &self,
        checkpoint_id: CheckpointId,
    ) -> Result<Vec<CanonicalMessage>> {
        let mut tx = self.pool.begin().await?;
        let messages = Self::load_checkpoint_messages_tx(&mut tx, checkpoint_id.0).await?;
        tx.commit().await?;
        Ok(messages)
    }

    pub async fn checkpoint_parent(
        &self,
        checkpoint_id: CheckpointId,
    ) -> Result<Option<CheckpointId>> {
        let parent = sqlx::query_scalar::<_, Option<i64>>(
            "SELECT parent_checkpoint_id FROM conversation_checkpoints WHERE checkpoint_id = ?",
        )
        .bind(checkpoint_id.0)
        .fetch_optional(&self.pool)
        .await?
        .flatten()
        .map(CheckpointId);
        Ok(parent)
    }

    pub async fn load_current_messages(
        &self,
        conversation_id: &ConversationId,
    ) -> Result<Vec<CanonicalMessage>> {
        let Some(checkpoint_id) = sqlx::query_scalar::<_, i64>(
            "SELECT current_checkpoint_id FROM conversations WHERE conversation_id = ?",
        )
        .bind(conversation_id.as_str())
        .fetch_optional(&self.pool)
        .await?
        else {
            return Ok(Vec::new());
        };
        self.load_checkpoint_messages(CheckpointId(checkpoint_id))
            .await
    }

    pub async fn match_checkpoint_prefix(
        &self,
        conversation_id: &ConversationId,
        base_checkpoint_id: CheckpointId,
        additions: &[CanonicalMessage],
    ) -> Result<(CheckpointId, usize)> {
        let mut checkpoint = base_checkpoint_id;
        let mut matched = 0;
        // A checkpoint commits a whole batch. Check only real children of
        // this branch, shortest first. A fresh input normally has none.
        'prefix: while let Some(first) = additions.get(matched) {
            let children = sqlx::query_as::<_, (i64, Vec<u8>, i64)>(
                "SELECT c.checkpoint_id, c.state_digest,
                        (SELECT count(*) FROM checkpoint_messages m
                         WHERE m.checkpoint_id = c.checkpoint_id) AS batch_size
                 FROM conversation_checkpoints c
                 JOIN checkpoint_messages first
                   ON first.checkpoint_id = c.checkpoint_id AND first.ordinal = 0
                 WHERE c.conversation_id = ? AND c.parent_checkpoint_id = ?
                   AND first.message_id = ?
                 ORDER BY batch_size",
            )
            .bind(conversation_id.as_str())
            .bind(checkpoint.0)
            .bind(&first.message_id)
            .fetch_all(&self.pool)
            .await?;
            for (id, digest, size) in children {
                let Some(batch) = additions[matched..].get(..size as usize) else {
                    break;
                };
                let child = CheckpointId(id);
                let messages = self.load_checkpoint_messages(child).await?;
                if messages.ends_with(batch) && message_digest(&messages)?.as_slice() == digest {
                    checkpoint = child;
                    matched += batch.len();
                    continue 'prefix;
                }
            }
            break;
        }
        Ok((checkpoint, matched))
    }

    pub async fn import_checkpoint(
        &self,
        conversation_id: &ConversationId,
        messages: &[CanonicalMessage],
    ) -> Result<CheckpointId> {
        let digest = message_digest(messages)?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let current = Self::ensure_conversation_tx(&mut tx, conversation_id).await?;
        if let Some(existing) = sqlx::query_scalar::<_, i64>(
            "SELECT checkpoint_id FROM conversation_checkpoints
             WHERE conversation_id = ? AND state_digest = ?",
        )
        .bind(conversation_id.as_str())
        .bind(digest.as_slice())
        .fetch_optional(&mut *tx)
        .await?
        {
            tx.commit().await?;
            return Ok(CheckpointId(existing));
        }

        let current_messages = Self::load_checkpoint_messages_tx(&mut tx, current.0).await?;
        let (parent, additions) = if messages.starts_with(&current_messages) {
            (current, &messages[current_messages.len()..])
        } else {
            let root: i64 = sqlx::query_scalar(
                "SELECT checkpoint_id FROM conversation_checkpoints
                 WHERE conversation_id = ? AND parent_checkpoint_id IS NULL",
            )
            .bind(conversation_id.as_str())
            .fetch_one(&mut *tx)
            .await?;
            (CheckpointId(root), messages)
        };
        let checkpoint =
            Self::insert_checkpoint_tx(&mut tx, conversation_id, parent, additions, digest).await?;
        tx.commit().await?;
        Ok(checkpoint)
    }

    pub async fn append_checkpoint(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        additions: &[CanonicalMessage],
    ) -> Result<CheckpointId> {
        if additions.is_empty() {
            return Ok(expected);
        }
        let mut full = self.load_checkpoint_messages(expected).await?;
        full.extend_from_slice(additions);
        let digest = message_digest(&full)?;
        drop(full);
        self.commit_append(conversation_id, run_id, expected, additions, digest)
            .await
    }

    pub(crate) async fn append_unique_messages(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        messages: &[CanonicalMessage],
    ) -> Result<(CheckpointId, Vec<CanonicalMessage>)> {
        let history = self.load_checkpoint_messages(expected).await?;
        let Some(input) = prepare_inputs(history, messages)? else {
            return Ok((expected, Vec::new()));
        };
        let next = self
            .commit_append(
                conversation_id,
                run_id,
                expected,
                &input.additions,
                input.digest,
            )
            .await?;
        Ok((next, input.additions))
    }

    pub(super) async fn append_initial_messages_tx(
        tx: &mut Transaction<'_, Sqlite>,
        prepared: &PreparedRun,
        expected: CheckpointId,
    ) -> Result<CheckpointId> {
        let history = Self::load_checkpoint_messages_tx(tx, expected.0).await?;
        let Some(input) = prepare_inputs(history, &prepared.initial_messages)? else {
            return Ok(expected);
        };
        Self::append_checkpoint_with_digest_tx(
            tx,
            &prepared.conversation_id,
            &prepared.run_id,
            expected,
            &input.additions,
            input.digest,
        )
        .await
    }

    async fn commit_append(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        additions: &[CanonicalMessage],
        digest: [u8; 32],
    ) -> Result<CheckpointId> {
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        let checkpoint = Self::append_checkpoint_with_digest_tx(
            &mut tx,
            conversation_id,
            run_id,
            expected,
            additions,
            digest,
        )
        .await?;
        tx.commit().await?;
        Ok(checkpoint)
    }

    pub async fn replace_checkpoint(
        &self,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        messages: &[CanonicalMessage],
    ) -> Result<CheckpointId> {
        let digest = message_digest(messages)?;
        let _write = self.writes.lock().await;
        let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
        Self::require_active_head_tx(&mut tx, conversation_id, run_id, expected).await?;
        let root: i64 = sqlx::query_scalar(
            "SELECT checkpoint_id FROM conversation_checkpoints
             WHERE conversation_id = ? AND parent_checkpoint_id IS NULL",
        )
        .bind(conversation_id.as_str())
        .fetch_one(&mut *tx)
        .await?;
        let checkpoint = Self::insert_checkpoint_tx(
            &mut tx,
            conversation_id,
            CheckpointId(root),
            messages,
            digest,
        )
        .await?;
        // Only replacement checkpoints have a separate execution predecessor.
        // Record it in the transaction before exposing the new head.
        sqlx::query(
            "UPDATE conversation_checkpoints SET compacted_from_checkpoint_id = ? WHERE checkpoint_id = ?",
        )
        .bind(expected.0)
        .bind(checkpoint.0)
        .execute(&mut *tx)
        .await?;
        let updated = sqlx::query(
            "UPDATE conversations SET current_checkpoint_id = ?, updated_at_ms = ?
             WHERE conversation_id = ? AND current_checkpoint_id = ? AND active_run_id = ?",
        )
        .bind(checkpoint.0)
        .bind(now_ms())
        .bind(conversation_id.as_str())
        .bind(expected.0)
        .bind(run_id.as_str())
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if updated != 1 {
            return Err(Error::Store(format!(
                "lost active ownership while replacing checkpoint for run {run_id}"
            )));
        }
        sqlx::query("UPDATE runs SET head_checkpoint_id = ?, updated_at_ms = ? WHERE run_id = ?")
            .bind(checkpoint.0)
            .bind(now_ms())
            .bind(run_id.as_str())
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(checkpoint)
    }

    pub(crate) async fn append_checkpoint_tx(
        tx: &mut Transaction<'_, Sqlite>,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        additions: &[CanonicalMessage],
    ) -> Result<CheckpointId> {
        let mut full = Self::load_checkpoint_messages_tx(tx, expected.0).await?;
        full.extend_from_slice(additions);
        let digest = message_digest(&full)?;
        Self::append_checkpoint_with_digest_tx(
            tx,
            conversation_id,
            run_id,
            expected,
            additions,
            digest,
        )
        .await
    }

    async fn append_checkpoint_with_digest_tx(
        tx: &mut Transaction<'_, Sqlite>,
        conversation_id: &ConversationId,
        run_id: &RunId,
        expected: CheckpointId,
        additions: &[CanonicalMessage],
        digest: [u8; 32],
    ) -> Result<CheckpointId> {
        Self::require_active_head_tx(tx, conversation_id, run_id, expected).await?;
        if sqlx::query_scalar::<_, i64>(
            "SELECT checkpoint_id FROM conversation_checkpoints
             WHERE conversation_id = ? AND state_digest = ?",
        )
        .bind(conversation_id.as_str())
        .bind(digest.as_slice())
        .fetch_optional(&mut **tx)
        .await?
        .is_some()
        {
            return Err(Error::Store(
                "active append would reuse an existing checkpoint instead of creating a child"
                    .into(),
            ));
        }
        let checkpoint =
            Self::insert_checkpoint_tx(tx, conversation_id, expected, additions, digest).await?;
        let updated = sqlx::query(
            "UPDATE conversations SET current_checkpoint_id = ?, updated_at_ms = ?
             WHERE conversation_id = ? AND current_checkpoint_id = ? AND active_run_id = ?",
        )
        .bind(checkpoint.0)
        .bind(now_ms())
        .bind(conversation_id.as_str())
        .bind(expected.0)
        .bind(run_id.as_str())
        .execute(&mut **tx)
        .await?
        .rows_affected();
        if updated != 1 {
            return Err(Error::Store(format!(
                "lost active ownership while appending checkpoint for run {run_id}"
            )));
        }
        sqlx::query("UPDATE runs SET head_checkpoint_id = ?, updated_at_ms = ? WHERE run_id = ?")
            .bind(checkpoint.0)
            .bind(now_ms())
            .bind(run_id.as_str())
            .execute(&mut **tx)
            .await?;
        Ok(checkpoint)
    }

    pub(super) async fn insert_checkpoint_tx(
        tx: &mut Transaction<'_, Sqlite>,
        conversation_id: &ConversationId,
        parent: CheckpointId,
        additions: &[CanonicalMessage],
        digest: [u8; 32],
    ) -> Result<CheckpointId> {
        for message in additions {
            Self::put_message_tx(tx, conversation_id, message).await?;
        }
        let checkpoint = sqlx::query(
            "INSERT INTO conversation_checkpoints
             (conversation_id, parent_checkpoint_id, state_digest, created_at_ms)
             VALUES (?, ?, ?, ?)",
        )
        .bind(conversation_id.as_str())
        .bind(parent.0)
        .bind(digest.as_slice())
        .bind(now_ms())
        .execute(&mut **tx)
        .await?
        .last_insert_rowid();
        for (ordinal, message) in additions.iter().enumerate() {
            sqlx::query(
                "INSERT INTO checkpoint_messages(checkpoint_id, ordinal, conversation_id, message_id)
                 VALUES (?, ?, ?, ?)",
            )
            .bind(checkpoint)
            .bind(ordinal as i64)
            .bind(conversation_id.as_str())
            .bind(&message.message_id)
            .execute(&mut **tx)
            .await?;
        }
        Ok(CheckpointId(checkpoint))
    }
}

pub(crate) fn message_digest(messages: &[CanonicalMessage]) -> Result<[u8; 32]> {
    let mut hasher = Sha256::new();
    for message in messages {
        let bytes = serde_json::to_vec(message)?;
        hasher.update((bytes.len() as u64).to_be_bytes());
        hasher.update(bytes);
    }
    Ok(hasher.finalize().into())
}

#[cfg(test)]
#[path = "checkpoints_tests.rs"]
mod tests;
