//! Allocates correlation IDs shared by context requests and tool executions.
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc,
};

use crate::{Error, Result};

#[derive(Clone, Default)]
pub(crate) struct MessageIds(Arc<AtomicU32>);

impl MessageIds {
    pub(crate) fn next(&self) -> Result<u32> {
        self.0
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
            .map(|previous| previous + 1)
            .map_err(|_| Error::Protocol("Cursor message id space exhausted".into()))
    }
}
