#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module holds every call into the audio session behind safe wrappers"
)]

use std::{
    num::NonZeroI32,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use objc2::rc::Retained;
use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionCategory, AVAudioSessionCategoryOptions,
    AVAudioSessionCategoryPlayAndRecord, AVAudioSessionInterruptionNotification,
    AVAudioSessionInterruptionType, AVAudioSessionMediaServicesWereResetNotification,
    AVAudioSessionModeDefault, AVAudioSessionPortDescription,
    AVAudioSessionRouteChangeNotification, AVAudioSessionRouteChangeReason,
};
use objc2_core_audio_types::AudioTimeStamp;
use objc2_foundation::{NSError, NSNotificationName};

use super::{
    error::AudioError,
    interruptions::{interruption_of, route_change_of},
    observer::Observer,
    port::{Port, kind_of_output},
    ring::Heard,
    session_ports,
    unit::{Hearing, PlayingUnit, RestingUnit, Unit, WIDEST_SLICE},
};
use crate::{
    capture::Captured,
    monitoring::OutputKind,
    output::{AudioThread, Failure, SAMPLE_RATE, hear_counted},
    route::DeviceChange,
    unit_input::{Ear, UnitInput, Wanted},
};

pub(super) const PATH: &str = "RemoteIO";
pub(super) const BUFFERS: &[u32] = &[128, 256];
pub(super) const MAKES_UP_CYCLES: bool = true;
pub(super) const REST: Option<Duration> = Some(Duration::ZERO);
const RESET: NonZeroI32 = NonZeroI32::new(1).unwrap();
const TAKEN: NonZeroI32 = NonZeroI32::new(2).unwrap();
const REROUTED: NonZeroI32 = NonZeroI32::new(3).unwrap();
const HEARS: NonZeroI32 = NonZeroI32::new(4).unwrap();
const GONE: NonZeroI32 = NonZeroI32::new(5).unwrap();
const TAKEN_OVER: NonZeroI32 = NonZeroI32::new(6).unwrap();
const UNHEARD: NonZeroI32 = NonZeroI32::new(7).unwrap();
const SUBTYPE: u32 = u32::from_be_bytes(*b"rioc");
const RESTING: Duration = Duration::from_secs(30);
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const NO_CATEGORY: &str = "the system has no such category of the audio session";
const NO_MODE: &str = "the system has no such mode of the audio session";
const INPUT_WAIT: Duration = Duration::from_millis(500);
const INPUT_POLL: Duration = Duration::from_millis(5);
const DEFAULT_INPUT: &str = "default";
const NO_OUTPUT: &str = "the audio session has no output";
const NO_INPUT: &str = "the audio session has no input";
const INPUT_GONE: &str = "the microphone is not connected";
const NOT_MOVED: &str = "the audio session did not move to the microphone";
const NO_BUFFER: &str = "the audio session grants no buffer";
const POISONED: &str = "the input of the audio session is poisoned";

type Category = (
    Option<&'static AVAudioSessionCategory>,
    AVAudioSessionCategoryOptions,
);

fn category() -> Category {
    (
        unsafe { AVAudioSessionCategoryPlayAndRecord },
        AVAudioSessionCategoryOptions::DefaultToSpeaker
            | AVAudioSessionCategoryOptions::AllowBluetoothA2DP
            | AVAudioSessionCategoryOptions::AllowAirPlay,
    )
}

pub(super) const fn describe_loss(code: NonZeroI32) -> &'static str {
    match code {
        TAKEN => "the system took the sound",
        REROUTED => "the audio session has another output",
        GONE => "the output in use is gone",
        TAKEN_OVER => "another output took over",
        HEARS => "the output opens again to hear the microphone",
        _ => "the system's media services were reset",
    }
}

pub(super) fn reopens(code: NonZeroI32) -> bool {
    code == HEARS
}

pub(super) const fn change_unopened(code: NonZeroI32) -> DeviceChange {
    match code {
        GONE => DeviceChange::Gone,
        TAKEN_OVER => DeviceChange::TakenOver,
        _ => DeviceChange::Unknown,
    }
}

