use std::{sync::Arc, thread};

use musetric_native_engine::{
    loop_tries::{LoopTry, LoopTryPage},
    take::TakeReport,
};
use musetric_server::{EmbeddedServer, ShownTake};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, ipc::Response};

use super::{
    Engine, NO_HOST, PageChannel,
    take::{Refusal, name_cut},
};
use crate::blocking::blocking;

#[derive(Serialize)]
#[serde(tag = "type", rename = "loopTryEnded", rename_all = "camelCase")]
struct LoopTryEnded {
    take_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    start_frame: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    refusal: Option<Refusal>,
    lost_seconds: f64,
}

struct Shown {
    take: ShownTake,
    take_id: String,
    page: Arc<PageChannel>,
}

impl LoopTryPage for Shown {
    fn show(&self, start_frame: u32, offset: u32, samples: &[f32]) {
        self.take.show(start_frame, offset, samples.to_vec());
    }

    fn ended(self: Box<Self>, held: Option<&LoopTry>, report: TakeReport) {
        let frames = held.map_or(0, |sung| sung.samples.len());
        log::info!(
            "the try {} ended with {frames} frames, {report:?}",
            self.take_id
        );
        self.page.tell(&LoopTryEnded {
            take_id: self.take_id,
            start_frame: held.map(|sung| sung.start_frame),
            refusal: report.cut.as_ref().map(name_cut),
            lost_seconds: report.lost_seconds(),
        });
    }
}

#[tauri::command]
pub(super) fn start_loop_try<R: Runtime>(
    app: AppHandle<R>,
    words: Vec<f64>,
    project_id: i64,
    take_id: String,
) -> Result<(), String> {
    let engine = app.state::<Engine>();
    let page = engine.page()?;
    engine.with(|native| {
        native.start_take(&words, |_| {
            let server = app.try_state::<EmbeddedServer>().ok_or(NO_HOST)?;
            let shown = Shown {
                take: server.show_take(project_id, take_id.clone()),
                take_id: take_id.clone(),
                page,
            };
            Ok(engine.loop_tries.record(take_id, Box::new(shown)))
        })
    })
}

#[tauri::command]
pub(super) async fn clean_loop_try<R: Runtime>(
    app: AppHandle<R>,
    take_id: String,
) -> Result<(), String> {
    let server = app.try_state::<EmbeddedServer>().ok_or(NO_HOST)?;
    let workers = server.cleaning_workers();
    let tries = Arc::clone(&app.state::<Engine>().loop_tries);
    blocking(move || {
        thread::scope(|scope| scope.spawn(|| tries.clean(&take_id, &workers)).join())
            .map_err(|_| format!("the song was not taken out of the try {take_id}"))
    })
    .await
}

#[tauri::command]
pub(super) async fn read_loop_try<R: Runtime>(
    app: AppHandle<R>,
    take_id: String,
) -> Result<Response, String> {
    blocking(move || {
        let held = app.state::<Engine>().loop_tries.find(&take_id);
        let sung = held.ok_or_else(|| format!("no try {take_id} is held"))?;
        Ok(respond_with(&sung.samples))
    })
    .await
}

#[tauri::command]
pub(super) async fn take_loop_try_song<R: Runtime>(
    app: AppHandle<R>,
    take_id: String,
) -> Result<Response, String> {
    blocking(move || {
        let played = app.state::<Engine>().loop_tries.take_played(&take_id);
        Ok(respond_with(&played.unwrap_or_default()))
    })
    .await
}

fn respond_with(samples: &[f32]) -> Response {
    let bytes = samples.iter().flat_map(|sample| sample.to_le_bytes());
    Response::new(bytes.collect::<Vec<u8>>())
}

#[tauri::command]
pub(super) fn keep_loop_tries<R: Runtime>(app: AppHandle<R>, take_ids: Vec<String>) {
    app.state::<Engine>().loop_tries.keep(&take_ids);
}
