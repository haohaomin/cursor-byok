//! Load independent checklist or history entries in checkpoint order.
use std::future::Future;

use futures_util::future::try_join_all;

use crate::{cursor::services::blob_sync::MAX_BATCH_BLOBS, store::BlobId, Result};

pub(super) async fn ordered<T, F: Future<Output = Result<T>>>(
    ids: &[Vec<u8>],
    read: impl Fn(usize, BlobId) -> F,
) -> Result<Vec<T>> {
    let mut items = Vec::with_capacity(ids.len());
    while items.len() < ids.len() {
        let remaining = &ids[items.len()..];
        let mut reads = Vec::with_capacity(MAX_BATCH_BLOBS);
        for (offset, raw) in remaining.iter().take(MAX_BATCH_BLOBS).enumerate() {
            // Leave repeats for the cache on the next pass. Each occurrence
            // still needs its own ordinal and validation.
            if remaining[..offset].contains(raw) {
                break;
            }
            reads.push(read(items.len() + offset, BlobId::from_bytes(raw)?));
        }
        // A failed read must also drop pending requests for earlier entries.
        items.extend(try_join_all(reads).await?);
    }
    Ok(items)
}

#[cfg(test)]
mod tests;
