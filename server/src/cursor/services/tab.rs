//! Implements Cursor tab metadata services.
use std::net::{IpAddr, SocketAddr};

use axum::{
    body::Body,
    extract::{Extension, State},
    http::{Request, Response},
    routing::post,
    Router,
};

use crate::{
    api::cursor::proxy,
    cursor::transport::TransportRegistry,
    store::{TabMode, TabSettings},
    Error, Result,
};

pub const TAB_PATHS: [&str; 16] = [
    "/aiserver.v1.AiService/StreamCpp",
    "/aiserver.v1.AiService/StreamNextCursorPrediction",
    "/aiserver.v1.AiService/GetCppEditClassification",
    "/aiserver.v1.AiService/RefreshTabContext",
    "/aiserver.v1.AiService/CppConfig",
    "/aiserver.v1.AiService/CppEditHistoryStatus",
    "/aiserver.v1.AiService/CppAppend",
    "/aiserver.v1.AiService/CppEditHistoryAppend",
    "/aiserver.v1.AiService/ReportAiCodeChangeMetrics",
    "/aiserver.v1.AiService/WriteGitBranchName",
    "/aiserver.v1.CppService/AvailableModels",
    "/aiserver.v1.CppService/RecordCppFate",
    "/aiserver.v1.FileSyncService/FSSyncFile",
    "/aiserver.v1.FileSyncService/FSIsEnabledForUser",
    "/aiserver.v1.FileSyncService/FSConfig",
    "/aiserver.v1.FileSyncService/FSUploadFile",
];

pub fn is_tab_path(path: &str) -> bool {
    TAB_PATHS.contains(&path)
}

// Check at save time and again against the port actually bound on startup.
// Other local TAB servers can use a different port or a different address.
pub(crate) fn reject_self_target(
    settings: &TabSettings,
    listener: Option<SocketAddr>,
) -> Result<()> {
    let Some(listener) = listener.filter(|_| settings.mode == TabMode::Custom) else {
        return Ok(());
    };
    let url = url::Url::parse(settings.address.trim())
        .map_err(|error| Error::Config(format!("invalid TAB service address: {error}")))?;
    if url.port_or_known_default() != Some(listener.port()) {
        return Ok(());
    }
    let bound = listener.ip().to_canonical();
    let matches = |ip: IpAddr| {
        ip == bound
            || (bound.is_unspecified() && ip.is_loopback())
            || (bound.is_loopback() && ip.is_unspecified())
    };
    let same_host = match url.host() {
        Some(url::Host::Ipv4(ip)) => matches(ip.into()),
        Some(url::Host::Ipv6(ip)) => matches(ip.to_canonical()),
        Some(url::Host::Domain(_)) => {
            (bound.is_loopback() || bound.is_unspecified())
                && crate::network::url_host_is_loopback(&url)
        }
        None => false,
    };
    if same_host {
        return Err(Error::Config(
            "TAB service address cannot point to the Cursor BYOK server".into(),
        ));
    }
    Ok(())
}

pub fn router() -> Router<TransportRegistry> {
    TAB_PATHS.into_iter().fold(Router::new(), |router, path| {
        router.route(path, post(forward))
    })
}

async fn forward(
    State(registry): State<TransportRegistry>,
    Extension(upstream): Extension<proxy::CursorProxy>,
    request: Request<Body>,
) -> Result<Response<Body>> {
    let settings = registry.store().tab_settings().await?;
    reject_self_target(&settings, request.extensions().get::<SocketAddr>().copied())?;
    match settings.service_url() {
        Some(service_url) => proxy::forward_to_service(&upstream, request, service_url).await,
        None => proxy::forward(Extension(upstream), request).await,
    }
}
