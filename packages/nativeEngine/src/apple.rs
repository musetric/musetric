#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod card;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod clock;
#[cfg(target_os = "macos")]
pub mod coreaudio;
#[cfg(target_os = "macos")]
mod device;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod error;
mod gate;
#[cfg(target_os = "ios")]
pub mod interruptions;
#[cfg(any(target_os = "macos", test))]
pub mod kind;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod lock;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod media_player;
#[cfg(target_os = "macos")]
pub(crate) mod microphone;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod observer;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) mod output;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub mod permission;
#[cfg(any(target_os = "ios", test))]
mod port;
#[cfg(target_os = "ios")]
pub(crate) mod remote_input;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub(crate) mod ring;
#[cfg(target_os = "ios")]
mod session;
#[cfg(target_os = "ios")]
pub mod session_ports;
#[cfg(target_os = "macos")]
pub mod sleep;
mod timeline;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod unit;
#[cfg(target_os = "macos")]
pub mod volume;
