#[cfg(any(target_os = "ios", target_os = "windows"))]
use musetric_server::EmbeddedServer;
#[cfg(target_os = "windows")]
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
#[cfg(target_os = "windows")]
use tauri::{AppHandle, Url, WebviewUrl};
use tauri::{Manager, Runtime, Webview};

#[cfg(target_os = "android")]
use crate::remote;
#[cfg(target_os = "windows")]
use crate::{EXECUTOR_WINDOW, create_executor_window, create_main_window};
use crate::{MAIN_WINDOW, engine};

#[cfg(target_os = "windows")]
#[expect(
    unsafe_code,
    reason = "WebView2 tells of a failed process and of a page's address only through its COM interface"
)]
mod events {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, ICoreWebView2Controller,
        },
        ProcessFailedEventHandler, SourceChangedEventHandler, take_pwstr,
    };
    use windows::core::{PWSTR, Result};

    pub(super) enum Ended {
        Page,
        Browser,
    }

    pub(super) fn watch(
        controller: &ICoreWebView2Controller,
        mut follow: impl FnMut(Ended) + 'static,
    ) -> Result<()> {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, told| {
            let Some(failure) = told else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            unsafe { failure.ProcessFailedKind(&raw mut kind)? };
            log::error!("WebView2 tells that a process failed, kind {}", kind.0);
            match kind {
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => follow(Ended::Browser),
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => follow(Ended::Page),
                _ => {}
            }
            Ok(())
        }));
        let mut token = 0;
        unsafe {
            controller
                .CoreWebView2()?
                .add_ProcessFailed(&handler, &raw mut token)
        }
    }

    pub(super) fn watch_address(
        controller: &ICoreWebView2Controller,
        mut record: impl FnMut(&str) + 'static,
    ) -> Result<()> {
        let handler = SourceChangedEventHandler::create(Box::new(move |source, _| {
            let Some(webview) = source else {
                return Ok(());
            };
            let mut address = PWSTR::null();
            unsafe { webview.Source(&raw mut address)? };
            record(&take_pwstr(address));
            Ok(())
        }));
        let mut token = 0;
        unsafe {
            controller
                .CoreWebView2()?
                .add_SourceChanged(&handler, &raw mut token)
        }
    }
}

#[cfg(target_os = "windows")]
#[derive(Default)]
pub(crate) struct Recovery {
    running: AtomicBool,
    address: Arc<Mutex<Option<String>>>,
}

#[cfg(target_os = "windows")]
pub(crate) fn recovering<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Recovery>()
        .is_some_and(|recovery| recovery.running.load(Ordering::SeqCst))
}

#[cfg(target_os = "windows")]
pub(crate) fn watch<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let view: Webview<R> = window.as_ref().clone();
    let address = if view.label() == MAIN_WINDOW {
        window
            .try_state::<Recovery>()
            .map(|recovery| Arc::clone(&recovery.address))
    } else {
        None
    };
    let watched = window.with_webview(move |webview| {
        let controller = webview.controller();
        if let Some(recorded) = address {
            let address_watch =
                events::watch_address(&controller, move |url| record_address(&recorded, url));
            if let Err(error) = address_watch {
                log::error!("could not watch the page's address: {error}");
            }
        }
        let process_watch = events::watch(&controller, move |ended| match ended {
            events::Ended::Page => follow(&view),
            events::Ended::Browser => recover(&view),
        });
        if let Err(error) = process_watch {
            log::error!("could not watch the page's process: {error}");
        }
    });
    if let Err(error) = watched {
        log::error!("could not watch the page's process: {error}");
    }
}

#[cfg(target_os = "windows")]
fn record_address(address: &Mutex<Option<String>>, url: &str) {
    let Ok(mut held) = address.lock() else {
        return;
    };
    *held = Some(url.to_owned());
}

