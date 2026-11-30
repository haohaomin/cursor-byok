// Exact upstream cache method and network builder; constant persisted-settings fixture.
use std::{sync::Arc, time::Duration};
use tokio::sync::RwLock;
type Result<T> = std::result::Result<T, reqwest::Error>;
#[derive(Clone, Default, PartialEq, Eq)]
struct Mode { custom: bool }
impl Mode { fn is_custom(&self) -> bool { self.custom } }
#[derive(Clone, Default, PartialEq, Eq)]
struct ProxySettingsSecret { mode: Mode, address: String, auth_enabled: bool, username: String, password: String }
struct Store;
impl Store { async fn proxy_settings_secret(&self) -> Result<ProxySettingsSecret> { Ok(ProxySettingsSecret::default()) } }
struct HostContext { store: Store, http_client: Arc<RwLock<Option<(ProxySettingsSecret, reqwest::Client)>>> }
impl HostContext {
    async fn http_client(&self) -> Result<reqwest::Client> {
        let settings = self.store.proxy_settings_secret().await?;
        if let Some((cached_settings, client)) = self.http_client.read().await.as_ref() {
            if cached_settings == &settings {
                return Ok(client.clone());
            }
        }
        let mut cache = self.http_client.write().await;
        if let Some((cached_settings, client)) = cache.as_ref() {
            if cached_settings == &settings {
                return Ok(client.clone());
            }
        }
        let client = crate::network::client_builder_from_settings(&settings)?
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(30))
            .build()?;
        *cache = Some((settings, client.clone()));
        Ok(client)
    }
}
mod network {
use super::*;
const LOCAL_NO_PROXY: &str = "localhost,127.0.0.0/8,::1";
pub(crate) fn client_builder_from_settings(
    settings: &ProxySettingsSecret,
) -> Result<reqwest::ClientBuilder> {
    // Use the platform TLS stack for compatibility with provider gateways that
    // only offer legacy TLS 1.2 cipher suites unsupported by rustls.
    let mut builder = reqwest::Client::builder().use_native_tls();
    if settings.mode.is_custom() {
        builder = builder.proxy(custom_proxy(settings)?);
    }
    Ok(builder)
}
fn custom_proxy(settings: &ProxySettingsSecret) -> Result<reqwest::Proxy> {
    let mut proxy = reqwest::Proxy::all(&settings.address)?
        .no_proxy(reqwest::NoProxy::from_string(LOCAL_NO_PROXY));
    if settings.auth_enabled {
        proxy = proxy.basic_auth(&settings.username, &settings.password);
    }
    Ok(proxy)
}
}
#[test]
fn system_proxy_change_must_update_plugin_route() {
    // This crate runs only this test, in a separate process. The host proxy is unchanged.
    for key in ["HTTP_PROXY","http_proxy","HTTPS_PROXY","https_proxy","ALL_PROXY","all_proxy","NO_PROXY","no_proxy","REQUEST_METHOD"] { std::env::remove_var(key); }
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async {
        async fn endpoint(label: &'static str) -> (String,tokio::task::JoinHandle<()>) {
            let listener=tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address=format!("http://{}",listener.local_addr().unwrap());
            let app=axum::Router::new().fallback(move || async move { label });
            let task=tokio::spawn(async move { axum::serve(listener,app).await.unwrap(); });
            (address,task)
        }
        let (a,task_a)=endpoint("A").await;
        let (b,task_b)=endpoint("B").await;
        std::env::set_var("HTTP_PROXY",&a);
        std::env::set_var("NO_PROXY","");
        let host=HostContext{store:Store,http_client:Arc::new(RwLock::new(None))};
        let request=|client:reqwest::Client| async move { client.get("http://pool-test.invalid/probe").timeout(Duration::from_secs(3)).send().await.unwrap().text().await.unwrap() };
        assert_eq!(request(host.http_client().await.unwrap()).await,"A");
        std::env::set_var("HTTP_PROXY",&b);
        tokio::time::sleep(Duration::from_millis(2100)).await;
        let observed=request(host.http_client().await.unwrap()).await;
        task_a.abort(); task_b.abort();
        assert_eq!(observed,"B","candidate reused route A after environment proxy changed to B");
    });
}
