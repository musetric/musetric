#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module holds every call into the audio session behind safe wrappers"
)]

use std::{num::NonZeroI32, ptr::NonNull, time::Duration};

use block2::RcBlock;
use objc2::{
    rc::Retained,
    runtime::{NSObjectProtocol, ProtocolObject},
};
use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionCategory, AVAudioSessionCategoryOptions,
    AVAudioSessionCategoryPlayback, AVAudioSessionInterruptionNotification,
    AVAudioSessionMediaServicesWereResetNotification, AVAudioSessionModeDefault,
    AVAudioSessionPortDescription, AVAudioSessionRouteChangeNotification,
};
use objc2_foundation::{NSError, NSNotification, NSNotificationCenter, NSNotificationName};

use super::{
    error::AudioError,
    gate::Gated,
    unit::{Unit, WIDEST_SLICE},
};
use crate::output::{Failure, SAMPLE_RATE};

pub(super) const PATH: &str = "RemoteIO";
pub(super) const BUFFERS: &[u32] = &[128, 256];
pub(super) const MAKES_UP_CYCLES: bool = true;
pub(super) const REST: Option<Duration> = Some(Duration::ZERO);
const SUBTYPE: u32 = u32::from_be_bytes(*b"rioc");
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const NO_CATEGORY: &str = "the system has no such category of the audio session";
const NO_MODE: &str = "the system has no such mode of the audio session";
const NO_NOTICE: &str = "the system has no such notice of the audio session";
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

pub(super) const fn describe_loss(_: NonZeroI32) -> &'static str {
    "the audio session is lost"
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
        check("setActive", unsafe { session.setActive_error(true) })?;
        Ok(Self(session))
    }

    fn output(&self) -> Result<Retained<AVAudioSessionPortDescription>, AudioError> {
        unsafe { self.0.currentRoute().outputs() }
            .firstObject()
            .ok_or(AudioError::Unexpected(NO_OUTPUT))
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

struct Observer<H: 'static> {
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    _handler: Gated<H>,
}

impl<H: Fn() + Send + Sync> Observer<H> {
    fn listen(name: &NSNotificationName, handler: H) -> Self {
        let gated = Gated::new(handler);
        let context = gated.context();
        let notice = RcBlock::new(move |_: NonNull<NSNotification>| {
            unsafe { Gated::<H>::enter(context, |notify| notify()) };
        });
        Self {
            token: unsafe {
                NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                    Some(name),
                    None,
                    None,
                    &notice,
                )
            },
            _handler: gated,
        }
    }
}

impl<H> Drop for Observer<H> {
    fn drop(&mut self) {
        unsafe { NSNotificationCenter::defaultCenter().removeObserver(self.token.as_ref()) };
    }
}

type Handler = Box<dyn Fn() + Send + Sync>;

fn watch(
    name: Option<&NSNotificationName>,
    notice: &'static str,
) -> Result<Observer<Handler>, AudioError> {
    Ok(Observer::listen(
        name.ok_or(AudioError::Unexpected(NO_NOTICE))?,
        Box::new(move || log::info!("{notice}")),
    ))
}

fn watch_session() -> Result<[Observer<Handler>; 3], AudioError> {
    Ok(unsafe {
        [
            watch(
                AVAudioSessionInterruptionNotification,
                "the system interrupted the audio session or gave it back",
            )?,
            watch(
                AVAudioSessionRouteChangeNotification,
                "the route of the audio session changed",
            )?,
            watch(
                AVAudioSessionMediaServicesWereResetNotification,
                "the system's media services were reset",
            )?,
        ]
    })
}

pub(super) struct Route {
    pub(super) latency_nanos: i64,
    pub(super) is_mono: bool,
    pub(super) widest_buffer: u32,
    _observers: [Observer<Handler>; 3],
    session: ActiveSession,
}

impl Route {
    pub(super) fn open(buffer_frames: u32, _: Failure) -> Result<(Self, Unit), AudioError> {
        let session = ActiveSession::activate(buffer_frames)?;
        let rate = unsafe { session.0.sampleRate() };
        let latency = unsafe { session.0.outputLatency() };
        let output = session.output()?;
        log::info!(
            "the output of the kind {} runs at {rate} Hz and is heard {latency} s after the stamp",
            unsafe { output.portType() }
        );
        let route = Self {
            latency_nanos: nanos(latency),
            is_mono: unsafe { session.0.outputNumberOfChannels() } == 1,
            widest_buffer: WIDEST_SLICE,
            _observers: watch_session()?,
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