fn output_loss(reason: Option<AVAudioSessionRouteChangeReason>) -> NonZeroI32 {
    match reason {
        Some(
            AVAudioSessionRouteChangeReason::OldDeviceUnavailable
            | AVAudioSessionRouteChangeReason::NoSuitableRouteForCategory,
        ) => GONE,
        Some(
            AVAudioSessionRouteChangeReason::NewDeviceAvailable
            | AVAudioSessionRouteChangeReason::Override,
        ) => TAKEN_OVER,
        _ => REROUTED,
    }
}

pub(super) fn is_gone(reason: Option<AVAudioSessionRouteChangeReason>) -> bool {
    output_loss(reason) == GONE
}

pub(super) const fn input_change(code: NonZeroI32) -> DeviceChange {
    match code {
        REROUTED => DeviceChange::TakenOver,
        _ => DeviceChange::Unknown,
    }
}

pub(super) const fn describe_input_loss(code: NonZeroI32) -> &'static str {
    match code {
        REROUTED => "the audio session has another input",
        UNHEARD => "the output opened without the microphone",
        _ => describe_loss(code),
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

fn input_latency(session: &AVAudioSession) -> i64 {
    nanos(unsafe { session.inputLatency() })
}

fn watch_sound(failure: Failure) -> Observer {
    let name = unsafe { AVAudioSessionInterruptionNotification };
    Observer::listen(name, move |notice| {
        if interruption_of(notice) == Some(AVAudioSessionInterruptionType::Began) {
            failure.report(TAKEN);
        }
    })
}

fn port_of(
    described: &AVAudioSessionPortDescription,
    rate: f64,
    latency: f64,
    channels: isize,
) -> Port {
    Port {
        kind: unsafe { described.portType() }.to_string(),
        id: unsafe { described.UID() }.to_string(),
        rate,
        latency,
        channels,
    }
}

fn output_port(session: &AVAudioSession) -> Option<Port> {
    let output = unsafe { session.currentRoute().outputs() }.firstObject()?;
    Some(port_of(
        &output,
        unsafe { session.sampleRate() },
        unsafe { session.outputLatency() },
        unsafe { session.outputNumberOfChannels() },
    ))
}

fn input_port(session: &AVAudioSession) -> Option<Port> {
    let input = unsafe { session.currentRoute().inputs() }.firstObject()?;
    Some(port_of(
        &input,
        unsafe { session.sampleRate() },
        unsafe { session.inputLatency() },
        unsafe { session.inputNumberOfChannels() },
    ))
}

fn keeps_input(opened: &Port, now: Option<&Port>) -> bool {
    now.is_none_or(|port| port.id == opened.id)
}

#[derive(Clone, Copy)]
struct Side {
    name: &'static str,
    missing: &'static str,
    port: fn(&AVAudioSession) -> Option<Port>,
    keeps: fn(&Port, Option<&Port>) -> bool,
    loss: fn(Option<AVAudioSessionRouteChangeReason>) -> NonZeroI32,
}

const OUTPUT: Side = Side {
    name: "output",
    missing: NO_OUTPUT,
    port: output_port,
    keeps: Port::stays,
    loss: output_loss,
};

const INPUT: Side = Side {
    name: "input",
    missing: NO_INPUT,
    port: input_port,
    keeps: keeps_input,
    loss: |_| REROUTED,
};

impl Side {
    fn now(self, session: &AVAudioSession) -> Result<Port, AudioError> {
        (self.port)(session).ok_or(AudioError::Unexpected(self.missing))
    }
}

fn watch_port(side: Side, opened: Port, failure: Failure) -> Observer {
    let report_loss = move |reason: Option<AVAudioSessionRouteChangeReason>| {
        let session = unsafe { AVAudioSession::sharedInstance() };
        let now = (side.port)(&session);
        if !(side.keeps)(&opened, now.as_ref()) {
            let next = now.map_or_else(|| side.missing.to_owned(), |port| port.to_string());
            log::info!(
                "the {} was {opened}, and now: {next}, for the reason {reason:?}",
                side.name
            );
            failure.report((side.loss)(reason));
        }
    };
    let name = unsafe { AVAudioSessionRouteChangeNotification };
    let listener = report_loss.clone();
    let observer = Observer::listen(name, move |notice| listener(route_change_of(notice)));
    report_loss(None);
    observer
}

struct Watched {
    _reset: Observer,
    _taken: Observer,
    _rerouted: Observer,
}

impl Watched {
    fn new(side: Side, opened: Port, failure: Failure) -> Self {
        let reset = failure.clone();
        Self {
            _reset: Observer::listen(
                unsafe { AVAudioSessionMediaServicesWereResetNotification },
                move |_| reset.report(RESET),
            ),
            _taken: watch_sound(failure.clone()),
            _rerouted: watch_port(side, opened, failure),
        }
    }
}

struct Opened {
    audio: Option<AudioThread>,
    buffer_frames: u32,
}

struct Slot {
    input: UnitInput<Heard>,
    opened: Option<Opened>,
}

static SLOT: Mutex<Slot> = Mutex::new(Slot {
    input: UnitInput::new(HEARS, UNHEARD),
    opened: None,
});

fn kind_of(port: &Port) -> OutputKind {
    #[cfg(feature = "measure")]
    if let Some(simulated) = session_ports::simulated_output_kind() {
        return simulated;
    }
    kind_of_output(&port.kind)
}

static MISSED: AtomicI32 = AtomicI32::new(0);

fn receive(time: &AudioTimeStamp, samples: Option<&[f32]>, channels: usize) {
    hear_counted(|| match SLOT.try_lock() {
        Ok(slot) => {
            for heard in slot.input.heard() {
                heard.receive(time, samples, channels);
            }
        }
        Err(_) => {
            MISSED.fetch_add(1, Ordering::Relaxed);
        }
    });
}

struct Joined {
    hearing: Option<Hearing>,
}

impl Joined {
    fn open(
        unit: &OutputUnit,
        session: &AVAudioSession,
        port: &Port,
        failure: Failure,
    ) -> Result<Self, AudioError> {
        let latency_nanos = input_latency(session);
        let buffer_frames = buffer_frames(unsafe { session.IOBufferDuration() });
        let mut slot = SLOT.lock().map_err(|_| AudioError::Unexpected(POISONED))?;
        let hearing = match slot.input.open(kind_of(port), failure) {
            Wanted::Nothing => None,
            Wanted::Voice | Wanted::Take => {
                for heard in slot.input.heard() {
                    heard.restart(latency_nanos);
                }
                let hearing = unit.unit().hear(receive);
                let is_new = matches!(unit, OutputUnit::New(_));
                Some(hearing.inspect_err(|_| slot.input.fail_opening(is_new))?)
            }
        };
        slot.opened = Some(Opened {
            audio: None,
            buffer_frames,
        });
        Ok(Self { hearing })
    }
}

impl Drop for Joined {
    fn drop(&mut self) {
        if let Ok(mut slot) = SLOT.lock() {
            slot.input.close();
            slot.opened = None;
        }
    }
}

pub(super) fn follow_turn(audio: &AudioThread) -> Result<(), AudioError> {
    let mut slot = SLOT.lock().map_err(|_| AudioError::Unexpected(POISONED))?;
    if let Some(opened) = &mut slot.opened {
        opened.audio = Some(audio.clone());
    }
    drop(slot);
    Ok(())
}

pub(super) fn end_take() {
    if let Ok(mut slot) = SLOT.lock() {
        slot.input.end_take();
    }
}

pub(super) fn stream_has_turn() -> bool {
    SLOT.lock().is_ok_and(|slot| {
        let audio = slot
            .opened
            .as_ref()
            .and_then(|opened| opened.audio.as_ref());
        audio.is_some_and(AudioThread::has_turn)
    })
}

pub struct AwaitedVoice;

impl AwaitedVoice {
    pub(super) fn new(device_id: Option<&str>, usb_headphones: bool) -> Self {
        if let Ok(mut slot) = SLOT.lock() {
            slot.input.await_voice(device_id, usb_headphones);
        }
        Self
    }
}

pub(super) fn voice_refused_at() -> Option<Instant> {
    SLOT.lock().ok()?.input.refused_at()
}

impl Drop for AwaitedVoice {
    fn drop(&mut self) {
        if let Ok(mut slot) = SLOT.lock() {
            slot.input.forget_voice();
        }
    }
}

pub(super) struct Listener {
    heard: Arc<Heard>,
    missed: i32,
    pub(super) buffer_frames: Option<u32>,
}

impl Listener {
    pub(super) fn join(heard: Arc<Heard>, ear: Ear) -> Result<Self, AudioError> {
        let session = unsafe { AVAudioSession::sharedInstance() };
        let latency_nanos = input_latency(&session);
        let mut slot = SLOT.lock().map_err(|_| AudioError::Unexpected(POISONED))?;
        let joined = slot.input.join(Arc::clone(&heard), ear);
        joined.map_err(AudioError::Unexpected)?;
        let buffer_frames = slot.opened.as_ref().map(|opened| {
            heard.restart(latency_nanos);
            opened.buffer_frames
        });
        drop(slot);
        Ok(Self {
            heard,
            missed: MISSED.load(Ordering::Relaxed),
            buffer_frames,
        })
    }

    pub(super) fn position(&self) -> Option<Captured> {
        self.heard.position()
    }

    pub(super) fn overruns(&self) -> i32 {
        self.heard.overruns() + MISSED.load(Ordering::Relaxed) - self.missed
    }

    pub(super) fn held_frames(&self) -> i64 {
        self.heard.held_frames()
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        let left = SLOT
            .lock()
            .ok()
            .and_then(|mut slot| slot.input.leave(&self.heard));
        drop(left);
    }
}

fn set_category(session: &AVAudioSession) -> Result<(), AudioError> {
    let (Some(category), options) = category() else {
        return Err(AudioError::Unexpected(NO_CATEGORY));
    };
    let Some(mode) = (unsafe { AVAudioSessionModeDefault }) else {
        return Err(AudioError::Unexpected(NO_MODE));
    };
    check("setCategory", unsafe {
        session.setCategory_mode_options_error(category, mode, options)
    })
}

pub(super) fn keep_category(session: &AVAudioSession) -> Result<(), AudioError> {
    let (category, options) = category();
    let mode = unsafe { AVAudioSessionModeDefault };
    let current = unsafe { session.category() };
    let current_mode = unsafe { session.mode() };
    let kept = category.is_some_and(|ours| *ours == *current)
        && mode.is_some_and(|ours| *ours == *current_mode)
        && unsafe { session.categoryOptions() } == options;
    if kept { Ok(()) } else { set_category(session) }
}

struct ActiveSession {
    session: Retained<AVAudioSession>,
    failure: Failure,
    rests: bool,
}

impl ActiveSession {
    fn activate(buffer_frames: u32, failure: Failure) -> Result<Self, AudioError> {
        let active = Self {
            session: unsafe { AVAudioSession::sharedInstance() },
            failure,
            rests: false,
        };
        let session = &active.session;
        keep_category(session)?;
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
        session_ports::tell_activated();
        Ok(active)
    }
}

fn release_session() {
    let session = unsafe { AVAudioSession::sharedInstance() };
    let released = check("setActive", unsafe { session.setActive_error(false) });
    if let Err(error) = released {
        log::error!("could not let the audio session go: {error}");
    }
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        if self.rests {
            return;
        }
        if self.failure.code().is_some_and(reopens) {
            log::info!("the audio session stays active for the output that opens again");
            return;
        }
        release_session();
    }
}

