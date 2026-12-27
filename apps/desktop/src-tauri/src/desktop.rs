use std::{
    process::{Command, ExitCode},
    sync::{Arc, Mutex},
    time::Duration,
};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

use axum::{
    extract::{Extension, Json},
    http::StatusCode,
    routing::post,
    Router,
};
use tauri::{
    async_runtime::JoinHandle, webview::Color, AppHandle, Manager, RunEvent, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;
use tokio_util::sync::CancellationToken;

#[cfg(dev)]
use cursor_server::config::ConsoleSource;
use cursor_server::{control::PluginInstallAuthorizer, App, Config, Result};

#[cfg(not(dev))]
use crate::frontend;
use crate::startup::{self, StartupDiagnostics};
use crate::tray;

mod exit;
use exit::{Decision, ExitState};

pub(crate) const MAIN_WINDOW_LABEL: &str = "main";
const AUTOSTART_ARG: &str = "--autostart";

struct DesktopRuntime {
    shutdown: CancellationToken,
    server: Mutex<Option<JoinHandle<Result<()>>>>,
    server_addr: std::net::SocketAddr,
}

#[tauri::command]
fn pick_plugin_directory(
    authorizer: State<'_, PluginInstallAuthorizer>,
    window: WebviewWindow,
    title: String,
) -> std::result::Result<Option<PluginDirectorySelection>, String> {
    rfd::FileDialog::new()
        .set_title(title)
        .set_parent(&window)
        .pick_folder()
        .map(|path| {
            let path = path
                .canonicalize()
                .map_err(|error| format!("failed to resolve selected directory: {error}"))?;
            let ticket = authorizer
                .issue(&path)
                .map_err(|error| format!("failed to authorize selected directory: {error}"))?;
            let path = path
                .into_os_string()
                .into_string()
                .map_err(|_| "selected directory is not valid UTF-8".to_string())?;
            Ok(PluginDirectorySelection { path, ticket })
        })
        .transpose()
}

#[derive(serde::Serialize)]
struct PluginDirectorySelection {
    path: String,
    ticket: String,
}

#[tauri::command]
fn open_terminal_with_command(command: String) -> tauri::Result<()> {
    #[cfg(target_os = "macos")]
    {
        let _ = command;
        Command::new("open").args(["-a", "Terminal"]).status()?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        let mut process = Command::new("cmd");
        process.arg("/K").raw_arg(command);
        process.spawn()?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        const TERMINALS: &[(&str, &[&str])] = &[
            ("x-terminal-emulator", &["-e"]),
            ("gnome-terminal", &["--"]),
            ("konsole", &["-e"]),
            ("xfce4-terminal", &["--execute"]),
            ("alacritty", &["-e"]),
            ("kitty", &[]),
        ];
        let script = format!("{command}; exec bash");
        for (terminal, separator) in TERMINALS {
            let mut process = Command::new(terminal);
            process.args(*separator);
            process.arg("bash").arg("-c").arg(&script);
            match process.spawn() {
                Ok(_) => return Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            }
        }
        Err(tauri::Error::from(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "no supported terminal emulator found",
        )))
    }
}

#[derive(serde::Deserialize)]
struct OpenExternalUrlRequest {
    url: String,
}

fn open_external_url(app: &AppHandle, url: &str) -> std::result::Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|error| format!("invalid URL: {error}"))?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("only absolute HTTP and HTTPS URLs are allowed".into());
    }

    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|error| format!("failed to open URL: {error}"))
}

async fn open_external_url_handler(
    Extension(app): Extension<AppHandle>,
    Json(request): Json<OpenExternalUrlRequest>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    open_external_url(&app, &request.url)
        .map(|_| StatusCode::NO_CONTENT)
        .map_err(|error| (StatusCode::BAD_REQUEST, error))
}

async fn open_compaction_prompts(
    Extension(app): Extension<AppHandle>,
) -> std::result::Result<StatusCode, (StatusCode, String)> {
    // Accept no caller-supplied path.
    let root = tokio::task::spawn_blocking(cursor_server::config::compaction::prepared_directory)
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    app.opener()
        .open_path(root.to_string_lossy(), None::<&str>)
        .map(|_| StatusCode::NO_CONTENT)
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))
}

