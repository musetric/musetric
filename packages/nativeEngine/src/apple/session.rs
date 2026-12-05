#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module holds every call into the audio session behind safe wrappers"
)]

use std::{num::NonZeroI32, time::Duration};

use objc2::rc::Retained;
use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionCategory, AVAudioSessionCategoryOptions,
    AVAudioSessionCategoryPlayback, AVAudioSessionInterruptionNotification,
    AVAudioSessionInterruptionType, AVAudioSessionMediaServicesWereResetNotification,
    AVAudioSessionModeDefault, AVAudioSessionRouteChangeNotification,
};
use objc2_foundation::NSError;

use super::{
    error::AudioError,
    interruptions::interruption_of,
    observer::Observer,
    port::Port,
    unit::{Unit, WIDEST_SLICE},
};
use crate::output::{Failure, SAMPLE_RATE};

pub(super) const PATH: &str = "RemoteIO";
pub(super) const BUFFERS: &[u32] = &[128, 256];
pub(super) const MAKES_UP_CYCLES: bool = true;
pub(super) const REST: Option<Duration> = Some(Duration::ZERO);
const RESET: NonZeroI32 = NonZeroI32::new(1).unwrap();
const TAKEN: NonZeroI32 = NonZeroI32::new(2).unwrap();
const REROUTED: NonZeroI32 = NonZeroI32::new(3).unwrap();
const SUBTYPE: u32 = u32::from_be_bytes(*b"rioc");
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const NO_CATEGORY: &str = "the system has no such category of the audio session";
const NO_MODE: &str = "the system has no such mode of the audio session";
const NO_OUTPUT: &str = "the audio session has no output";
const NO_BUFFER: &str = "the audio session grants no buffer";

type Category = (
    Option<&'static AVAudioSessionCategory>,
    AVAudioSessionCategoryOptions,
);

fn category() -> Category {
    (
        unsafe { AVAudioSessionCategoryPlayback },
        AVAudioSessionCategoryOptions::empty(),
    )
}

pub(super) const fn describe_loss(code: NonZeroI32) -> &'static str {
    match code {
        TAKEN => "the system took the sound",
        REROUTED => "the audio session has another output",
        _ => "the system's media services were reset",
    }
}

fn check(name: &'static str, call: Result<(), Retained<NSError>>) -> Result<(), AudioError> {
    call.map_err(|error| AudioError::Call {
        name,
        status: i32::try_from(error.code()).unwrap_or(i32::MIN),
    })
}

fn prefer(name: &'static str, call: Result<(), Retained<NSError>>) {
    if let Err(error) = check(name, call) {
        log::warn!("the audio session goes on without what was preferred: {error}");
    }
}

fn buffer_seconds(frames: u32) -> f64 {
    f64::from(frames) / f64::from(SAMPLE_RATE)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a buffer is tens of milliseconds at most"
)]
fn buffer_frames(seconds: f64) -> u32 {
    (seconds * f64::from(SAMPLE_RATE)).round() as u32
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the latency of an output is seconds at most"
)]
fn nanos(seconds: f64) -> i64 {
    (seconds * NANOS_PER_SECOND) as i64
}

fn watch_sound(failure: Failure) -> Observer {
    let name = unsafe { AVAudioSessionInterruptionNotification };
    Observer::listen(name, move |notice| {
        if interruption_of(notice) == Some(AVAudioSessionInterruptionType::Began) {
            failure.report(TAKEN);
        }
    })
}

fn port_of(session: &AVAudioSession) -> Option<Port> {
    let output = unsafe { session.currentRoute().outputs() }.firstObject()?;
    Some(Port {
        kind: unsafe { output.portType() }.to_string(),
        id: unsafe { output.UID() }.to_string(),
        rate: unsafe { session.sampleRate() },
        latency: unsafe { session.outputLatency() },
        channels: unsafe { session.outputNumberOfChannels() },
    })
}

fn watch_port(opened: Port, failure: Failure) -> Observer {
    let report_loss = move || {
        let session = unsafe { AVAudioSession::sharedInstance() };
        let now = port_of(&session);
        if !opened.stays(now.as_ref()) {
            let next = now.map_or_else(|| NO_OUTPUT.to_owned(), |port| port.to_string());
            log::info!("the output was {opened}, and now: {next}");
            failure.report(REROUTED);
        }
    };
    let name = unsafe { AVAudioSessionRouteChangeNotification };
    let listener = report_loss.clone();
    let observer = Observer::listen(name, move |_| listener());
    report_loss();
    observer
}

struct ActiveSession(Retained<AVAudioSession>);

impl ActiveSession {
    fn activate(buffer_frames: u32) -> Result<Self, AudioError> {
        let (Some(category), options) = category() else {
            return Err(AudioError::Unexpected(NO_CATEGORY));
        };
        let Some(mode) = (unsafe { AVAudioSessionModeDefault }) else {
            return Err(AudioError::Unexpected(NO_MODE));
        };
        let session = unsafe { AVAudioSession::sharedInstance() };
        check("setCategory", unsafe {
            session.setCategory_mode_options_error(category, mode, options)
        })?;
        prefer("setPreferredSampleRate", unsafe {
            session.setPreferredSampleRate_error(f64::from(SAMPLE_RATE))
        });
        prefer("setPreferredIOBufferDuration", unsafe {
            session.setPreferredIOBufferDuration_error(buffer_seconds(buffer_frames))
        });
        prefer("setPrefersInterruptionOnRouteDisconnect", unsafe {
            session.setPrefersInterruptionOnRouteDisconnect_error(false)
        });
        check("setActive", unsafe { session.setActive_error(true) })?;
        Ok(Self(session))
    }
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        let released = check("setActive", unsafe { self.0.setActive_error(false) });
        if let Err(error) = released {
            log::error!("could not let the audio session go: {error}");
        }
    }
}

pub(super) struct Route {
    pub(super) latency_nanos: i64,
    pub(super) is_mono: bool,
    pub(super) widest_buffer: u32,
    _reset: Observer,
    _taken: Observer,
    _rerouted: Observer,
    session: ActiveSession,
}

impl Route {
    pub(super) fn open(buffer_frames: u32, failure: Failure) -> Result<(Self, Unit), AudioError> {
        let session = ActiveSession::activate(buffer_frames)?;
        let port = port_of(&session.0).ok_or(AudioError::Unexpected(NO_OUTPUT))?;
        log::info!("the output is {port}");
        let reset = failure.clone();
        let route = Self {
            latency_nanos: nanos(port.latency),
            is_mono: port.channels == 1,
            widest_buffer: WIDEST_SLICE,
            _reset: Observer::listen(
                unsafe { AVAudioSessionMediaServicesWereResetNotification },
                move |_| reset.report(RESET),
            ),
            _taken: watch_sound(failure.clone()),
            _rerouted: watch_port(port, failure),
            session,
        };
        Ok((route, Unit::new(SUBTYPE)?))
    }

    pub(super) fn buffer_frames(&self) -> Result<u32, AudioError> {
        match buffer_frames(unsafe { self.session.0.IOBufferDuration() }) {
            0 => Err(AudioError::Unexpected(NO_BUFFER)),
            granted => Ok(granted),
        }
    }

    pub(super) fn set_buffer_frames(&self, frames: u32) -> Result<(), AudioError> {
        check("setPreferredIOBufferDuration", unsafe {
            self.session
                .0
                .setPreferredIOBufferDuration_error(buffer_seconds(frames))
        })
    }
}
