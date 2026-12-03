//! Host-owned daily results live with the account, so deletion removes both atomically.
use super::*;

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DailyActionState {
    pub enabled: Option<bool>,
    pub last_success_date: Option<String>,
    pub next_attempt_at_ms: Option<i64>,
    pub last_run_at_ms: Option<i64>,
    pub last_run_succeeded: Option<bool>,
}

impl DailyActionState {
    pub fn is_due(&self, default_enabled: bool, date: &str, now: i64) -> bool {
        self.enabled.unwrap_or(default_enabled)
            && self.last_success_date.as_deref() != Some(date)
            && self.next_attempt_at_ms.is_none_or(|next| now >= next)
    }
}

impl PluginStateStore {
    pub async fn update_daily_action(
        &self,
        plugin: &str,
        kind: &str,
        id: &str,
        action: &str,
        update: impl FnOnce(&mut DailyActionState),
    ) -> Result<DailyActionState> {
        let _mutation = self.mutations.lock().await;
        let mut records = self.resources(plugin, kind).await?;
        let record = records
            .iter_mut()
            .find(|record| record.id == id)
            .ok_or_else(|| Error::RunNotFound(format!("plugin resource {id}")))?;
        let state = record.automations.entry(action.to_owned()).or_default();
        update(state);
        let result = state.clone();
        // Host policy does not invalidate a pending credential patch.
        self.save_resources(plugin, kind, &records).await?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_or_interrupted_attempts_retry_and_success_is_scoped_to_the_start_date() {
        let state = DailyActionState {
            next_attempt_at_ms: Some(100),
            last_run_succeeded: Some(false),
            ..Default::default()
        };
        assert!(!state.is_due(true, "2026-12-04", 99));
        assert!(state.is_due(true, "2026-12-04", 100));
        let state = DailyActionState {
            last_success_date: Some("2026-12-04".into()),
            ..Default::default()
        };
        assert!(!state.is_due(true, "2026-12-04", 100));
        assert!(state.is_due(true, "2026-12-05", 100));
        assert!(!state.is_due(false, "2026-12-05", 100));
    }
}
