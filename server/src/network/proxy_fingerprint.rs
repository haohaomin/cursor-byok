//! Detects changes to the inputs reqwest 0.12 / hyper-util 0.1 use for routing.
use std::hash::{Hash, Hasher};

use hudsucker::{hyper::Uri, hyper_util::client::proxy::matcher::Matcher};

use crate::store::ProxySettingsSecret;

#[derive(Default)]
struct SystemProxy {
    http: String,
    https: String,
    bypass: String,
}

impl SystemProxy {
    fn hash_routes(self, all: String, hash: &mut impl Hasher) {
        // Let reqwest's matcher choose ALL_PROXY only for schemes without a
        // usable address. Check both schemes before applying any host exclusions.
        let matcher = Matcher::builder()
            .http(self.http)
            .https(self.https)
            .all(all)
            .build();
        for target in ["http://route.invalid", "https://route.invalid"] {
            let route = matcher.intercept(&Uri::from_static(target));
            route
                .as_ref()
                .map(|p| (p.uri(), p.basic_auth(), p.raw_auth()))
                .hash(hash);
        }
        self.bypass.hash(hash);
    }
}

#[test]
fn each_scheme_tracks_its_selected_proxy_and_authentication() {
    let route = |http: &str, https: &str, all: &str| {
        let mut hash = std::hash::DefaultHasher::new();
        SystemProxy {
            http: http.into(),
            https: https.into(),
            bypass: "route.invalid".into(),
        }
        .hash_routes(all.into(), &mut hash);
        hash.finish()
    };
    let a = "http://127.0.0.1:7801";
    let b = "http://127.0.0.1:7802";
    assert_eq!(route(a, b, ""), route(a, "", b));
    assert_eq!(route(a, b, ""), route("unknown://proxy", b, a));
    assert_ne!(route(a, b, ""), route(b, a, ""));
    assert_ne!(route(a, "", a), route(a, "", b));
    for scheme in ["http", "socks5h"] {
        let first = format!("{scheme}://test:one@127.0.0.1:7801");
        let second = format!("{scheme}://test:two@127.0.0.1:7801");
        assert_ne!(route(a, &first, ""), route(a, &second, ""));
    }
}

// hyper-util takes the first Unicode value, including an empty uppercase value.
fn proxy_env(name: &str) -> String {
    std::env::var(name)
        .or_else(|_| std::env::var(name.to_ascii_lowercase()))
        .unwrap_or_default()
}

pub(super) fn read(settings: &ProxySettingsSecret) -> Option<u64> {
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    settings.mode.is_custom().hash(&mut hash);
    if settings.mode.is_custom() {
        settings.address.hash(&mut hash);
        settings.auth_enabled.hash(&mut hash);
        if settings.auth_enabled {
            settings.username.hash(&mut hash);
            settings.password.hash(&mut hash);
        }
    } else if std::env::var_os("REQUEST_METHOD").is_none() {
        // In CGI mode hyper-util disables the entire system matcher.
        let system = SystemProxy {
            http: proxy_env("HTTP_PROXY"),
            https: proxy_env("HTTPS_PROXY"),
            bypass: proxy_env("NO_PROXY"),
        };
        #[cfg(target_os = "macos")]
        let system = macos::with_system(system)?;
        #[cfg(windows)]
        let system = windows::with_system(system)?;
        system.hash_routes(proxy_env("ALL_PROXY"), &mut hash);
    }
    // This value and its inputs are never logged (proxy URLs may contain credentials).
    Some(hash.finish())
}

#[cfg(target_os = "macos")]
mod macos {
    use super::SystemProxy;
    use system_configuration::{
        core_foundation::{
            base::CFType, dictionary::CFDictionary, number::CFNumber, string::CFString,
        },
        dynamic_store::SCDynamicStoreBuilder,
    };

    pub(super) fn with_system(mut system: SystemProxy) -> Option<SystemProxy> {
        if system.http.is_empty() || system.https.is_empty() {
            let store = SCDynamicStoreBuilder::new("cursor-byok-proxy").build()?;
            apply_settings(&store.get_proxies()?, &mut system);
        }
        Some(system)
    }