struct Rested {
    unit: Option<RestingUnit>,
    port: Port,
    buffer_frames: u32,
    turn: u64,
    spoiled: Arc<AtomicBool>,
    keeps_session: bool,
    _watched: [Observer; 3],
}

impl Drop for Rested {
    fn drop(&mut self) {
        if !self.keeps_session {
            release_session();
        }
    }
}

static RESTED: Mutex<Option<Rested>> = Mutex::new(None);
static RESTS: AtomicU64 = AtomicU64::new(0);

fn spoil_on(name: Option<&NSNotificationName>, spoiled: &Arc<AtomicBool>) -> Observer {
    let spoils = Arc::clone(spoiled);
    Observer::listen(name, move |_| spoils.store(true, Ordering::Release))
}

fn spoil_on_route(opened: Port, spoiled: &Arc<AtomicBool>) -> Observer {
    let spoils = Arc::clone(spoiled);
    let name = unsafe { AVAudioSessionRouteChangeNotification };
    Observer::listen(name, move |_| {
        let session = unsafe { AVAudioSession::sharedInstance() };
        if !(OUTPUT.keeps)(&opened, (OUTPUT.port)(&session).as_ref()) {
            spoils.store(true, Ordering::Release);
        }
    })
}

fn release_after_rest(turn: u64) {
    let Ok(mut held) = RESTED.lock() else {
        return;
    };
    if let Some(rested) = held.take_if(|rested| rested.turn == turn) {
        log::info!(
            "the output rested {} s, so its audio session goes",
            RESTING.as_secs()
        );
        drop(rested);
    }
}

