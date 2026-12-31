use std::{
    io::{self, Write},
    process::exit,
    sync::Arc,
};

use musetric_server::{Bundle, EmbeddedServerOptions, Frontend, KeptLog, start_embedded};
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
#[cfg(desktop)]
mod closing;
#[cfg(any(
    target_os = "windows",
    target_os = "macos",
    target_os = "ios",
    target_os = "android"
))]
mod dead_page;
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
#[cfg(target_os = "ios")]
mod text_interaction;
#[cfg(target_os = "windows")]
mod tray;
#[cfg(desktop)]
mod update;
#[cfg(target_os = "ios")]
mod window_scene;

#[cfg(any(target_os = "macos", target_os = "ios"))]
use musetric_native_engine::input::MICROPHONE_ACCESS_DENIED;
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
const LOGS_DIRECTORY: &str = "logs";
#[cfg(target_os = "windows")]
const WEBVIEW2_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-unsafe-webgpu --disable-webgpu-blocklist --ignore-gpu-blocklist --force_high_performance_gpu --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows";

pub fn run() {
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
fn require_microphone_permission() -> Result<(), String> {
    use musetric_native_engine::apple::permission::{Permission, record_permission};

    if matches!(record_permission(), Permission::Granted) {
        Ok(())
    } else {
        Err(MICROPHONE_ACCESS_DENIED.to_owned())
    }
}

#[cfg(any(
    target_os = "android",
    target_os = "windows",
    target_os = "macos",
    target_os = "ios"
))]
fn with_native_engine(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    if cfg!(feature = "native-engine") {
        builder.plugin(engine::init())
    } else {
        builder
    }
}

fn tell_start() {
    let build = if cfg!(development) {
        "development"
    } else {
        "published"
    };
    log::info!(
        "the app starts: version {}, {} {}, {build} build",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    );
}

fn run_app() -> tauri::Result<()> {
    #[cfg(target_os = "windows")]
    let builder = with_native_engine(tauri::Builder::default());
    #[cfg(target_os = "macos")]
    let builder = with_native_engine(tauri::Builder::default())
        .on_web_content_process_terminate(dead_page::follow);
    #[cfg(all(desktop, not(any(target_os = "windows", target_os = "macos"))))]
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = with_native_engine(
        tauri::Builder::default()
            .plugin(executor_view::init())
            .plugin(remote::init()),
    );
    #[cfg(target_os = "ios")]
    let builder = with_native_engine(
        tauri::Builder::default()
            .plugin(executor_view::init())
            .plugin(haptics::init()),
    )
    .plugin(screen_awake::init())
    .plugin(share::init())
    .plugin(text_interaction::init())
    .plugin(window_scene::init())
    .on_web_content_process_terminate(dead_page::follow);
    let app = builder
        .setup(|app| -> Result<(), Box<dyn std::error::Error>> {
            #[cfg(desktop)]
            let root = lifecycle::application_data_dir(app)?;
            #[cfg(mobile)]
            let root = app.path().app_data_dir()?;
            let log = KeptLog::start(root.join(LOGS_DIRECTORY))
                .map_err(|error| io::Error::other(error.to_string()))?;
            #[cfg(desktop)]
            setup_desktop_lifecycle(app, &root)?;
            tell_start();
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
                    log,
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
            #[cfg(any(
                target_os = "android",
                target_os = "windows",
                target_os = "macos",
                target_os = "ios"
            ))]
            {
                let followed = app.handle().clone();
                server.follow_player(move || engine::player_busy(&followed));
            }
            #[cfg(target_os = "windows")]
            app.manage(dead_page::Recovery::default());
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
    let hidden = builder
        .title(EXECUTOR_TITLE)
        .visible(false)
        .skip_taskbar(true)
        .background_throttling(BackgroundThrottlingPolicy::Disabled);
    #[cfg(target_os = "windows")]
    dead_page::watch(&hidden.build()?);
    #[cfg(not(target_os = "windows"))]
    hidden.build()?;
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
    {
        permission::grant_microphone(&window);
        dead_page::watch(&window);
    }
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
    root: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    app.handle()
        .plugin(tauri_plugin_single_instance::init(|handle, _, _| {
            open_main_window(handle);
        }))?;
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
    let Some(lock) = lifecycle::acquire_storage_lock(root)? else {
        let (title, message) = lifecycle::storage_busy_message();
        show_error_dialog(app, title, &message);
        return Err(io::Error::other(message).into());
    };
    app.manage(lock);
    update::start(app.handle());
    Ok(())
}

#[cfg(desktop)]
fn report_startup_failure(
    app: &mut tauri::App,
    root: &std::path::Path,
    error: &(dyn std::error::Error + Send + Sync + 'static),
) {
    let logs = root.join(LOGS_DIRECTORY);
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
            log::info!("the app ends");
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
        #[cfg(target_os = "windows")]
        tauri::RunEvent::ExitRequested {
            api, code: None, ..
        } if dead_page::recovering(app) => {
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
        #[cfg(desktop)]
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == MAIN_WINDOW => closing::ask_page(app, api),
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
    if dead_page::recovering(app) {
        return;
    }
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