#[cfg(target_os = "windows")]
fn recover<R: Runtime>(webview: &Webview<R>) {
    let app = webview.app_handle().clone();
    let Some(started) = app
        .try_state::<Recovery>()
        .map(|recovery| !recovery.running.swap(true, Ordering::SeqCst))
    else {
        log::error!("could not recreate the windows: the app has no recovery state");
        return;
    };
    if !started {
        return;
    }
    let restart_main = app.get_webview_window(MAIN_WINDOW).is_some();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = recreate_windows(&app, restart_main).await {
            log::error!("could not recreate the windows, so the app ends: {error}");
            app.exit(0);
        }
        if let Some(recovery) = app.try_state::<Recovery>() {
            recovery.running.store(false, Ordering::SeqCst);
        }
    });
}

#[cfg(target_os = "windows")]
const CLOSE_LIMIT: Duration = Duration::from_secs(5);
#[cfg(target_os = "windows")]
const CLOSE_STEP: Duration = Duration::from_millis(10);

#[cfg(target_os = "windows")]
async fn recreate_windows<R: Runtime>(
    app: &AppHandle<R>,
    restart_main: bool,
) -> Result<(), String> {
    log::info!("the browser process of WebView2 ended, so its windows are made anew");
    engine::close_without_page(app.clone()).await;
    let (main_base, executor_url) = {
        let server = app
            .try_state::<EmbeddedServer>()
            .ok_or("the host is not running")?;
        (server.url().to_owned(), server.executor_url().to_owned())
    };
    let executor = parse_url(&executor_url, "the executor page")?;
    let main = if restart_main {
        let remembered = app
            .try_state::<Recovery>()
            .and_then(|recovery| recovery.address.lock().ok().and_then(|held| held.clone()));
        let address = remembered
            .filter(|url| url.starts_with(&main_base))
            .unwrap_or(main_base);
        Some(parse_url(&address, "the main page")?)
    } else {
        None
    };
    close_window(app, EXECUTOR_WINDOW).await?;
    if restart_main {
        close_window(app, MAIN_WINDOW).await?;
    }
    create_executor_window(app, WebviewUrl::External(executor))
        .map_err(|error| format!("could not create the executor window: {error}"))?;
    if let Some(main_url) = main {
        create_main_window(app, WebviewUrl::External(main_url))
            .map_err(|error| format!("could not create the main window: {error}"))?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn parse_url(address: &str, what: &str) -> Result<Url, String> {
    address
        .parse()
        .map_err(|error| format!("{what} address {address} is not a URL: {error}"))
}

#[cfg(target_os = "windows")]
async fn close_window<R: Runtime>(app: &AppHandle<R>, label: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(label)
        && let Err(error) = window.destroy()
    {
        return Err(format!("could not close the {label} window: {error}"));
    }
    let mut waited = Duration::ZERO;
    while app.get_webview_window(label).is_some() {
        if waited >= CLOSE_LIMIT {
            return Err(format!("the {label} window did not close in time"));
        }
        tokio::time::sleep(CLOSE_STEP).await;
        waited += CLOSE_STEP;
    }
    Ok(())
}

pub(crate) fn follow<R: Runtime>(webview: &Webview<R>) {
    let dead_view = webview.clone();
    tauri::async_runtime::spawn(async move {
        if dead_view.label() == MAIN_WINDOW {
            engine::close_without_page(dead_view.app_handle().clone()).await;
        }
        #[cfg(target_os = "ios")]
        if let Some(server) = dead_view.try_state::<EmbeddedServer>() {
            let _ = server.revive().await;
        }
        load_again(&dead_view);
    });
}

#[cfg(not(target_os = "ios"))]
fn load_again<R: Runtime>(webview: &Webview<R>) {
    #[cfg(target_os = "android")]
    let loaded = remote::renew_page(webview.app_handle());
    #[cfg(not(target_os = "android"))]
    let loaded = webview.reload();
    if let Err(error) = loaded {
        log::error!(
            "could not load the page of {} again: {error}",
            webview.label()
        );
    }
}

#[cfg(target_os = "ios")]
fn load_again<R: Runtime>(webview: &Webview<R>) {
    let Some(server) = webview.try_state::<EmbeddedServer>() else {
        return;
    };
    let target = webview
        .url()
        .ok()
        .filter(|url| url.as_str().starts_with(server.url()))
        .or_else(|| server.url().parse().ok());
    if let Some(url) = target {
        let _ = webview.navigate(url);
    }
}
