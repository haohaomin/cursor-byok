//! Resource actions use the same durable, per-account credential boundary as model calls.
use super::*;

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum ActionOutcome {
    Completed(ResourceActionResult),
    AuthError(ActionAuthError),
}

#[derive(serde::Deserialize)]
#[serde(tag = "status", rename_all = "kebab-case", deny_unknown_fields)]
enum ActionAuthError {
    AuthError { message: String },
}

impl PluginRegistry {
    pub async fn resource_action(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
        action_id: &str,
        input: serde_json::Value,
    ) -> Result<serde_json::Value> {
        self.run_resource_action(
            plugin_id,
            resource_type,
            resource_id,
            action_id,
            Some(input),
        )
        .await
        .map(|value| value.unwrap_or(serde_json::Value::Null))
    }

    pub(super) async fn action_lock(&self, plugin: &str, kind: &str, id: &str) -> Arc<Mutex<()>> {
        self.inner
            .action_locks
            .lock()
            .await
            .entry(format!("{plugin}/{kind}/{id}"))
            .or_default()
            .clone()
    }

    // None input denotes a scheduled invocation; manual actions bypass the failure backoff only.
    pub(super) async fn run_resource_action(
        &self,
        plugin_id: &str,
        resource_type: &str,
        resource_id: &str,
        action_id: &str,
        input: Option<serde_json::Value>,
    ) -> Result<Option<serde_json::Value>> {
        let _operation = self.begin_operation()?;
        let executable = self.executable()?;
        let entry = self.find_entry(&executable, plugin_id).await?;
        let resource = find_resource(&entry, resource_type)?;
        let action = resource.actions.iter().find(|action| action.id == action_id).ok_or_else(|| {
            Error::Config(format!("plugin '{plugin_id}' resource '{resource_type}' does not define action '{action_id}'"))
        })?;
        if !matches!(action.target.as_str(), "resource" | "card") {
            return Err(Error::Config(format!(
                "plugin '{plugin_id}' resource action '{action_id}' has an invalid target"
            )));
        }
        let action_lock = self
            .action_lock(plugin_id, resource_type, resource_id)
            .await;
        let cancellation = self.cancellation();
        let _action_guard = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(Error::Cancelled),
            guard = action_lock.lock() => guard,
        };
        let current = self
            .find_record(plugin_id, resource_type, resource_id)
            .await?;
        let date = chrono::Local::now().format("%Y-%m-%d").to_string();
        if let Some(automation) = &action.automation {
            let state = current
                .automations
                .get(action_id)
                .cloned()
                .unwrap_or_default();
            if input.is_none()
                && (!current.enabled
                    || matches!(
                        current.state,
                        super::super::state::ResourceState::Invalid { .. }
                    )
                    || !state.is_due(automation.default_enabled(), &date, now_ms()))
            {
                return Ok(None);
            }
            if state.last_success_date.as_deref() == Some(&date) {
                return Ok(Some(serde_json::json!({"title": action.display_name,
                    "description": {"en-US": "Already completed today", "zh-CN": "今日已完成"}, "cards": []})));
            }
            self.inner
                .state
                .update_daily_action(plugin_id, resource_type, resource_id, action_id, |state| {
                    state.last_run_at_ms = Some(now_ms());
                    state.last_run_succeeded = None;
                    state.next_attempt_at_ms = Some(now_ms() + 15 * 60 * 1000);
                })
                .await?;
        } else if input.is_none() {
            return Ok(None);
        }
        let scheduled = input.is_none();
        let input = input.unwrap_or(serde_json::Value::Null);
        let result = async {
        let record = self
            .find_record(plugin_id, resource_type, resource_id)
            .await?;
        self.prepare_resource(&entry, &executable, resource_type, record, None, true)
            .await?;
        let lock = self
            .preparation_lock(plugin_id, resource_type, resource_id)
            .await;
        let cancellation = self.cancellation();
        for attempt in 0..2 {
            let guard = tokio::select! {
                biased;
                _ = cancellation.cancelled() => return Err(Error::Cancelled),
                guard = lock.lock() => guard,
            };
            self.persist_pending_preparation(plugin_id, resource_type, resource_id)
                .await?;
            let record = self
                .find_record(plugin_id, resource_type, resource_id)
                .await?;
            let worker = self.worker(&entry, &executable).await;
            let invocation = worker.invoke("resource.action", serde_json::json!({
                "resourceType": resource_type, "actionId": action_id,
                "resource": record.snapshot(resource_type), "input": input,
            }), cancellation.clone());
            let value = if scheduled {
                tokio::time::timeout(Duration::from_secs(60), invocation).await
                    .map_err(|_| Error::Provider("scheduled plugin action timed out".into()))??
            } else { invocation.await? };
            match serde_json::from_value::<ActionOutcome>(value)? {
                ActionOutcome::Completed(result) => {
                    if let Some(patch) = result.patch.clone() {
                        self.inner.state.apply_patch_if_current(plugin_id, resource_type, &record, patch).await?
                            .ok_or_else(|| Error::Config("resource changed while its action was running; refresh its state".into()))?;
                    }
                    return Ok(serde_json::to_value(ResourceActionResponse::from(result))?);
                }
                ActionOutcome::AuthError(ActionAuthError::AuthError { message }) => {
                    if attempt != 0 || !resource.can_prepare {
                        return Err(Error::Provider(message));
                    }
                    drop(guard);
                    self.prepare_resource(
                        &entry,
                        &executable,
                        resource_type,
                        record.clone(),
                        Some(record),
                     true)
                    .await?;
                }
            }
        }
        Err(Error::Provider(
            "plugin action authentication retry exhausted".into(),
        ))
        }.await;
        if action.automation.is_some() {
            self.inner
                .state
                .update_daily_action(plugin_id, resource_type, resource_id, action_id, |state| {
                    state.last_run_succeeded = Some(result.is_ok());
                    if result.is_ok() {
                        state.last_success_date = Some(date);
                        state.next_attempt_at_ms = None;
                    }
                })
                .await?;
        }
        result.map(Some)
    }
}