    fn apply_settings(proxies: &CFDictionary<CFString, CFType>, system: &mut SystemProxy) {
        // These are the six SCDynamicStore keys read by hyper-util's matcher.
        // PAC/SOCKS/exclusions are not consumed by that backend on macOS.
        for (scheme, address) in [("HTTP", &mut system.http), ("HTTPS", &mut system.https)] {
            if !address.is_empty() {
                continue;
            }
            let number = |key| {
                proxies
                    .find(CFString::new(&format!("{scheme}{key}")))
                    .and_then(|value| value.downcast::<CFNumber>())
                    .and_then(|value| value.to_i32())
            };
            if number("Enable") != Some(1) {
                continue;
            }
            if let Some(host) = proxies
                .find(CFString::new(&format!("{scheme}Proxy")))
                .and_then(|value| value.downcast::<CFString>())
            {
                *address = match number("Port") {
                    Some(port) => format!("{host}:{port}"),
                    None => host.to_string(),
                };
            }
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::hash::Hasher;
        use system_configuration::core_foundation::base::TCFType;

        fn snapshot(enabled: i32, host: &str, port: i32, https: i32) -> u64 {
            system_snapshot(enabled, host, port, https, "", "")
        }

        fn system_snapshot(
            enabled: i32,
            host: &str,
            port: i32,
            https: i32,
            http_env: &str,
            https_env: &str,
        ) -> u64 {
            let pairs = [
                (
                    CFString::new("HTTPEnable"),
                    CFNumber::from(enabled).as_CFType(),
                ),
                (CFString::new("HTTPProxy"), CFString::new(host).as_CFType()),
                (CFString::new("HTTPPort"), CFNumber::from(port).as_CFType()),
                (
                    CFString::new("HTTPSEnable"),
                    CFNumber::from(https).as_CFType(),
                ),
                (CFString::new("HTTPSProxy"), CFString::new(host).as_CFType()),
                (CFString::new("HTTPSPort"), CFNumber::from(port).as_CFType()),
            ];
            let mut hash = std::collections::hash_map::DefaultHasher::new();
            let mut system = SystemProxy {
                http: http_env.into(),
                https: https_env.into(),
                ..Default::default()
            };
            apply_settings(&CFDictionary::from_CFType_pairs(&pairs), &mut system);
            system.hash_routes(String::new(), &mut hash);
            hash.finish()
        }

        #[test]
        fn macos_proxy_snapshot_tracks_enable_host_port_and_https() {
            let base = snapshot(1, "127.0.0.1", 7890, 1);
            assert_eq!(base, snapshot(1, "127.0.0.1", 7890, 1));
            for changed in [
                snapshot(0, "127.0.0.1", 7890, 1),
                snapshot(1, "127.0.0.2", 7890, 1),
                snapshot(1, "127.0.0.1", 7891, 1),
                snapshot(1, "127.0.0.1", 7890, 0),
            ] {
                assert_ne!(base, changed);
            }
            assert_eq!(snapshot(0, "old", 7890, 0), snapshot(0, "unused", 8888, 0));
        }

        #[test]
        fn macos_tracks_only_schemes_without_an_environment_proxy() {
            let http = |a, b| system_snapshot(a, "localhost", 7890, b, "", "env");
            let https = |a, b| system_snapshot(a, "localhost", 7890, b, "env", "");
            assert_eq!(http(1, 1), http(1, 0));
            assert_ne!(http(1, 1), http(0, 1));
            assert_eq!(https(1, 1), https(0, 1));
            assert_ne!(https(1, 1), https(1, 0));
        }

        #[test]
        fn macos_current_proxy_snapshot_can_be_read_without_modifying_it() {
            assert!(with_system(SystemProxy::default()).is_some());
        }
    }
}

#[cfg(windows)]
mod windows {
    use super::SystemProxy;
    use windows_registry::{Key, CURRENT_USER};

    pub(super) fn with_system(mut system: SystemProxy) -> Option<SystemProxy> {
        if system.http.is_empty() || system.https.is_empty() || system.bypass.is_empty() {
            let settings =
                CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
            apply_settings(settings, &mut system)?;
        }
        Some(system)
    }

    fn apply_settings(
        settings: windows_registry::Result<Key>,
        system: &mut SystemProxy,
    ) -> Option<()> {
        let settings = match settings {
            Ok(key) => key,
            // hyper-util treats a missing key as proxy disabled.
            Err(error) if matches!(error.code().0 as u32, 0x8007_0002 | 0x8007_0003) => {
                return Some(())
            }
            Err(_) => return None,
        };
        if settings.get_u32("ProxyEnable").unwrap_or(0) == 0 {
            return Some(());
        }
        if system.http.is_empty() || system.https.is_empty() {
            if let Ok(server) = settings.get_string("ProxyServer") {
                for address in [&mut system.http, &mut system.https] {
                    if address.is_empty() {
                        address.clone_from(&server);
                    }
                }
            }
        }
        if system.bypass.is_empty() {
            if let Ok(value) = settings.get_string("ProxyOverride") {
                system.bypass = value
                    .split(';')
                    .map(str::trim)
                    .collect::<Vec<_>>()
                    .join(",")
                    .replace("*.", "");
            }
        }
        Some(())
    }

    #[test]
    fn missing_internet_settings_hash_as_disabled_but_access_errors_preserve_the_pool() {
        use std::hash::{DefaultHasher, Hasher};
        use windows_sys::Win32::Foundation::{
            ERROR_ACCESS_DENIED, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND,
        };

        let snapshot = |code: u32| {
            let mut hash = DefaultHasher::new();
            let error = std::io::Error::from_raw_os_error(code as i32);
            let mut system = SystemProxy::default();
            apply_settings(Err(error.into()), &mut system)?;
            system.hash_routes(String::new(), &mut hash);
            Some(hash.finish())
        };
        let mut disabled = DefaultHasher::new();
        SystemProxy::default().hash_routes(String::new(), &mut disabled);
        assert_eq!(snapshot(ERROR_FILE_NOT_FOUND), Some(disabled.finish()));
        assert_eq!(snapshot(ERROR_PATH_NOT_FOUND), Some(disabled.finish()));
        assert_eq!(snapshot(ERROR_ACCESS_DENIED), None);
    }
}
