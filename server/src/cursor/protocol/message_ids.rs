//! Allocates correlation IDs shared by context requests and tool executions.
use std::sync::Arc;

use parking_lot::Mutex;

use crate::{Error, Result};

#[derive(Clone, Default)]
pub(crate) struct MessageIds(Arc<Mutex<u32>>);

impl MessageIds {
    pub(crate) fn next(&self) -> Result<u32> {
        let mut id = self.0.lock();
        *id = id
            .checked_add(1)
            .ok_or_else(|| Error::Protocol("Cursor message id space exhausted".into()))?;
        Ok(*id)
    }
}
