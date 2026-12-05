//! Expose typed failure categories, never backend bodies, URLs or authentication headers.
use rmcp::{
    service::{ClientInitializeError, ServiceError},
    transport::{streamable_http_client::StreamableHttpError, DynamicTransportError},
};

pub(super) fn failure(
    backend: &str,
    operation: &str,
    error: &(dyn std::error::Error + 'static),
) -> crate::Error {
    let cause = category(error);
    tracing::warn!(backend, operation, cause, "MCP backend operation failed");
    crate::Error::Provider(format!(
        "MCP backend {backend} {operation} failed ({cause}); no tool call was retried"
    ))
}

fn category(error: &(dyn std::error::Error + 'static)) -> String {
    if let Some(error) = error.downcast_ref::<ClientInitializeError>() {
        return match error {
            ClientInitializeError::TransportError { error, .. } => category(error),
            ClientInitializeError::LegacyFallbackFailed { fallback, .. } => {
                category(fallback.as_ref())
            }
            ClientInitializeError::JsonRpcError(error) => format!("JSON-RPC {}", error.code.0),
            ClientInitializeError::Cancelled => "cancelled".into(),
            _ => "protocol negotiation".into(),
        };
    }
    if let Some(error) = error.downcast_ref::<ServiceError>() {
        return match error {
            ServiceError::TransportSend(error) => category(error),
            ServiceError::McpError(error) => format!("JSON-RPC {}", error.code.0),
            ServiceError::Timeout { .. } => "timeout".into(),
            ServiceError::TransportClosed => "connection closed".into(),
            ServiceError::Cancelled { .. } => "cancelled".into(),
            _ => "invalid protocol response".into(),
        };
    }
    if let Some(error) = error.downcast_ref::<DynamicTransportError>() {
        return category(error.error.as_ref());
    }
    if let Some(error) = error.downcast_ref::<StreamableHttpError<mcp_http::Error>>() {
        return match error {
            StreamableHttpError::Client(error) => category(error),
            StreamableHttpError::HttpStatus(error) => format!("HTTP {}", error.status),
            StreamableHttpError::AuthRequired(_) => "HTTP 401 authentication required".into(),
            StreamableHttpError::InsufficientScope(_) => "HTTP 403 insufficient scope".into(),
            StreamableHttpError::ResponseBodyTooLarge { .. } => "response size limit".into(),
            StreamableHttpError::SessionExpired => "session expired".into(),
            // rmcp retains a status plus a body preview for unchallenged 4xx.
            // Read only the numeric status and discard all backend-controlled text.
            StreamableHttpError::UnexpectedServerResponse(message) => message
                .strip_prefix("HTTP ")
                .and_then(|text| text.split_whitespace().next())
                .and_then(|status| status.parse::<u16>().ok())
                .filter(|status| (100..600).contains(status))
                .map(|status| format!("HTTP {status}"))
                .unwrap_or_else(|| "invalid HTTP/MCP response".into()),
            _ => "invalid HTTP/MCP response".into(),
        };
    }
    if let Some(error) = error.downcast_ref::<mcp_http::Error>() {
        if let Some(status) = error.status() {
            return format!("HTTP {}", status.as_u16());
        }
        if error.is_timeout() {
            return "timeout".into();
        }
        if error.is_connect() {
            let mut source = std::error::Error::source(error);
            while let Some(error) = source {
                // Inspect locally to categorize; none of this untrusted text is emitted.
                let text = error.to_string().to_ascii_lowercase();
                if text.contains("dns") {
                    return "DNS resolution".into();
                }
                if ["tls", "certificate", "ssl"]
                    .iter()
                    .any(|word| text.contains(word))
                {
                    return "TLS handshake".into();
                }
                source = error.source();
            }
            return "connection failure".into();
        }
        return "HTTP transport".into();
    }
    "transport failure".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diagnostics_discard_backend_bodies_and_protocol_error_data() {
        let secret = "Authorization: Bearer never-log-this-token";
        let http_error = StreamableHttpError::<mcp_http::Error>::UnexpectedServerResponse(
            format!("HTTP 401 Unauthorized: {secret}").into(),
        );
        let protocol_error = ServiceError::McpError(rmcp::ErrorData::internal_error(
            secret,
            Some(serde_json::json!({"token":secret})),
        ));
        assert_eq!(category(&http_error), "HTTP 401");
        assert_eq!(category(&protocol_error), "JSON-RPC -32603");
        for error in [&http_error as &dyn std::error::Error, &protocol_error] {
            assert!(!failure("test", "initialization", error)
                .to_string()
                .contains(secret));
        }
    }
}
