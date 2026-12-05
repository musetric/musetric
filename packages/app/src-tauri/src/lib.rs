use std::{
    io::{self, Write},
    process::exit,
    sync::Arc,
};

use musetric_server::{Bundle, EmbeddedServerOptions, Frontend, start_embedded};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

#[cfg(desktop)]
use tauri::utils::config::BackgroundThrottlingPolicy;
#[cfg(desktop)]
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
#[cfg(desktop)]
use tauri_plugin_window_state::StateFlags;

use crate::assets::TauriAssets;

mod assets;
#[cfg(any(
    target_os = "android",
    target_os = "windows",
    target_os = "macos",
    target_os = "ios"
))]
mod blocking;
#[cfg(any(target_os = "windows", target_os = "macos", test))]
mod capture;
#[cfg(desktop)]
mod download;
#[cfg(any(
    target_os = "android",
    target_os = "windows",
    target_os = "macos",
    target_os = "ios"
))]
mod engine;

#[cfg(all(
    any(
        target_os = "android",
        target_os = "windows",
        target_os = "macos",
        target_os = "ios"
    ),
    feature = "measure"
))]
#[global_allocator]
static MEASURED_ALLOCATOR: assert_no_alloc::AllocDisabler = assert_no_alloc::AllocDisabler;
#[cfg(mobile)]
mod executor_view;
#[cfg(target_os = "ios")]
mod haptics;
#[cfg(desktop)]
mod lifecycle;
#[cfg(target_os = "ios")]
mod microphone;
#[cfg(target_vendor = "apple")]
mod now_playing;
#[cfg(desktop)]
mod permission;
#[cfg(target_os = "android")]
mod remote;
#[cfg(target_os = "ios")]
mod screen_awake;
#[cfg(desktop)]
mod settings;
#[cfg(target_os = "ios")]
mod share;
#[cfg(mobile)]
mod system_log;
#[cfg(target_os = "ios")]
mod text_interaction;
#[cfg(target_os = "windows")]
mod tray;
#[cfg(desktop)]
mod update;

#[cfg(any(target_os = "windows", target_os = "macos", target_os = "ios"))]
const MICROPHONE_ACCESS_DENIED: &str = "microphone-access-denied";
const STARTUP_FAILURE: &str = "musetric could not start: ";
const EXECUTOR_PREFIX: &str = "executor/";
const MAIN_WINDOW: &str = "main";
#[cfg(development)]
const SERVER_LISTEN: &str = "127.0.0.1:47205";
#[cfg(not(development))]
const SERVER_LISTEN: &str = "127.0.0.1:47206";
#[cfg(desktop)]
const EXECUTOR_WINDOW: &str = "executor";
#[cfg(desktop)]
const EXECUTOR_TITLE: &str = "Musetric executor";
const TITLE: &str = "Musetric";
const APP_PREFIX: &str = "";
#[cfg(target_os = "ios")]
const EXECUTOR_ORT_WARMUP: &str = "?ortWarmup=90";
#[cfg(desktop)]
const WINDOW_HEIGHT: f64 = 800.0;
#[cfg(desktop)]
const WINDOW_WIDTH: f64 = 1280.0;
#[cfg(desktop)]
const LOG_FILE_SIZE: u128 = 100 * 1024 * 1024;
#[cfg(desktop)]
const KEPT_LOG_COUNT: usize = 20;
#[cfg(target_os = "windows")]
const WEBVIEW2_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-unsafe-webgpu --disable-webgpu-blocklist --ignore-gpu-blocklist --force_high_performance_gpu --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

pub fn run() {
    #[cfg(mobile)]
    system_log::init();
    if let Err(error) = run_app() {
        let _ = writeln!(io::stderr().lock(), "{STARTUP_FAILURE}{error}");
        exit(1);
    }
}

