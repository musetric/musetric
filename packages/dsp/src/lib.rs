pub mod aac;
pub mod calibration;
pub mod cancel;
pub mod capture;
pub mod decode;
mod dither;
pub mod feedback;
pub mod flac;
pub mod flac_pages;
pub mod gap;
mod holes;
pub mod join;
pub mod limiter;
pub mod loudness;
pub mod loudness_blocks;
pub mod m4a;
pub mod microphone;
pub mod mix;
pub mod mono;
pub mod mp3;
mod mp4box;
pub mod page_mix;
pub mod page_window;
pub mod peaks;
pub mod player;
pub mod render;
pub mod resample;
pub mod reverb;
pub mod seam;
pub mod stretch;
pub mod voice_level;
pub mod wav;
#[cfg(target_arch = "wasm32")]
pub mod web;

pub type BoxedError = Box<dyn std::error::Error + Send + Sync>;

pub const CHANNELS: usize = 2;
pub const SAMPLE_BITS: usize = 16;
