use std::time::Duration;

use tauri::{AppHandle, CloseRequestApi, Manager};
use tokio::{sync::mpsc, time::timeout};

use crate::{MAIN_WINDOW, focus_main_window};

const PAGE_HOLDS: &str = "window.musetricHoldsWindow?.() === true";
const HELD: &str = "true";
const PAGE_ANSWER_LIMIT: Duration = Duration::from_secs(3);

pub(crate) fn ask_page(app: &AppHandle, api: &CloseRequestApi) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let (tell, mut told) = mpsc::unbounded_channel();
    let asked = window.eval_with_callback(PAGE_HOLDS, move |answer| {
        let _ = tell.send(answer);
    });
    if let Err(error) = asked {
        log::error!("could not ask the page before the window closes: {error}");
        return;
    }
    api.prevent_close();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let answer = timeout(PAGE_ANSWER_LIMIT, told.recv()).await;
        if answer.is_err() {
            log::warn!("the page gave no answer, so its window closes unasked");
        }
        if matches!(answer, Ok(Some(held)) if held == HELD) {
            focus_main_window(&app);
        } else if let Err(error) = window.destroy() {
            log::error!("could not close the main window: {error}");
        }
    });
}