#[cfg(mobile)]
mod mobile {
    #![cfg_attr(
        target_os = "android",
        expect(
            clippy::too_many_arguments,
            reason = "the JNI functions that tauri::mobile_entry_point writes take five arguments"
        )
    )]

    #[tauri::mobile_entry_point]
    fn run() {
        super::run();
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn ask_microphone_permission() -> Result<(), String> {
    if musetric_native_engine::apple::permission::ask_record_permission() {
        Ok(())
    } else {
        Err(MICROPHONE_ACCESS_DENIED.to_owned())
    }
}

#[cfg(any(target_os = "android", target_os = "windows", target_os = "macos"))]
fn with_native_engine(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    if cfg!(feature = "native-engine") {
        builder.plugin(engine::init())
    } else {
        builder
    }
}

fn run_app() -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    let builder = with_native_engine(tauri::Builder::default().plugin(capture::init()));
    #[cfg(target_os = "macos")]
    let builder = with_native_engine(tauri::Builder::default().plugin(capture::init()))
        .on_web_content_process_terminate(follow_dead_page);
    #[cfg(all(desktop, not(any(target_os = "windows", target_os = "macos"))))]
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = with_native_engine(
        tauri::Builder::default()
            .plugin(executor_view::init())
            .plugin(remote::init()),
    );
    #[cfg(target_os = "ios")]
    let builder = tauri::Builder::default()
        .plugin(executor_view::init())
        .plugin(haptics::init())
        .plugin(if cfg!(feature = "native-engine") {
            engine::init()
        } else {
            microphone::init()
        })
        .plugin(screen_awake::init())
        .plugin(share::init())
        .plugin(text_interaction::init())
        .on_web_content_process_terminate(follow_dead_page);
    let app = builder
        .setup(|app| -> Result<(), Box<dyn std::error::Error>> {
            #[cfg(desktop)]
            let root = setup_desktop_lifecycle(app)?;
            #[cfg(mobile)]
            let root = app.path().app_data_dir()?;
            let storage = root.join("storage");
            let server_result =
                tauri::async_runtime::block_on(start_embedded(EmbeddedServerOptions {
                    listen: SERVER_LISTEN.to_owned(),
                    database: storage.join("db/app.db"),
                    blobs: storage.join("blobs"),
                    work: storage.join("work"),
                    models: root.join("models"),
                    browser_bundle: Bundle::Assets(Arc::new(TauriAssets::create(
                        app.asset_resolver(),
                        EXECUTOR_PREFIX,
                    ))),
                    frontend: Frontend::from_assets(Arc::new(TauriAssets::create(
                        app.asset_resolver(),
                        APP_PREFIX,
                    ))),
                    processing: true,
                }));
            #[cfg(desktop)]
            let server = match server_result {
                Ok(server) => server,
                Err(error) => {
                    report_startup_failure(app, &root, error.as_ref());
                    return Err(io::Error::other(error.to_string()).into());
                }
            };
            #[cfg(mobile)]
            let server = server_result.map_err(|error| io::Error::other(error.to_string()))?;
            let url = WebviewUrl::External(server.url().parse()?);
            #[cfg(not(target_os = "ios"))]
            let executor_url = server.executor_url().to_owned();
            #[cfg(target_os = "ios")]
            let executor_url = format!("{}{EXECUTOR_ORT_WARMUP}", server.executor_url());
            app.manage(server);
            #[cfg(desktop)]
            create_executor_window(app.handle(), WebviewUrl::External(executor_url.parse()?))?;
            #[cfg(mobile)]
            executor_view::open(app.handle(), &executor_url)?;
            create_main_window(app.handle(), url)?;
            Ok(())
        })
        .build(tauri::generate_context!())?;
    app.run(|handle, event| handle_run_event(handle, &event));
    Ok(())
}

#[cfg(desktop)]
fn create_executor_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: WebviewUrl,
) -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    let builder = WebviewWindowBuilder::new(app, EXECUTOR_WINDOW, url)
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS);
    #[cfg(not(target_os = "windows"))]
    let builder = WebviewWindowBuilder::new(app, EXECUTOR_WINDOW, url);
    builder
        .title(EXECUTOR_TITLE)
        .visible(false)
        .skip_taskbar(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()?;
    Ok(())
}

fn create_main_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    url: WebviewUrl,
) -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, url)
        .title(TITLE)
        .additional_browser_args(WEBVIEW2_BROWSER_ARGS);
    #[cfg(target_os = "macos")]
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, url)
        .title(TITLE)
        .allow_link_preview(false);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let builder = WebviewWindowBuilder::new(app, MAIN_WINDOW, url).title(TITLE);
    finish_main_window(builder)
}

#[cfg(desktop)]
fn finish_main_window<R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'_, R, M>,
) -> tauri::Result<()> {
    let window = builder
        .on_download(|webview, event| download::handle(&webview, event))
        .on_permission_request(|webview, kind| permission::handle(&webview, kind))
        .on_navigation(settings::allow_navigation)
        .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
        .background_color(tauri::webview::Color(18, 18, 18, 255))
        .visible(false)
        .build()?;
    #[cfg(target_os = "windows")]
    permission::grant_microphone(&window);
    window.show()?;
    Ok(())
}

#[cfg(mobile)]
fn finish_main_window<R: tauri::Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'_, R, M>,
) -> tauri::Result<()> {
    builder.build()?;
    Ok(())
}

