//! Model-group management through the same Store used by provider routing.
use super::ControlService;
use crate::{
    alias::{Alias, AliasInput, AliasSettings, AliasSettingsPatch},
    Result,
};

impl ControlService {
    pub async fn alias_metrics(&self) -> Result<Vec<crate::model::ModelAliasMetrics>> {
        self.store.alias_metrics().await
    }

    pub async fn aliases(&self) -> Result<Vec<Alias>> {
        self.store.aliases().await
    }

    pub async fn create_alias(&self, input: &AliasInput) -> Result<Alias> {
        self.store.create_alias(input).await
    }

    pub async fn update_alias(&self, id: &str, input: &AliasInput) -> Result<Alias> {
        self.store.update_alias(id, input).await
    }

    pub async fn delete_alias(&self, id: &str) -> Result<()> {
        self.store.delete_alias(id).await
    }

    pub async fn reorder_aliases(&self, ids: &[String]) -> Result<Vec<Alias>> {
        self.store.reorder_aliases(ids).await?;
        self.store.aliases().await
    }

    pub async fn alias_settings(&self) -> Result<AliasSettings> {
        self.store.alias_settings().await
    }

    pub async fn set_alias_settings(&self, settings: &AliasSettings) -> Result<AliasSettings> {
        self.store.set_alias_settings(settings).await?;
        Ok(settings.clone())
    }

    pub(crate) async fn patch_alias_settings(
        &self,
        patch: AliasSettingsPatch,
    ) -> Result<AliasSettings> {
        self.store.patch_alias_settings(patch).await
    }
}
