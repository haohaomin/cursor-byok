//! Credential-free model-group catalog derived from currently available sources.
use super::{Alias, AliasSource};
use crate::{model::ModelConfig, plugin::PluginModelDescriptor};

#[derive(Clone, Debug)]
pub struct AliasCatalogEntry {
    pub id: String,
    pub display_name: String,
    pub description: String,
    pub context_window_tokens: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub images: bool,
}

pub fn catalog(
    aliases: &[Alias],
    models: &[ModelConfig],
    plugins: &[PluginModelDescriptor],
) -> Vec<AliasCatalogEntry> {
    aliases
        .iter()
        .filter(|alias| alias.config.enabled)
        .filter_map(|alias| {
            let mut count = 0;
            let mut context = None;
            let mut output = None;
            let mut images = true;
            for target in alias.config.targets.iter().filter(|target| target.enabled) {
                let capability = match &target.source {
                    AliasSource::Api {
                        model_hash: Some(hash),
                    } => models
                        .iter()
                        .find(|model| &model.model_hash == hash)
                        .map(|model| {
                            (
                                model.context_window_tokens,
                                model.max_output_tokens(),
                                !model.strip_images,
                            )
                        }),
                    AliasSource::Plugin { model_id } => plugins
                        .iter()
                        .find(|model| model.enabled && &model.id == model_id)
                        .map(|model| (None, model.max_output_tokens, model.images)),
                    AliasSource::Api { model_hash: None } => None,
                };
                if let Some((source_context, source_output, source_images)) = capability {
                    count += 1;
                    context = clamp(context, source_context);
                    output = clamp(output, source_output);
                    images &= source_images;
                }
            }
            (count > 0).then(|| AliasCatalogEntry {
                id: alias.id.clone(),
                display_name: alias.config.display_name.clone(),
                description: alias.config.description.clone(),
                context_window_tokens: context,
                max_output_tokens: output,
                images,
            })
        })
        .collect()
}

pub fn clamp(left: Option<u64>, right: Option<u64>) -> Option<u64> {
    match (left, right) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (None, value) | (value, None) => value,
    }
}
