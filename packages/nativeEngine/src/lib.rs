#[cfg(target_os = "android")]
mod aaudio;
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "ios"))]
pub mod access;
#[cfg(any(target_os = "macos", target_os = "ios", test))]
pub mod apple;
pub mod calibration;
mod callback;
pub mod capture;
mod change;
mod control;
#[cfg(any(target_os = "android", test))]
mod cores;
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "ios", test))]
mod endpoint;
pub mod input;
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "ios", test))]
mod latest;
pub mod loop_tries;
pub mod messenger;
pub mod monitor;
pub mod monitoring;
pub mod native;
pub mod output;
pub mod pages;
#[cfg(any(target_os = "windows", test))]
mod periods;
mod place;
#[cfg(any(
    target_os = "android",
    target_os = "windows",
    target_os = "macos",
    target_os = "ios"
))]
mod priority;
pub mod remote;
#[cfg(target_os = "android")]
mod scheduler;
mod stream;
pub mod take;
mod tap;
#[cfg(feature = "measure")]
mod times;
pub mod voice_level;
#[cfg(target_os = "windows")]
mod wasapi;
#[cfg(target_os = "windows")]
mod win32;
mod worker;

use std::sync::{Arc, atomic::AtomicBool};

use musetric_dsp::player::Player;
use rtrb::RingBuffer;

#[cfg(target_os = "android")]
pub use aaudio::{
    AAudio as System, AAudioFastInput as SystemFastInput, AAudioInput as SystemInput,
    follow_outputs, know_speakers,
};
#[cfg(target_os = "macos")]
pub use apple::microphone::CoreAudioInput as SystemInput;
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub use apple::output::CoreAudio as System;
#[cfg(target_os = "ios")]
pub use apple::remote_input::{RemoteIoInput as SystemInput, RemoteIoVoice as SystemFastInput};
#[cfg(target_os = "macos")]
pub use apple::volume::SystemVolume;
pub use callback::Callback;
pub use control::{Control, Events, Refusal, Refused};
#[cfg(any(target_os = "windows", target_os = "macos", target_os = "ios", test))]
pub use endpoint::EndpointKind;
#[cfg(feature = "measure")]
pub use times::CallbackTimes;
#[cfg(target_os = "windows")]
pub use wasapi::{SystemVolume, Wasapi as System, WasapiInput as SystemInput, endpoint_kind};

use callback::{Queues, Shared};

const CHANGES: usize = 1_024;
const WORDS: usize = 1 << 17;

pub struct Engine {
    pub control: Control,
    pub events: Events,
    pub callback: Callback,
    pub busy: Arc<AtomicBool>,
    #[cfg(feature = "measure")]
    pub times: Arc<CallbackTimes>,
}

#[must_use]
pub fn open(sample_rate: u32) -> Engine {
    let (change_sender, changes) = RingBuffer::new(CHANGES);
    let (returned, returned_reader) = RingBuffer::new(2 * CHANGES);
    let (words, word_reader) = RingBuffer::new(WORDS);
    let shared = Arc::new(Shared::default());
    let busy = Arc::new(AtomicBool::new(false));
    #[cfg(feature = "measure")]
    let times = Arc::new(CallbackTimes::default());
    let queues = Queues {
        changes,
        returned,
        words,
        shared: Arc::clone(&shared),
        busy: Arc::clone(&busy),
        #[cfg(feature = "measure")]
        times: Arc::clone(&times),
    };
    Engine {
        control: Control::new(change_sender, returned_reader, sample_rate),
        events: Events::new(word_reader, shared),
        callback: Callback::new(Box::new(Player::new(sample_rate)), queues),
        busy,
        #[cfg(feature = "measure")]
        times,
    }
}
