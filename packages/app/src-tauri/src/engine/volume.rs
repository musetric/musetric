use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime, ipc::Channel};

use super::{AndroidPlugin, Engine};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Level {
    device_id: i32,
    gain: f32,
}

#[derive(Deserialize)]
struct OutputVolume {
    nanos: i64,
    levels: Vec<Level>,
}

fn hear<R: Runtime>(app: &AppHandle<R>, told: OutputVolume) -> Result<(), String> {
    let engine = app.state::<Engine>();
    let held = engine.open()?;
    let Some(open) = held.as_ref() else {
        return Ok(());
    };
    let levels = told
        .levels
        .into_iter()
        .map(|level| (level.device_id.to_string(), level.gain))
        .collect();
    open.native.hear_system_volume(told.nanos, levels)
}

pub(super) fn follow<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let followed = app.clone();
    let changes = Channel::<Value>::new(move |body| {
        if let Err(error) = hear(&followed, body.deserialize()?) {
            log::warn!("the engine did not follow the system's volume: {error}");
        }
        Ok(())
    });
    app.state::<AndroidPlugin<R>>()
        .0
        .run_mobile_plugin::<Value>("followOutputVolume", json!({ "onChange": changes }))
        .map(|_| ())
        .map_err(|error| error.to_string())
}
