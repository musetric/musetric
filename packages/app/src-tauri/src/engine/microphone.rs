use std::sync::{Arc, Mutex};

use musetric_native_engine::input::{Microphone, OpenedInput};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::{Engine, POISONED};
use crate::blocking::blocking;

#[derive(Default)]
struct Numbers {
    given: u64,
    heard: u64,
}

#[derive(Default)]
pub(super) struct Microphones(Mutex<Numbers>);

impl Microphones {
    fn open<T>(&self, open: impl FnOnce(u64) -> Result<T, String>) -> Result<T, String> {
        let mut numbers = self.0.lock().map_err(|_| POISONED)?;
        numbers.given += 1;
        let number = numbers.given;
        let opened = open(number)?;
        numbers.heard = number;
        Ok(opened)
    }

    fn close(&self, number: u64, close: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let numbers = self.0.lock().map_err(|_| POISONED)?;
        if numbers.heard == number {
            close()
        } else {
            Ok(())
        }
    }
}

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
    use musetric_native_engine::{
        SystemInput,
        input::{InputRequest, Phone},
    };

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    crate::ask_microphone_permission()?;
    microphone.open::<SystemInput>(InputRequest {
        device_id,
        phone: cfg!(target_os = "android").then(|| Phone {
            model: phone.model,
            built_in_ids: phone.built_in_ids,
        }),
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
        engine.microphones.open(|number| {
            let moving = Arc::clone(&page);
            let told = Told {
                moved: Box::new(move |latency_frames| moving.round_trip(number, latency_frames)),
                lost: Box::new(move |reason| {
                    log::error!("the microphone is lost: {reason}");
                    page.microphone_lost(number, reason);
                }),
            };
            let OpenedInput {
                granted,
                latency_frames,
            } = open(&microphone, told, device_id, phone)?;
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
    })
    .await
}

#[tauri::command]
pub(super) async fn close_microphone<R: Runtime>(
    app: AppHandle<R>,
    microphone: u64,
) -> Result<(), String> {
    blocking(move || {
        let engine = app.state::<Engine>();
        engine.microphones.close(microphone, || {
            engine.with(|native| Ok(native.microphone()))?.close()
        })
    })
    .await
}

#[tauri::command]
pub(super) fn set_input_gain<R: Runtime>(app: AppHandle<R>, gain: f32) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.set_input_gain(gain))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::Microphones;

    #[test]
    fn closes_only_the_microphone_opened_last() {
        let microphones = Microphones::default();
        let closed = RefCell::new(Vec::new());
        let close = |number| {
            microphones
                .close(number, || {
                    closed.borrow_mut().push(number);
                    Ok(())
                })
                .expect("it closes");
        };
        let first = microphones.open(Ok).expect("it opens");
        let second = microphones.open(Ok).expect("it opens");
        close(first);
        let refused = microphones.open(|_| Err::<u64, _>("the device is gone".to_owned()));
        assert!(refused.is_err());
        close(second);
        assert_eq!(closed.into_inner(), vec![second]);
    }
}
