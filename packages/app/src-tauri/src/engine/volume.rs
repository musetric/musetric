#[cfg(any(target_os = "windows", target_os = "macos"))]
use musetric_native_engine::SystemVolume;
#[cfg(target_os = "android")]
use serde::Deserialize;
#[cfg(target_os = "android")]
use serde_json::{Value, json};
#[cfg(target_os = "android")]
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime};

#[cfg(target_os = "android")]
use super::AndroidPlugin;
use super::Engine;

#[cfg(target_os = "android")]
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Level {
    device_id: i32,
    gain: f32,
}

#[cfg(target_os = "android")]
#[derive(Deserialize)]
struct OutputVolume {
    nanos: i64,
    levels: Vec<Level>,
}

fn hear<R: Runtime>(app: &AppHandle<R>, nanos: i64, levels: Vec<(String, f32)>) {
    let engine = app.state::<Engine>();
    let heard = engine.open().and_then(|held| {
        held.as_ref()
            .map_or(Ok(()), |open| open.native.hear_system_volume(nanos, levels))
    });
    if let Err(error) = heard {
        log::warn!("the engine did not follow the system's volume: {error}");
    }
}

#[cfg(target_os = "android")]
pub(super) fn follow<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let followed = app.clone();
    let changes = Channel::<Value>::new(move |body| {
        let told: OutputVolume = body.deserialize()?;
        let levels = told
            .levels
            .into_iter()
            .map(|level| (level.device_id.to_string(), level.gain))
            .collect();
        hear(&followed, told.nanos, levels);
        Ok(())
    });
    app.state::<AndroidPlugin<R>>()
        .0
        .run_mobile_plugin::<Value>("followOutputVolume", json!({ "onChange": changes }))
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
pub(super) fn follow<R: Runtime>(app: &AppHandle<R>) -> SystemVolume {
    let followed = app.clone();
    SystemVolume::follow(move |nanos, levels| hear(&followed, nanos, levels))
}