#[cfg(desktop)]
fn setup_desktop_lifecycle(
    app: &mut tauri::App,
) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {
    app.handle()
        .plugin(tauri_plugin_single_instance::init(|handle, _, _| {
            open_main_window(handle);
        }))?;
    let root = lifecycle::application_data_dir(app)?;
    let logs = lifecycle::logs_dir(&root);
    std::fs::create_dir_all(&logs)?;
    app.handle().plugin(
        tauri_plugin_log::Builder::new()
            .level(log::LevelFilter::Info)
            .max_file_size(LOG_FILE_SIZE)
            .file_open_strategy(tauri_plugin_log::FileOpenStrategy::Rotate)
            .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(KEPT_LOG_COUNT))
            .targets([tauri_plugin_log::Target::new(
                tauri_plugin_log::TargetKind::Folder {
                    path: logs,
                    file_name: Some("musetric".into()),
                },
            )])
            .build(),
    )?;
    app.handle().plugin(tauri_plugin_dialog::init())?;
    app.manage(download::Downloads::default());
    app.handle().plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED)
            .with_denylist(&[EXECUTOR_WINDOW])
            .build(),
    )?;
    app.handle()
        .plugin(tauri_plugin_updater::Builder::new().build())?;
    let Some(lock) = lifecycle::acquire_storage_lock(&root)? else {
        let (title, message) = lifecycle::storage_busy_message();
        show_error_dialog(app, title, &message);
        return Err(io::Error::other(message).into());
    };
    app.manage(lock);
    log::info!(
        "app starting: version={}, platform={}, arch={}, packaged={}, user_data={}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        !cfg!(debug_assertions),
        root.display()
    );
    update::start(app.handle());
    Ok(root)
}

#[cfg(desktop)]
fn report_startup_failure(
    app: &mut tauri::App,
    root: &std::path::Path,
    error: &(dyn std::error::Error + Send + Sync + 'static),
) {
    let logs = lifecycle::log_path(root);
    let (title, message) = lifecycle::startup_failure_message(error, &logs);
    show_error_dialog(app, title, &message);
}

#[cfg(desktop)]
fn show_error_dialog(app: &mut tauri::App, title: &str, message: &str) {
    log::error!("{title}: {message}");
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Error)
        .blocking_show();
}

#[cfg(desktop)]
fn focus_main_window(app: &tauri::AppHandle) -> bool {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return false;
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    true
}

#[cfg(desktop)]
fn open_main_window(app: &tauri::AppHandle) {
    if focus_main_window(app) {
        #[cfg(target_os = "windows")]
        tray::hide(app);
        return;
    }
    let Some(server) = app.try_state::<musetric_server::EmbeddedServer>() else {
        return;
    };
    let url = match server.url().parse() {
        Ok(url) => WebviewUrl::External(url),
        Err(error) => {
            log::error!("could not reopen the main window: {error}");
            return;
        }
    };
    match create_main_window(app, url) {
        Ok(()) => {
            #[cfg(target_os = "windows")]
            tray::hide(app);
        }
        Err(error) => log::error!("could not reopen the main window: {error}"),
    }
}

fn handle_run_event(app: &tauri::AppHandle, event: &tauri::RunEvent) {
    match event {
        tauri::RunEvent::Exit => {
            if let Some(server) = app.try_state::<musetric_server::EmbeddedServer>() {
                tauri::async_runtime::block_on(server.close());
            }
            #[cfg(desktop)]
            update::install_on_exit(app);
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::ExitRequested {
            api, code: None, ..
        } => {
            api.prevent_exit();
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => open_main_window(app),
        #[cfg(target_os = "ios")]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Resumed,
            ..
        } if label == MAIN_WINDOW => revive_server(app),
        #[cfg(all(desktop, not(target_os = "macos")))]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } if label == MAIN_WINDOW => close_main_window(app),
        _ => {}
    }
}

#[cfg(all(desktop, not(target_os = "macos")))]
fn close_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    if tray::processing_runs(app) {
        match tray::show(app) {
            Ok(()) => return,
            Err(error) => log::error!("could not keep processing in the tray: {error}"),
        }
    }
    app.exit(0);
}

#[cfg(target_os = "ios")]
fn revive_server(app: &tauri::AppHandle) {
    if let Some(server) = app.try_state::<musetric_server::EmbeddedServer>() {
        let _ = tauri::async_runtime::block_on(server.revive());
    }
}

#[cfg(target_vendor = "apple")]
fn follow_dead_page(webview: &tauri::Webview) {
    if webview.label() != MAIN_WINDOW {
        return;
    }
    let main_view = webview.clone();
    tauri::async_runtime::spawn(async move {
        engine::close_without_page(main_view.app_handle().clone()).await;
        #[cfg(target_os = "ios")]
        reload_main_view(&main_view).await;
    });
}

#[cfg(target_os = "ios")]
async fn reload_main_view(webview: &tauri::Webview) {
    let Some(server) = webview.try_state::<musetric_server::EmbeddedServer>() else {
        return;
    };
    let _ = server.revive().await;
    let target = webview
        .url()
        .ok()
        .filter(|url| url.as_str().starts_with(server.url()))
        .or_else(|| server.url().parse().ok());
    if let Some(url) = target {
        let _ = webview.navigate(url);
    }
}