fn desktop_api_router(app: AppHandle) -> Router {
    Router::new()
        .route(
            "/__byok-api__/api/desktop/compaction-prompts/open",
            post(open_compaction_prompts),
        )
        .route(
            "/__byok-api__/api/desktop/open-external-url",
            post(open_external_url_handler),
        )
        .layer(Extension(app))
}

fn create_main_window(
    app: &AppHandle,
    address: std::net::SocketAddr,
) -> tauri::Result<WebviewWindow> {
    let url = format!("http://{address}/__byok-api__/")
        .parse()
        .expect("local frontend URL");
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW_LABEL, WebviewUrl::External(url))
        .title("Cursor BYOK")
        .inner_size(820.0, 558.0)
        .min_inner_size(820.0, 558.0)
        .center()
        .background_color(Color(20, 20, 20, 255))
        .decorations(cfg!(target_os = "macos"))
        .shadow(true)
        .resizable(true)
        .visible(false);

    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);

    builder.build()
}

/// 按需打开主窗口:webview 仅在需要界面时创建,关闭窗口即销毁释放内存。
pub(crate) fn open_main_window(app: &AppHandle) -> tauri::Result<()> {
    let Some(runtime) = app.try_state::<DesktopRuntime>() else {
        return Ok(());
    };
    // The event loop still handles tray clicks and relaunches while HTTP drains.
    if runtime.shutdown.is_cancelled() {
        return Ok(());
    }
    let window = if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        window
    } else {
        create_main_window(app, runtime.server_addr)?
    };
    // Wry can return a dispatcher even after WebView2 creation failed.
    // show() and set_focus() only enqueue commands on that dispatcher.
    #[cfg(windows)]
    window.hwnd().map_err(|error| {
        std::io::Error::other(format!(
            "无法打开主窗口，请检查 WebView2 和桌面会话。\nCould not open the main window. Check WebView2 and the desktop session.\n{error}"
        ))
    })?;
    window.show()?;
    window.set_focus()
}

fn setup(app: &mut tauri::App) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let started_by_autostart = std::env::args_os().any(|arg| arg == AUTOSTART_ARG);
    app.handle().plugin(tauri_plugin_autostart::init(
        tauri_plugin_autostart::MacosLauncher::LaunchAgent,
        Some(vec![AUTOSTART_ARG]),
    ))?;
    let config = {
        let mut config = Config::desktop()?;
        // 插件的 minAppVersion 按桌面应用版本判定,而不是内嵌 server 库的版本。
        config.app_version = env!("CARGO_PKG_VERSION").into();
        config
    };
    #[cfg(dev)]
    let config = {
        let mut config = config;
        config.console = Some(ConsoleSource::Proxy(
            "http://127.0.0.1:1420"
                .parse()
                .expect("Vite development URL"),
        ));
        config
    };
    let server = tauri::async_runtime::block_on(App::new(config))?
        .merge_control_router(desktop_api_router(app.handle().clone()));
    app.manage(server.plugin_install_authorizer());
    #[cfg(not(dev))]
    let server = server.merge_control_router(frontend::router(app.handle().clone()));
    let listener = tauri::async_runtime::block_on(server.bind())?;
    let address = listener.local_addr()?;
    if cfg!(target_os = "linux") {
        // IPC may report only the origin. Scope exit to this process's
        // bound port and main window, including after it is reopened.
        app.add_capability(
            tauri::ipc::CapabilityBuilder::new("linux-quit")
                .window(MAIN_WINDOW_LABEL)
                .local(false)
                .remote(format!("http://{address}"))
                .permission("process:allow-exit"),
        )?;
    }
    if let Err(error) = tauri::async_runtime::block_on(server.harness().start_desktop(address)) {
        tracing::warn!(%error, "could not restore Cursor takeover at startup");
    }
    let desktop_settings =
        tauri::async_runtime::block_on(server.store().desktop_settings()).unwrap_or_default();
    #[cfg(target_os = "macos")]
    app.handle()
        .set_dock_visibility(desktop_settings.show_dock_icon)?;
    let shutdown = CancellationToken::new();
    let server_shutdown = shutdown.clone();
    let app_handle = app.handle().clone();
    let task = tauri::async_runtime::spawn(async move {
        let result = server.serve_on(listener, server_shutdown).await;
        if let Err(error) = &result {
            tracing::error!(%error, "desktop server stopped unexpectedly");
            app_handle.exit(1);
        }
        result
    });
    app.manage(DesktopRuntime {
        shutdown,
        server: Mutex::new(Some(task)),
        server_addr: address,
    });
    if desktop_settings.silent_start && started_by_autostart {
        tracing::info!("silent autostart enabled; starting without the main window");
    } else {
        open_main_window(app.handle())?;
    }
    tray::create(app)?;
    crate::update::signal_ready_if_requested()?;
    Ok(())
}

