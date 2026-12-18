//! Follow system proxy rules for editor traffic outside the Cursor relay.
use std::time::Duration;

use hudsucker::{
    hyper::{
        client::conn::http1,
        header::{HOST, PROXY_AUTHORIZATION},
        upgrade, Method, Request, Response, StatusCode, Uri, Version,
    },
    hyper_util::{
        client::{
            legacy::connect::{
                proxy::{SocksV4, SocksV5, Tunnel},
                HttpConnector,
            },
            proxy::matcher::{Intercept, Matcher},
        },
        rt::TokioIo,
    },
    Body, RequestOrResponse,
};
use hyper_tls::{HttpsConnector, MaybeHttpsStream};
use tokio::net::TcpStream;
use tokio_util::sync::CancellationToken;
use tower::{service_fn, ServiceExt};

use crate::network::{reject_self_proxy, url_host_is_loopback};

type Connection = MaybeHttpsStream<TokioIo<TcpStream>>;
type ConnectError = Box<dyn std::error::Error + Send + Sync>;

pub(super) async fn forward(
    mut request: Request<Body>,
    local_port: u16,
    stop: &CancellationToken,
) -> RequestOrResponse {
    // This header belongs to the editor's hop, including on direct routes.
    request.headers_mut().remove(PROXY_AUTHORIZATION);
    request.headers_mut().remove("proxy-connection");
    let connect = request.method() == Method::CONNECT;
    let dst = if connect {
        let Some(authority) = request.uri().authority() else {
            return failure(StatusCode::BAD_REQUEST);
        };
        let Ok(uri) = Uri::builder()
            .scheme("https")
            .authority(authority.clone())
            .path_and_query("/")
            .build()
        else {
            return failure(StatusCode::BAD_REQUEST);
        };
        uri
    } else {
        request.uri().clone()
    };
    let Ok(url) = url::Url::parse(&dst.to_string()) else {
        return failure(StatusCode::BAD_REQUEST);
    };
    if url_host_is_loopback(&url) {
        return request.into();
    }
    // Resolve each new route independently of BYOK provider settings and credentials.
    let Some(proxy) = Matcher::from_system().intercept(&dst) else {
        return request.into();
    };
    if reject_self_proxy(&proxy.uri().to_string(), local_port).is_err() {
        return failure(StatusCode::BAD_GATEWAY);
    }

    let remote = match stop
        .run_until_cancelled(tokio::time::timeout(
            Duration::from_secs(30),
            open(&proxy, dst, connect),
        ))
        .await
    {
        Some(Ok(Ok(remote))) => remote,
        Some(Ok(Err(_))) => return failure(StatusCode::BAD_GATEWAY),
        Some(Err(_)) => return failure(StatusCode::GATEWAY_TIMEOUT),
        None => return failure(StatusCode::SERVICE_UNAVAILABLE),
    };
    if !connect {
        return forward_http(request, remote, proxy, stop).await;
    }
    // The extension negotiates TLS with its own destination through this tunnel.
    let client = upgrade::on(&mut request);
    tokio::spawn(stop.clone().run_until_cancelled_owned(async move {
        if let Ok(client) = client.await {
            let _ =
                tokio::io::copy_bidirectional(&mut TokioIo::new(client), &mut TokioIo::new(remote))
                    .await;
        }
    }));
    Response::new(Body::empty()).into()
}

fn failure(status: StatusCode) -> RequestOrResponse {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response.into()
}

async fn proxy_socket(uri: Uri) -> Result<Connection, ConnectError> {
    let mut http = HttpConnector::new();
    http.enforce_http(false);
    if uri.scheme_str() == Some("https") {
        let tls = tokio_native_tls::native_tls::TlsConnector::new()?;
        HttpsConnector::from((http, tls.into())).oneshot(uri).await
    } else {
        Ok(MaybeHttpsStream::Http(http.oneshot(uri).await?))
    }
}

async fn open(proxy: &Intercept, mut dst: Uri, connect: bool) -> Result<Connection, ConnectError> {
    let uri = proxy.uri();
    let scheme = uri.scheme_str().unwrap_or_default();
    let connector = service_fn(proxy_socket);
    // hyper-util's SOCKS connectors default to 443 for a missing destination port.
    if !connect && dst.port().is_none() && scheme.starts_with("socks") {
        dst = format!("http://{}:80/", dst.host().ok_or("missing host")?).parse()?;
    }
    match scheme {
        "http" | "https" if !connect => proxy_socket(uri.clone()).await,
        "http" | "https" => {
            let mut tunnel = Tunnel::new(uri.clone(), connector);
            if let Some(auth) = proxy.basic_auth() {
                tunnel = tunnel.with_auth(auth.clone());
            }
            Ok(tunnel.oneshot(dst).await?)
        }
        "socks5" | "socks5h" => {
            let mut socks = SocksV5::new(uri.clone(), connector).local_dns(scheme == "socks5");
            if let Some((user, pass)) = proxy.raw_auth() {
                socks = socks.with_auth(user.to_owned(), pass.to_owned());
            }
            Ok(socks.oneshot(dst).await?)
        }
        "socks4" | "socks4a" => Ok(SocksV4::new(uri.clone(), connector)
            .local_dns(scheme == "socks4")
            .oneshot(dst)
            .await?),
        _ => Err("unsupported proxy scheme".into()),
    }
}

async fn forward_http(
    mut request: Request<Body>,
    remote: Connection,
    proxy: Intercept,
    stop: &CancellationToken,
) -> RequestOrResponse {
    let Some(host) = request
        .uri()
        .authority()
        .and_then(|a| a.as_str().parse().ok())
    else {
        return failure(StatusCode::BAD_REQUEST);
    };
    request.headers_mut().insert(HOST, host);
    *request.version_mut() = Version::HTTP_11;
    if matches!(proxy.uri().scheme_str(), Some("http" | "https")) {
        // HTTP proxies need the absolute URI. SOCKS already reaches the origin.
        if let Some(auth) = proxy.basic_auth() {
            request
                .headers_mut()
                .insert(PROXY_AUTHORIZATION, auth.clone());
        }
    } else {
        *request.uri_mut() = request
            .uri()
            .path_and_query()
            .cloned()
            .map(Uri::from)
            .unwrap_or_default();
    }
    let Ok((mut sender, connection)) = http1::handshake(remote).await else {
        return failure(StatusCode::BAD_GATEWAY);
    };
    tokio::spawn(
        stop.clone()
            .run_until_cancelled_owned(connection.with_upgrades()),
    );
    let client = upgrade::on(&mut request);
    let Ok(mut response) = sender.send_request(request).await else {
        return failure(StatusCode::BAD_GATEWAY);
    };
    if response.status() == StatusCode::PROXY_AUTHENTICATION_REQUIRED {
        return failure(StatusCode::BAD_GATEWAY);
    }
    if response.status() == StatusCode::SWITCHING_PROTOCOLS {
        let server = upgrade::on(&mut response);
        tokio::spawn(stop.clone().run_until_cancelled_owned(async move {
            if let Ok((client, server)) = tokio::try_join!(client, server) {
                let _ = tokio::io::copy_bidirectional(
                    &mut TokioIo::new(client),
                    &mut TokioIo::new(server),
                )
                .await;
            }
        }));
    }
    response.map(Body::from).into()
}
