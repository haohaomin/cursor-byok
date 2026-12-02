//! Management of host-owned account selection; it never changes plugin credentials.
use super::*;
use crate::model::{ModelCallState, ResourceBinding};
use crate::plugin::state::SelectionSnapshot;

impl PluginRegistry {
    pub(super) async fn call_resource(
        &self,
        plugin: &str,
        kind: &str,
        call: &ModelCallState,
    ) -> Result<ResourceRecord> {
        let scope = format!("{plugin}/{kind}");
        let binding = call.resource.lock().clone();
        if let Some(binding) = binding {
            if binding.scope != scope {
                return Err(Error::Protocol(
                    "a logical model call cannot change its resource scope".into(),
                ));
            }
            let record = self.find_record(plugin, kind, &binding.id).await?;
            if record.is_available(now_ms()) {
                return Ok(record);
            }
            if let Some(next) = self
                .switch_call_resource(plugin, kind, call, &record)
                .await?
            {
                return Ok(next);
            }
            record.ensure_available(now_ms())?;
            return Ok(record);
        }
        let selected = self.inner.state.choose_resource(plugin, kind).await?;
        let record = selected.record.expect("a selected resource is present");
        *call.resource.lock() = Some(ResourceBinding {
            scope,
            id: record.id.clone(),
            selection_revision: selected.revision,
            auto_switch: selected.auto_switch,
            emitted: false,
            tried: vec![record.id.clone()],
        });
        Ok(record)
    }

    pub(super) async fn switch_call_resource(
        &self,
        plugin: &str,
        kind: &str,
        call: &ModelCallState,
        record: &ResourceRecord,
    ) -> Result<Option<ResourceRecord>> {
        let Some(binding) = call.resource.lock().clone() else {
            return Ok(None);
        };
        if binding.emitted || !binding.auto_switch || binding.id != record.id {
            return Ok(None);
        }
        let expected = SelectionSnapshot {
            record: Some(record.clone()),
            auto_switch: binding.auto_switch,
            revision: binding.selection_revision,
        };
        let Some(next) = self
            .inner
            .state
            .switch_resource(plugin, kind, &expected, &binding.tried)
            .await?
        else {
            return Ok(None);
        };
        let record = next.record.expect("a replacement resource is present");
        let mut tried = binding.tried;
        tried.push(record.id.clone());
        *call.resource.lock() = Some(ResourceBinding {
            scope: binding.scope,
            id: record.id.clone(),
            selection_revision: next.revision,
            auto_switch: next.auto_switch,
            emitted: false,
            tried,
        });
        Ok(Some(record))
    }

    pub async fn set_resource_selection(&self, plugin: &str, kind: &str, id: &str) -> Result<()> {
        let _operation = self.begin_operation()?;
        self.inner
            .state
            .set_resource_selection(plugin, kind, id)
            .await
    }

    pub async fn set_resource_auto_switch(
        &self,
        plugin: &str,
        kind: &str,
        enabled: bool,
    ) -> Result<()> {
        let _operation = self.begin_operation()?;
        if self.inner.state.resources(plugin, kind).await?.is_empty() {
            return Err(Error::RunNotFound(format!("plugin resource type {kind}")));
        }
        self.inner
            .state
            .set_resource_auto_switch(plugin, kind, enabled)
            .await
    }
}
