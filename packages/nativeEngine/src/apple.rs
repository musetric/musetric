#[cfg(target_os = "macos")]
pub mod clock;
#[cfg(target_os = "macos")]
pub mod coreaudio;
#[cfg(target_os = "macos")]
mod device;
#[cfg(target_os = "macos")]
pub mod error;
mod gate;
#[cfg(target_os = "macos")]
pub(crate) mod output;
mod timeline;
#[cfg(target_os = "macos")]
mod unit;
