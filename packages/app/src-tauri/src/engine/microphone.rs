use std::sync::{Arc, atomic::Ordering};

use musetric_native_engine::input::{Microphone, OpenedInput};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::Engine;
use crate::blocking::blocking;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(
    not(any(
        target_os = "android",
        target_os = "ios",
        target_os = "macos",
        target_os = "windows"
    )),
    expect(dead_code, reason = "no microphone of the native engine here yet")
)]
pub(super) struct PhoneMessage {
    model: String,
    built_in_ids: Vec<String>,
}

#[cfg(any(
    target_os = "android",
    target_os = "ios",
    target_os = "macos",
    target_os = "windows"
))]
impl From<PhoneMessage> for musetric_native_engine::input::Phone {
    fn from(phone: PhoneMessage) -> Self {
        Self {
            model: phone.model,
            built_in_ids: phone.built_in_ids,
        }
    }
}

#[cfg_attr(
    not(any(
        target_os = "android",
        target_os = "ios",
        target_os = "macos",
        target_os = "windows"
    )),
    expect(dead_code, reason = "no microphone of the native engine here yet")
)]
struct Told {
    number: u64,
    moved: Box<dyn FnMut(f64) + Send>,
    lost: Box<dyn FnOnce(&str) + Send>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OpenedMicrophone {
    microphone: u64,
    device_id: String,
    latency_frames: f64,
}

#[cfg(any(
    target_os = "android",
    target_os = "ios",
    target_os = "macos",
    target_os = "windows"
))]
fn open(
    microphone: &Microphone,
    told: Told,
    device_id: Option<String>,
    phone: PhoneMessage,
) -> Result<OpenedInput, String> {
    use musetric_native_engine::{SystemInput, input::InputRequest};

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    crate::require_microphone_permission()?;
    microphone.open::<SystemInput>(InputRequest {
        number: told.number,
        device_id,
        phone: cfg!(target_os = "android").then(|| phone.into()),
        moved: told.moved,
        lost: told.lost,
    })
}

#[cfg(not(any(
    target_os = "android",
    target_os = "ios",
    target_os = "macos",
    target_os = "windows"
)))]
fn open(
    _: &Microphone,
    _: Told,
    _: Option<String>,
    _: PhoneMessage,
) -> Result<OpenedInput, String> {
    Err("the native engine hears no microphone on this system yet".to_owned())
}

#[tauri::command]
pub(super) async fn open_microphone<R: Runtime>(
    app: AppHandle<R>,
    device_id: Option<String>,
    phone: PhoneMessage,
) -> Result<OpenedMicrophone, String> {
    blocking(move || {
        let engine = app.state::<Engine>();
        let microphone = engine.with(|native| Ok(native.microphone()))?;
        let page = engine.page()?;
        let number = engine.microphones.fetch_add(1, Ordering::Relaxed) + 1;
        let moving = Arc::clone(&page);
        let told = Told {
            number,
            moved: Box::new(move |latency_frames| moving.round_trip(number, latency_frames)),
            lost: Box::new(move |reason| page.microphone_lost(number, reason)),
        };
        let OpenedInput {
            granted,
            latency_frames,
        } = open(&microphone, told, device_id, phone).inspect_err(|reason| {
            log::warn!("the native engine could not open microphone {number}: {reason}");
        })?;
        log::info!(
            "the native engine hears the device {} at {} Hz by {}, {latency_frames} frames behind the song",
            granted.device_id,
            granted.sample_rate,
            granted.path
        );
        Ok(OpenedMicrophone {
            microphone: number,
            device_id: granted.device_id,
            latency_frames,
        })
    })
    .await
}

#[tauri::command]
pub(super) async fn close_microphone<R: Runtime>(
    app: AppHandle<R>,
    microphone: u64,
) -> Result<(), String> {
    blocking(move || {
        app.state::<Engine>()
            .with(|native| Ok(native.microphone()))?
            .close(microphone)
    })
    .await
}

#[tauri::command]
pub(super) fn set_input_gain<R: Runtime>(app: AppHandle<R>, gain: f32) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.set_input_gain(gain))
}
