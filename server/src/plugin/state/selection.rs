//! Stores host-owned account choice separately from credentials; each operation writes one file.
use super::*;

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResourceSelection {
    pub resource_id: Option<String>,
    pub auto_switch: bool,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SelectionPolicy {
    resource_id: Option<String>,
    auto_switch: bool,
    revision: String,
}

#[derive(Clone, Debug)]
pub(crate) struct SelectionSnapshot {
    pub record: Option<ResourceRecord>,
    pub auto_switch: bool,
    pub revision: String,
}

impl SelectionSnapshot {
    pub fn public(&self) -> ResourceSelection {
        ResourceSelection {
            resource_id: self.record.as_ref().map(|record| record.id.clone()),
            auto_switch: self.auto_switch,
        }
    }

    pub(in crate::plugin) fn matches(&self, other: &Self) -> bool {
        self.revision == other.revision && self.public() == other.public()
    }
}

fn key(kind: &str) -> String {
    format!("resource-selection-{kind}")
}

impl PluginStateStore {
    async fn selection_policy(&self, plugin: &str, kind: &str) -> Result<SelectionPolicy> {
        let value = self.data.read(plugin, &key(kind)).await?;
        if value.is_null() {
            return Ok(SelectionPolicy::default());
        }
        Ok(serde_json::from_value(value)?)
    }

    async fn save_selection(
        &self,
        plugin: &str,
        kind: &str,
        mut policy: SelectionPolicy,
    ) -> Result<()> {
        policy.revision = uuid::Uuid::new_v4().to_string();
        self.data
            .update(plugin, &key(kind), &serde_json::to_value(policy)?)
            .await
    }

    async fn selection_locked(&self, plugin: &str, kind: &str) -> Result<SelectionSnapshot> {
        let policy = self.selection_policy(plugin, kind).await?;
        let records = self.resources(plugin, kind).await?;
        // First import defines the default. Deleting the chosen record explicitly
        // selects the first remaining record; no second file write is required.
        let record = records
            .iter()
            .find(|record| Some(&record.id) == policy.resource_id.as_ref())
            .or_else(|| records.first())
            .cloned();
        Ok(SelectionSnapshot {
            record,
            auto_switch: policy.auto_switch,
            revision: policy.revision,
        })
    }

    pub(crate) async fn selection_snapshot(
        &self,
        plugin: &str,
        kind: &str,
    ) -> Result<SelectionSnapshot> {
        let _mutation = self.mutations.lock().await;
        self.selection_locked(plugin, kind).await
    }

    pub async fn set_resource_selection(&self, plugin: &str, kind: &str, id: &str) -> Result<()> {
        let _mutation = self.mutations.lock().await;
        if !self
            .resources(plugin, kind)
            .await?
            .iter()
            .any(|record| record.id == id)
        {
            return Err(Error::RunNotFound(format!("plugin resource {id}")));
        }
        let mut policy = self.selection_policy(plugin, kind).await?;
        policy.resource_id = Some(id.to_owned());
        self.save_selection(plugin, kind, policy).await
    }

    pub async fn set_resource_auto_switch(
        &self,
        plugin: &str,
        kind: &str,
        enabled: bool,
    ) -> Result<()> {
        let _mutation = self.mutations.lock().await;
        let mut policy = self.selection_policy(plugin, kind).await?;
        policy.auto_switch = enabled;
        self.save_selection(plugin, kind, policy).await
    }

    pub(crate) async fn choose_resource(
        &self,
        plugin: &str,
        kind: &str,
    ) -> Result<SelectionSnapshot> {
        let _mutation = self.mutations.lock().await;
        let snapshot = self.selection_locked(plugin, kind).await?;
        let Some(record) = &snapshot.record else {
            return Err(Error::ProviderAccount(
                crate::provider::failure::ProviderFailure::account(format!(
                    "plugin '{plugin}' has no '{kind}' resource; add one first"
                )),
            ));
        };
        let now = now_ms();
        if record.is_available(now) {
            return Ok(snapshot);
        }
        if snapshot.auto_switch {
            if let Some(next) = self
                .switch_locked(plugin, kind, &snapshot, std::slice::from_ref(&record.id))
                .await?
            {
                return Ok(next);
            }
        }
        record.ensure_available(now)?;
        unreachable!("unavailable selected resource")
    }

    async fn switch_locked(
        &self,
        plugin: &str,
        kind: &str,
        expected: &SelectionSnapshot,
        excluded: &[String],
    ) -> Result<Option<SelectionSnapshot>> {
        let current = self.selection_locked(plugin, kind).await?;
        if !current.auto_switch || !expected.matches(&current) {
            return Ok(None);
        }
        if current
            .record
            .as_ref()
            .zip(expected.record.as_ref())
            .is_some_and(|(current, expected)| {
                current.updated_at_ms != expected.updated_at_ms
                    || current.private_data != expected.private_data
                    || current.state != expected.state
                    || current.enabled != expected.enabled
            })
        {
            return Ok(None);
        }
        let Some(next) = self
            .resources(plugin, kind)
            .await?
            .into_iter()
            .find(|record| !excluded.contains(&record.id) && record.is_available(now_ms()))
        else {
            return Ok(None);
        };
        let mut policy = self.selection_policy(plugin, kind).await?;
        policy.resource_id = Some(next.id);
        self.save_selection(plugin, kind, policy).await?;
        self.selection_locked(plugin, kind).await.map(Some)
    }

    pub(crate) async fn switch_resource(
        &self,
        plugin: &str,
        kind: &str,
        expected: &SelectionSnapshot,
        excluded: &[String],
    ) -> Result<Option<SelectionSnapshot>> {
        let _mutation = self.mutations.lock().await;
        self.switch_locked(plugin, kind, expected, excluded).await
    }

    pub(crate) async fn replace_models_if_selected(
        &self,
        plugin: &str,
        provider: &str,
        models: &[StoredModel],
        kind: &str,
        expected: &SelectionSnapshot,
        prepared: &ResourceRecord,
    ) -> Result<bool> {
        let _mutation = self.mutations.lock().await;
        let current = self.selection_locked(plugin, kind).await?;
        if !current.matches(expected)
            || current.record.as_ref().is_none_or(|record| {
                record.id != prepared.id
                    || record.updated_at_ms != prepared.updated_at_ms
                    || record.private_data != prepared.private_data
                    || !record.is_available(now_ms())
            })
        {
            return Ok(false);
        }
        self.replace_models_locked(plugin, provider, models).await?;
        Ok(true)
    }
}