fn rest(unit: RestingUnit, port: Port, buffer_frames: u32) {
    let spoiled = Arc::new(AtomicBool::new(false));
    let turn = RESTS.fetch_add(1, Ordering::AcqRel) + 1;
    let rested = Rested {
        unit: Some(unit),
        port: port.clone(),
        buffer_frames,
        turn,
        _watched: [
            spoil_on(unsafe { AVAudioSessionInterruptionNotification }, &spoiled),
            spoil_on(
                unsafe { AVAudioSessionMediaServicesWereResetNotification },
                &spoiled,
            ),
            spoil_on_route(port, &spoiled),
        ],
        spoiled,
        keeps_session: false,
    };
    let Ok(mut held) = RESTED.lock() else {
        return;
    };
    if let Some(mut earlier) = held.replace(rested) {
        earlier.keeps_session = true;
    }
    drop(held);
    let released = thread::Builder::new()
        .name("musetric-output-rest".to_owned())
        .spawn(move || {
            thread::sleep(RESTING);
            release_after_rest(turn);
        });
    if let Err(error) = released {
        log::error!("the output's session stays until the next Play: {error}");
    }
}

fn take_rested(buffer_frames: u32) -> Option<Rested> {
    let mut rested = RESTED.lock().ok()?.take()?;
    rested.keeps_session = true;
    let port = &rested.port;
    let hears = SLOT.lock().map_or(true, |slot| {
        slot.input.wanted_on(kind_of(port)) != Wanted::Nothing
    });
    let kept =
        rested.buffer_frames == buffer_frames && !hears && !rested.spoiled.load(Ordering::Acquire);
    kept.then_some(rested)
}

