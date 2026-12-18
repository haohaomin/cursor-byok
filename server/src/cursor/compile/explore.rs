//! Use only explicitly priced, client-selected models in the parent's channel.
use crate::{
    store::{Store, TokenPricingSettings},
    Result,
};

fn cheaper(candidate: &TokenPricingSettings, parent: &TokenPricingSettings) -> bool {
    candidate.input_per_million <= parent.input_per_million
        && candidate.output_per_million <= parent.output_per_million
        && candidate.cache_read_per_million <= parent.cache_read_per_million
        && candidate.cache_write_per_million <= parent.cache_write_per_million
        && (candidate.input_per_million < parent.input_per_million
            || candidate.output_per_million < parent.output_per_million)
}

pub(super) async fn select(
    store: &Store,
    parent: &str,
    candidates: &[&str],
) -> Result<Option<String>> {
    if candidates.is_empty() || !store.cheaper_explore().await? {
        return Ok(None);
    }
    let prices = store.model_pricing_settings().await?;
    let Some(parent_price) = prices.iter().find(|entry| entry.model_hash == parent) else {
        return Ok(None);
    };
    let peers = store.channel_peers(parent).await?;
    let selected = prices
        .iter()
        .filter(|entry| {
            candidates.contains(&entry.model_hash.as_str())
                && peers.contains(&entry.model_hash)
                && cheaper(&entry.pricing, &parent_price.pricing)
        })
        .min_by(|a, b| {
            a.pricing
                .input_per_million
                .total_cmp(&b.pricing.input_per_million)
                .then_with(|| {
                    a.pricing
                        .output_per_million
                        .total_cmp(&b.pricing.output_per_million)
                })
                .then_with(|| a.model_hash.cmp(&b.model_hash))
        });
    Ok(selected.map(|entry| entry.model_hash.clone()))
}
