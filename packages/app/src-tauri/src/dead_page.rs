#[cfg(target_os = "ios")]
use musetric_server::EmbeddedServer;
use tauri::{Manager, Runtime, Webview};

#[cfg(target_os = "android")]
use crate::remote;
use crate::{MAIN_WINDOW, engine};

#[cfg(target_os = "windows")]
#[expect(
    unsafe_code,
    reason = "WebView2 tells that a page's process ended only through its COM interface"
)]
mod failure {
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND,
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED, ICoreWebView2Controller,
        },
        ProcessFailedEventHandler,
    };
    use windows::core::Result;

    pub(super) fn watch(
        controller: &ICoreWebView2Controller,
        follow: impl Fn() + 'static,
    ) -> Result<()> {
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, told| {
            let Some(failure) = told else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            unsafe { failure.ProcessFailedKind(&raw mut kind)? };
            log::error!("WebView2 tells that a process failed, kind {}", kind.0);
            if matches!(
                kind,
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
                    | COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED
            ) {
                follow();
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
}

#[cfg(target_os = "windows")]
pub(crate) fn watch<R: Runtime>(window: &tauri::WebviewWindow<R>) {
    let view: Webview<R> = window.as_ref().clone();
    let watched = window.with_webview(move |webview| {
        if let Err(error) = failure::watch(&webview.controller(), move || follow(&view)) {
            log::error!("could not watch the page's process: {error}");
        }
    });
    if let Err(error) = watched {
        log::error!("could not watch the page's process: {error}");
    }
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