pub(super) enum OutputUnit {
    New(Unit),
    Rested(RestingUnit),
}

impl OutputUnit {
    const fn unit(&self) -> &Unit {
        match self {
            Self::New(unit) => unit,
            Self::Rested(rested) => rested.unit(),
        }
    }

    pub(super) fn play<H>(self, handler: H) -> Result<PlayingUnit<H>, AudioError>
    where
        H: Fn(&AudioTimeStamp, &mut [f32]) + Send + Sync + 'static,
    {
        match self {
            Self::New(unit) => unit.play(handler),
            Self::Rested(rested) => rested.play(handler),
        }
    }
}

pub(super) struct Route {
    pub(super) device_id: String,
    pub(super) latency_nanos: i64,
    pub(super) is_mono: bool,
    pub(super) built_in: bool,
    pub(super) widest_buffer: u32,
    port: Port,
    asked_frames: u32,
    joined: Joined,
    watched: Watched,
    session: ActiveSession,
}

impl Route {
    pub(super) fn open(
        buffer_frames: u32,
        failure: Failure,
    ) -> Result<(Self, OutputUnit), AudioError> {
        let rested = take_rested(buffer_frames);
        let session = ActiveSession::activate(buffer_frames, failure.clone())?;
        move_to_awaited_input(&session.session)?;
        let port = OUTPUT.now(&session.session)?;
        let unit = match rested {
            Some(mut kept) if kept.port.stays(Some(&port)) => kept.unit.take(),
            _ => None,
        }
        .map_or_else(
            || Unit::new(SUBTYPE).map(OutputUnit::New),
            |unit| {
                log::info!("the output plays on the unit it rested with");
                Ok(OutputUnit::Rested(unit))
            },
        )?;
        log::info!("the output is {port}");
        let route = Self {
            device_id: port.id.clone(),
            latency_nanos: nanos(port.latency),
            is_mono: port.channels == 1,
            built_in: port.is_built_in(),
            widest_buffer: WIDEST_SLICE,
            port: port.clone(),
            asked_frames: buffer_frames,
            joined: Joined::open(&unit, &session.session, &port, failure.clone())?,
            watched: Watched::new(OUTPUT, port, failure),
            session,
        };
        Ok((route, unit))
    }

