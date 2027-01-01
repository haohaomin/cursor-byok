//! Runtime ownership for one logical model call, including its outer retries.
use crate::network::ConnectionAttempt;
use parking_lot::Mutex;
use std::{collections::HashMap, sync::Arc};

#[derive(Debug, Default)]
pub struct ModelCallState {
    pub run: Arc<super::ModelRunState>,
    pub(crate) auxiliary: bool,
    pub(crate) connection: Option<Arc<ConnectionAttempt>>,
    pub(crate) resource: Arc<Mutex<Option<ResourceBinding>>>,
    pub(crate) alias_attempt: Option<super::ModelAliasCall>,
    pub(crate) alias_attempt_count: std::sync::atomic::AtomicU32,
    candidates: Mutex<HashMap<String, Arc<ModelCallState>>>,
}

impl ModelCallState {
    pub fn for_run(run: Arc<super::ModelRunState>) -> Self {
        Self {
            run,
            auxiliary: false,
            connection: None,
            resource: Arc::default(),
            alias_attempt: None,
            alias_attempt_count: Default::default(),
            candidates: Mutex::default(),
        }
    }

    pub(crate) fn with_alias_attempt(
        &self,
        attempt: super::ModelAliasCall,
        connection: Arc<ConnectionAttempt>,
    ) -> Arc<Self> {
        Arc::new(Self {
            resource: self.resource.clone(),
            connection: Some(connection),
            auxiliary: self.auxiliary,
            alias_attempt: Some(attempt),
            ..Self::for_run(self.run.clone())
        })
    }

    pub(crate) fn auxiliary(run: Arc<super::ModelRunState>) -> Self {
        Self {
            auxiliary: true,
            ..Self::for_run(run)
        }
    }

    /// Account selection belongs to a candidate's logical call. A fallback to
    /// another plugin must never inherit the previous plugin's resource scope.
    pub fn candidate(&self, target_id: &str) -> Arc<Self> {
        self.candidates
            .lock()
            .entry(target_id.to_owned())
            .or_insert_with(|| Arc::new(Self::for_run(self.run.clone())))
            .clone()
    }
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
