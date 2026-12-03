//! One scheduler per running server. Dates/results and retry deadlines belong to each account.
use super::*;
use futures_util::{stream, StreamExt};

impl PluginRegistry {
    pub async fn run_automations(self, shutdown: CancellationToken) {
        let mut ticks = tokio::time::interval(Duration::from_secs(60));
        ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                biased;
                _ = shutdown.cancelled() => break,
                _ = ticks.tick() => {}
            }
            tokio::select! {
                biased;
                _ = shutdown.cancelled() => break,
                _ = self.run_due_actions() => {}
            }
        }
    }

    pub(super) async fn run_due_actions(&self) {
        let Ok(_operation) = self.begin_operation() else {
            return;
        };
        let Ok(executable) = self.executable() else {
            return;
        };
        let cancellation = self.cancellation();
        let mut jobs = Vec::new();
        for entry in self.entries(&executable).await {
            for resource in entry.definition.resources {
                let Ok(records) = self
                    .inner
                    .state
                    .resources(&entry.manifest.id, &resource.resource_type)
                    .await
                else {
                    continue;
                };
                for action in resource
                    .actions
                    .into_iter()
                    .filter(|action| action.automation.is_some())
                {
                    for record in &records {
                        if record.enabled {
                            jobs.push((
                                entry.manifest.id.clone(),
                                resource.resource_type.clone(),
                                record.id.clone(),
                                action.id.clone(),
                            ));
                        }
                    }
                }
            }
        }
        // Bounded concurrency: a slow/failed account cannot hold up every other account.
        let work = stream::iter(jobs).map(|(plugin, kind, id, action)| async move {
            if let Err(error) = self.run_resource_action(&plugin, &kind, &id, &action, None).await {
                // Do not log arbitrary upstream error bodies (which may echo credentials).
                tracing::warn!(plugin, resource = id, action, error_kind = ?std::mem::discriminant(&error), "scheduled plugin action failed; retry remains pending");
            }
        }).buffer_unordered(4).collect::<Vec<_>>();
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => {},
            _ = work => {}
        }
    }

    pub async fn set_daily_action_enabled(
        &self,
        plugin: &str,
        kind: &str,
        id: &str,
        action: &str,
        enabled: bool,
    ) -> Result<super::super::state::DailyActionState> {
        let _operation = self.begin_operation()?;
        let entry = self.find_entry(&self.executable()?, plugin).await?;
        let definition = find_resource(&entry, kind)?
            .actions
            .iter()
            .find(|item| item.id == action)
            .and_then(|item| item.automation.as_ref())
            .ok_or_else(|| Error::Config("action does not declare daily automation".into()))?;
        if definition.hidden() {
            return Err(Error::Config(
                "this automation has no configurable toggle".into(),
            ));
        }
        self.inner
            .state
            .update_daily_action(plugin, kind, id, action, |state| {
                state.enabled = Some(enabled)
            })
            .await
    }
}