    pub(super) fn report_unplayed(&self) {
        if self.joined.hearing.is_some()
            && let Ok(mut slot) = SLOT.lock()
        {
            slot.input.fail_opening(true);
        }
    }

    pub(super) fn rest<H>(self, unit: PlayingUnit<H>) {
        if self.joined.hearing.is_some() || self.session.failure.code().is_some() {
            drop(unit);
            return;
        }
        let resting = unit.rest();
        let Self {
            port,
            asked_frames,
            joined,
            watched,
            mut session,
            ..
        } = self;
        drop(joined);
        drop(watched);
        session.rests = true;
        drop(session);
        rest(resting, port, asked_frames);
    }

    pub(super) fn buffer_frames(&self) -> Result<u32, AudioError> {
        match buffer_frames(unsafe { self.session.session.IOBufferDuration() }) {
            0 => Err(AudioError::Unexpected(NO_BUFFER)),
            granted => Ok(granted),
        }
    }

    pub(super) fn set_buffer_frames(&self, frames: u32) -> Result<(), AudioError> {
        check("setPreferredIOBufferDuration", unsafe {
            self.session
                .session
                .setPreferredIOBufferDuration_error(buffer_seconds(frames))
        })
    }
}

fn available_input(
    session: &AVAudioSession,
    id: &str,
) -> Option<Retained<AVAudioSessionPortDescription>> {
    unsafe { session.availableInputs() }?
        .to_vec()
        .into_iter()
        .find(|port| unsafe { port.UID() }.to_string() == id)
}

fn moved_input(session: &AVAudioSession, preferred: Option<&str>) -> Result<Port, AudioError> {
    let asked = Instant::now();
    loop {
        let port = INPUT.now(session)?;
        if preferred.is_none_or(|id| port.id == id) {
            return Ok(port);
        }
        if asked.elapsed() >= INPUT_WAIT {
            return Err(AudioError::Unexpected(NOT_MOVED));
        }
        thread::sleep(INPUT_POLL);
    }
}

fn move_input(session: &AVAudioSession, device_id: Option<&str>) -> Result<Port, AudioError> {
    let preferred = device_id.filter(|id| !id.is_empty() && *id != DEFAULT_INPUT);
    let described = preferred
        .map(|id| available_input(session, id).ok_or(AudioError::Unexpected(INPUT_GONE)))
        .transpose()?;
    check("setPreferredInput", unsafe {
        session.setPreferredInput_error(described.as_deref())
    })?;
    moved_input(session, preferred)
}

fn move_to_awaited_input(session: &AVAudioSession) -> Result<(), AudioError> {
    let port = OUTPUT.now(session)?;
    let slot = SLOT.lock().map_err(|_| AudioError::Unexpected(POISONED))?;
    if slot.input.wanted_on(kind_of(&port)) != Wanted::Voice {
        return Ok(());
    }
    let device_id = slot.input.voice_device().map(ToOwned::to_owned);
    drop(slot);
    if let Err(error) = move_input(session, device_id.as_deref()) {
        log::warn!("the output opens beside the microphone that the session has: {error}");
    }
    Ok(())
}

pub(super) struct InputRoute {
    pub(super) id: String,
    pub(super) built_in: bool,
    pub(super) latency_nanos: i64,
    pub(super) buffer_frames: u32,
    _watched: Watched,
}

impl InputRoute {
    pub(super) fn open(device_id: Option<&str>, failure: Failure) -> Result<Self, AudioError> {
        let session = unsafe { AVAudioSession::sharedInstance() };
        let port = move_input(&session, device_id)?;
        log::info!("the input is {port}");
        Ok(Self {
            id: port.id.clone(),
            built_in: port.is_built_in(),
            latency_nanos: nanos(port.latency),
            buffer_frames: buffer_frames(unsafe { session.IOBufferDuration() }),
            _watched: Watched::new(INPUT, port, failure),
        })
    }
}
