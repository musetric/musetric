use std::sync::Mutex;

use musetric_native_engine::apple::{
    inputs as session,
    permission::{Permission, open_settings, record_permission},
};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, ipc::Channel};

use crate::blocking::blocking;

const POISONED: &str = "the watch of the inputs is poisoned";

#[derive(Serialize)]
pub(super) struct Port {
    id: String,
    label: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Inputs {
    inputs: Vec<Port>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_input: Option<String>,
}

#[derive(Default)]
pub(super) struct Watched(Mutex<Option<session::InputsWatch>>);

#[tauri::command]
pub(super) async fn input_devices() -> Result<Inputs, String> {
    blocking(|| {
        let found = session::inputs().map_err(|error| error.to_string())?;
        Ok(Inputs {
            inputs: found
                .ports
                .into_iter()
                .map(|port| Port {
                    id: port.id,
                    label: port.label,
                })
                .collect(),
            default_input: found.current,
        })
    })
    .await
}

#[tauri::command]
pub(super) fn watch_inputs<R: Runtime>(
    app: AppHandle<R>,
    on_change: Channel<()>,
) -> Result<(), String> {
    let watch = session::watch_inputs(move || {
        if let Err(error) = on_change.send(()) {
            log::error!("could not report a change of the inputs: {error}");
        }
    });
    let watched = app.state::<Watched>();
    let mut held = watched.0.lock().map_err(|_| POISONED)?;
    *held = Some(watch);
    Ok(())
}

#[tauri::command]
pub(super) fn microphone_access() -> bool {
    matches!(record_permission(), Permission::Granted)
}

#[tauri::command]
pub(super) fn open_microphone_settings<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.run_on_main_thread(|| {
        if !open_settings() {
            log::error!("could not open the app's settings");
        }
    })
    .map_err(|error| error.to_string())
}
