//! Runtime ownership for one logical model call, including its outer retries.
use parking_lot::Mutex;

#[derive(Debug, Default)]
pub struct ModelCallState {
    pub(crate) resource: Mutex<Option<ResourceBinding>>,
}

#[derive(Clone, Debug)]
pub(crate) struct ResourceBinding {
    pub scope: String,
    pub id: String,
    pub selection_revision: String,
    pub auto_switch: bool,
    pub emitted: bool,
    pub tried: Vec<String>,
}
