//! Normalizes provider-specific responses.
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::model::{normalize_provider_tool_call_ids, ModelInvocation};

use super::{Provider, ProviderStream};

pub(super) struct NormalizedProvider {
    inner: Arc<dyn Provider>,
}

impl NormalizedProvider {
    pub(super) fn new(inner: Arc<dyn Provider>) -> Self {
        Self { inner }
    }
}

impl Provider for NormalizedProvider {
    fn resolve_model<'a>(
        &'a self,
        model: crate::model::ModelSpec,
        conversation_id: &'a str,
        run: &'a crate::model::ModelRunState,
    ) -> futures_util::future::BoxFuture<'a, crate::Result<crate::model::ModelSpec>> {
        self.inner.resolve_model(model, conversation_id, run)
    }

    fn stream(
        &self,
        mut invocation: ModelInvocation,
        cancellation: CancellationToken,
    ) -> ProviderStream {
        normalize_provider_tool_call_ids(&mut invocation.request.history);
        self.inner.stream(invocation, cancellation)
    }
}
