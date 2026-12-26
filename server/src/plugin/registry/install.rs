//! Serializes directory installation with reset and active plugin operations.
use super::*;
use crate::plugin::user_install::PrepareOutcome;

#[cfg(test)]
mod proxy_tests;
#[cfg(test)]
mod stream_tests;
#[cfg(test)]
mod tests;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum InstallPluginResponse {
    Installed {
        id: String,
        name: String,
        replaced: bool,
    },
    Exists {
        id: String,
        name: String,
    },
    Busy,
}
impl PluginRegistry {
    pub async fn install_plugin(
        &self,
        source: std::path::PathBuf,
        replacement_id: Option<String>,
    ) -> Result<InstallPluginResponse> {
        let registry = self.clone();
        // A disconnected HTTP caller must not leave files committed with stale caches.
        tokio::spawn(async move {
            registry
                .install_inner(&source, replacement_id.as_deref())
                .await
        })
        .await
        .map_err(|error| Error::Config(format!("plugin installation task failed: {error}")))?
    }

    async fn install_inner(
        &self,
        source: &Path,
        replacement_id: Option<&str>,
    ) -> Result<InstallPluginResponse> {
        let _lifecycle = self.inner.reset_lock.lock().await;
        let operation = self.begin_operation()?;
        let executable = self.executable()?;
        let pending = match self
            .inner
            .catalog
            .install_user_plugin(source, &executable, replacement_id)
            .await?
        {
            PrepareOutcome::Exists { id, name } => {
                return Ok(InstallPluginResponse::Exists { id, name })
            }
            PrepareOutcome::Pending(pending) => pending,
        };
        drop(operation);
        let Ok(_exclusive) = self.inner.operations.try_write() else {
            return Ok(InstallPluginResponse::Busy);
        };
        let streams = self.inner.model_streams.read().clone();
        let Ok(_streams) = streams.try_write() else {
            return Ok(InstallPluginResponse::Busy);
        };
        let id = pending.id.clone();
        let name = pending.name.clone();
        let replaced = pending.replaced;
        // A refresh may have rotated credentials before a failed disk write.
        // Preserve that journal before changing the code that interprets it.
        let prefix = format!("{id}/");
        let pending_resources = self
            .inner
            .pending_preparations
            .lock()
            .await
            .keys()
            .filter_map(|key| {
                key.strip_prefix(&prefix)
                    .and_then(|tail| tail.split_once('/'))
            })
            .map(|(kind, record)| (kind.to_owned(), record.to_owned()))
            .collect::<Vec<_>>();
        for (kind, record) in pending_resources {
            self.persist_pending_preparation(&id, &kind, &record)
                .await?;
        }
        if let Some(worker) = self.inner.workers.lock().await.remove(&id) {
            worker.stop().await;
        }
        pending.commit()?;
        self.inner
            .oauth_sessions
            .lock()
            .await
            .retain(|_, session| session.plugin_id != id);
        *self.inner.entries.write().await = None;
        Ok(InstallPluginResponse::Installed { id, name, replaced })
    }
}
