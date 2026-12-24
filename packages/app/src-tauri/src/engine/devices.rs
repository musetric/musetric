#[cfg(target_os = "ios")]
mod ios;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

use std::sync::Mutex;

#[cfg(any(target_vendor = "apple", target_os = "windows"))]
use musetric_native_engine::EndpointKind;
#[cfg(any(target_vendor = "apple", target_os = "windows"))]
use musetric_native_engine::access::{
    MicrophoneAccess, ask_microphone_access, read_microphone_access,
};
#[cfg(target_os = "ios")]
use musetric_native_engine::apple::permission::open_settings;
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, ipc::Channel};

#[cfg(target_os = "ios")]
use ios as system;
#[cfg(target_os = "macos")]
use macos as system;
#[cfg(target_os = "windows")]
use windows as system;

#[cfg(target_os = "ios")]
use super::monitoring::Output;
use crate::blocking::blocking;

#[cfg(any(target_os = "windows", target_os = "macos"))]
const BLUETOOTH_SUFFIX: &str = " (Bluetooth)";
const POISONED: &str = "the watch of the audio devices is poisoned";

type Changed = Box<dyn Fn() + Send + Sync>;

#[cfg(any(target_os = "windows", target_vendor = "apple"))]
#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum SourceKind {
    BuiltIn,
    WiredHeadset,
    Bluetooth,
    Virtual,
    Unknown,
}

#[cfg(any(target_os = "windows", target_vendor = "apple"))]
impl From<EndpointKind> for SourceKind {
    fn from(kind: EndpointKind) -> Self {
        match kind {
            EndpointKind::BuiltIn => Self::BuiltIn,
            EndpointKind::Bluetooth => Self::Bluetooth,
            EndpointKind::Software => Self::Virtual,
            EndpointKind::Worn => Self::WiredHeadset,
            EndpointKind::Other => Self::Unknown,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Port {
    id: String,
    label: String,
    #[cfg(any(target_os = "windows", target_vendor = "apple"))]
    #[serde(skip_serializing_if = "Option::is_none")]
    source_kind: Option<SourceKind>,
    #[cfg(target_os = "ios")]
    #[serde(skip_serializing_if = "Option::is_none")]
    output_kind: Option<Output>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Devices {
    inputs: Vec<Port>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_input: Option<String>,
    outputs: Vec<Port>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_output: Option<String>,
}

#[derive(Default)]
pub(super) struct Watched(Mutex<Option<system::Watch>>);

#[tauri::command]
pub(super) async fn audio_devices() -> Result<Devices, String> {
    blocking(system::list).await
}

#[tauri::command]
pub(super) async fn watch_devices<R: Runtime>(
    app: AppHandle<R>,
    on_change: Channel<()>,
) -> Result<(), String> {
    let changed: Changed = Box::new(move || {
        if let Err(error) = on_change.send(()) {
            log::error!("could not report a change of the audio devices: {error}");
        }
    });
    blocking(move || {
        #[cfg(target_os = "ios")]
        let watch = system::watch(changed);
        #[cfg(not(target_os = "ios"))]
        let watch = system::watch(changed)?;
        let watched = app.state::<Watched>();
        let mut held = watched.0.lock().map_err(|_| POISONED)?;
        *held = Some(watch);
        Ok(())
    })
    .await
}

#[cfg(any(target_vendor = "apple", target_os = "windows"))]
#[tauri::command]
pub(super) async fn microphone_access() -> Result<&'static str, String> {
    blocking(|| read_microphone_access().map(MicrophoneAccess::name)).await
}

#[cfg(any(target_vendor = "apple", target_os = "windows"))]
#[tauri::command]
pub(super) async fn ask_microphone() -> Result<&'static str, String> {
    blocking(|| ask_microphone_access().map(MicrophoneAccess::name)).await
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub(super) fn open_microphone_settings<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.run_on_main_thread(|| {
        if !open_settings() {
            log::error!("could not open the app's settings");
        }
    })
    .map_err(|error| error.to_string())
}
