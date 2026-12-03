//! Conversation affinity may only be recorded by the active Run.
use super::super::{now_ms, Store};
use crate::Result;

impl Store {
    pub async fn alias_preference(
        &self,
        conversation_id: &str,
        alias_id: &str,
    ) -> Result<Option<String>> {
        Ok(sqlx::query_scalar("SELECT preference.target_id FROM model_alias_preferences AS preference
            JOIN model_alias_targets AS target ON target.alias_id = preference.alias_id AND target.target_id = preference.target_id
            JOIN model_aliases AS alias ON alias.alias_id = target.alias_id
            WHERE preference.conversation_id = ? AND preference.alias_id = ? AND target.enabled = 1 AND alias.enabled = 1
              AND (target.source_type = 'plugin' OR target.model_hash IS NOT NULL)")
            .bind(conversation_id).bind(alias_id).fetch_optional(&self.pool).await?)
    }

    /// Ownership, group membership, and write are one SQLite statement. A
    /// separate ownership read followed by an upsert would permit replacement
    /// between them. Auxiliary calls without a claimed Run never write affinity.
    pub async fn record_alias_preference(
        &self,
        conversation_id: &str,
        run_id: &str,
        alias_id: &str,
        target_id: &str,
    ) -> Result<bool> {
        let _write = self.writes.lock().await;
        Ok(sqlx::query("INSERT INTO model_alias_preferences(conversation_id, alias_id, target_id, updated_at_ms)
            SELECT conversation.conversation_id, target.alias_id, target.target_id, ?
            FROM conversations AS conversation
            JOIN runs AS run ON run.run_id = conversation.active_run_id AND run.conversation_id = conversation.conversation_id
            JOIN model_aliases AS alias ON alias.alias_id = ? AND alias.enabled = 1
            JOIN model_alias_targets AS target ON target.alias_id = alias.alias_id AND target.target_id = ? AND target.enabled = 1
            WHERE conversation.conversation_id = ? AND conversation.active_run_id = ? AND run.status = 'running'
              AND (target.source_type = 'plugin' OR target.model_hash IS NOT NULL)
            ON CONFLICT(conversation_id, alias_id) DO UPDATE SET target_id = excluded.target_id, updated_at_ms = excluded.updated_at_ms")
            .bind(now_ms()).bind(alias_id).bind(target_id).bind(conversation_id).bind(run_id)
            .execute(&self.pool).await?.rows_affected() == 1)
    }
}
