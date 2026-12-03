//! Records the group attempt alongside the actual serving-model call.
use super::super::Store;
use crate::{
    model::{ModelAliasCall, ModelAliasMetrics},
    Result,
};
use sqlx::Row;
use std::collections::HashMap;

impl Store {
    pub async fn alias_calls(&self, call_ids: &[&str]) -> Result<HashMap<String, ModelAliasCall>> {
        let rows = sqlx::query("SELECT call_id, group_call_id, alias_id, alias_name, target_id, attempt_index FROM model_alias_calls WHERE call_id IN (SELECT value FROM json_each(?))")
            .bind(serde_json::to_string(call_ids)?).fetch_all(&self.pool).await?;
        rows.into_iter()
            .map(|row| {
                Ok((
                    row.try_get("call_id")?,
                    ModelAliasCall {
                        group_call_id: row.try_get("group_call_id")?,
                        alias_id: row.try_get("alias_id")?,
                        alias_name: row.try_get("alias_name")?,
                        target_id: row.try_get("target_id")?,
                        attempt_index: row.try_get("attempt_index")?,
                    },
                ))
            })
            .collect()
    }

    pub async fn alias_metrics(&self) -> Result<Vec<ModelAliasMetrics>> {
        let rows = sqlx::query("WITH logical_calls AS (
            SELECT routing.alias_id, routing.group_call_id, COUNT(*) AS attempts,
                COUNT(DISTINCT routing.target_id) - 1 AS switches,
                MAX(call.status = 'completed') AS succeeded, MAX(call.status = 'running') AS running
            FROM model_alias_calls AS routing JOIN llm_calls AS call ON call.call_id = routing.call_id
            GROUP BY routing.alias_id, routing.group_call_id
        ) SELECT alias_id, COUNT(*) AS calls, SUM(attempts) AS attempts, SUM(switches) AS switches,
            SUM(succeeded) AS succeeded, SUM(running) AS running, SUM(succeeded = 0 AND running = 0) AS failed
          FROM logical_calls GROUP BY alias_id ORDER BY alias_id")
            .fetch_all(&self.pool).await?;
        rows.into_iter()
            .map(|row| {
                Ok(ModelAliasMetrics {
                    alias_id: row.try_get("alias_id")?,
                    calls: row.try_get("calls")?,
                    attempts: row.try_get("attempts")?,
                    switches: row.try_get("switches")?,
                    succeeded: row.try_get("succeeded")?,
                    running: row.try_get("running")?,
                    failed: row.try_get("failed")?,
                })
            })
            .collect()
    }
}