pub fn run() -> ExitCode {
    let diagnostics = match StartupDiagnostics::initialize() {
        Ok(diagnostics) => diagnostics,
        Err(error) => {
            startup::report_logging_failure(error.as_ref());
            return ExitCode::FAILURE;
        }
    };
    #[cfg(unix)]
    {
        let open_file_limit = match crate::resource_limits::raise_open_file_limit() {
            Ok(limit) => limit,
            Err(error) => {
                diagnostics.report_fatal(&error);
                return ExitCode::FAILURE;
            }
        };
        tracing::info!(
            requested = crate::resource_limits::REQUESTED_OPEN_FILE_LIMIT,
            previous = open_file_limit.previous,
            effective = open_file_limit.effective,
            hard = open_file_limit.hard,
            "open file limit configured"
        );
    }
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        os = std::env::consts::OS,
        architecture = std::env::consts::ARCH,
        log_directory = %diagnostics.log_directory().display(),
        "desktop starting"
    );

    let diagnostics = Arc::new(diagnostics);
    let startup_diagnostics = diagnostics.clone();

    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(tray::application_menu);
    let app = builder
        .invoke_handler(tauri::generate_handler![
            pick_plugin_directory,
            open_terminal_with_command,
            crate::update::check_portable_update,
            crate::update::install_portable_update,
        ])
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            if args.iter().any(|arg| arg == AUTOSTART_ARG) {
                return;
            }
            // The single-instance listener can run while setup is still binding
            // the server. Serialize window lookup and creation with setup.
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || {
                if let Err(error) = open_main_window(&handle) {
                    tracing::error!(%error, "failed to open main window on second launch");
                }
            }) {
                tracing::error!(%error, "failed to schedule main window on second launch");
            }
        }))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            // Returning Err from Tauri's setup hook panics inside the event loop.
            if let Err(error) = setup(app) {
                startup_diagnostics.report_fatal(error.as_ref());
                app.handle().exit(1);
            }
            Ok(())
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            diagnostics.report_fatal(&error);
            return ExitCode::FAILURE;
        }
    };

    let status = Arc::new(Mutex::new(ExitState::default()));
    let exit = status.clone();
    let event_loop_code = app.run_return(move |app, event| match event {
        RunEvent::ExitRequested { code, api, .. } => {
            let decision = exit.lock().expect("exit lock poisoned").request(code);
            match decision {
                Decision::Prevent => api.prevent_exit(),
                Decision::Allow => {}
                Decision::Shutdown => {
                    let Some(runtime) = app.try_state::<DesktopRuntime>() else {
                        // Setup failed before the server was started.
                        exit.lock().expect("exit lock poisoned").finish();
                        return;
                    };
                    api.prevent_exit();
                    runtime.shutdown.cancel();
                    let server = runtime.server.lock().expect("server lock poisoned").take();
                    let app = app.clone();
                    let exit = exit.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(server) = server {
                            match tokio::time::timeout(Duration::from_secs(11), server).await {
                                Ok(Ok(Ok(()))) => {}
                                Ok(Ok(Err(error))) => {
                                    tracing::error!(%error, "desktop server shutdown failed")
                                }
                                Ok(Err(error)) => {
                                    tracing::error!(%error, "desktop server task failed")
                                }
                                Err(_) => tracing::warn!("desktop server shutdown timed out"),
                            }
                        }
                        let code = exit.lock().expect("exit lock poisoned").finish();
                        app.exit(code);
                    });
                }
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => {
            let _ = open_main_window(app);
        }
        _ => {}
    });

    let code = status
        .lock()
        .expect("exit lock poisoned")
        .status(event_loop_code);
    tracing::info!(code, "desktop exited");
    ExitCode::from(u8::try_from(code).unwrap_or(1))
}
