use std::{
    cell::Cell,
    collections::VecDeque,
    fmt, mem,
    num::NonZeroI32,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, AtomicU32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(feature = "measure")]
mod stall;

pub use musetric_dsp::reverb::Kind as ReverbKind;
use musetric_dsp::{
    feedback::{self, Coupling, Echo, Evidence, MOST_DELAY_FRAMES, Probe, Verdict},
    reverb::{Choice, Level},
};

use crate::{
    capture::{Reader, Run},
    input::{GrantedInput, Phone, output_frames},
    messenger::{Clock, Shared},
    monitor::{Gate, MonitorCounts, MonitorOptions, MonitorWatch, monitor},
    output::{Failure, SAMPLE_RATE, Sounding, Started},
    pages::Data,
    worker::{self, Report, Worker},
};

#[cfg(feature = "measure")]
use crate::monitor::VoiceLevels;

const PERIOD: Duration = Duration::from_millis(20);
const MOST_LEVEL: f32 = 4_096.0;
const PATIENCE: Duration = Duration::from_secs(3);
const LATE_PATIENCE: Duration = Duration::from_secs(2);
const ROUTE_PERIOD: Duration = Duration::from_millis(100);
const UNCOVERED: Duration = Duration::from_millis(200);
const SETTLE: Duration = Duration::from_millis(150);
const SETTLE_POLL: Duration = Duration::from_millis(5);
const STANDSTILL: Duration = Duration::from_millis(100);
const TRIES: usize = 3;
const BEHIND_BURSTS: i64 = 4;
const MOST_REOPENINGS: usize = 10;
const PROBE_PAUSE: Duration = Duration::from_secs(1);
const NOISE_PAUSE: Duration = Duration::from_secs(3);
const MOST_NOISE_PAUSE: Duration = Duration::from_secs(30);
const MOST_EVIDENCE_AGE: Duration = Duration::from_secs(60);
const PROBE_PATIENCE: Duration = Duration::from_secs(3);
const PROBE_TRIES: usize = 3;
const REOPENINGS_WINDOW: Duration = Duration::from_secs(60);
const CUSHION_BURSTS: usize = 1;
const POISONED: &str = "the native engine's state is poisoned";
const CLOSED: &str = "monitoring was closed while it opened";
const LEFT: &str = "the app is not in front, and the voice waits for it";
const BROKEN: &str = "the thread of monitoring failed";
const SILENT: &str = "the output does not play, and the voice has nowhere to go";
#[cfg(feature = "measure")]
const UNHEARD: &str = "the voice is not heard, so there is nothing to measure";
const UNPROBED: &str = "the output did not play the probe of the loop through the microphone";
const INTERRUPTED: &str = "the sound broke off under every probe of the loop";
const UNTIMED: &str =
    "the microphone or the output gives no timestamps, and the delay of the voice is unknown";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OutputKind {
    Speaker,
    Wired,
    Usb,
    UsbHeadset,
    Bluetooth,
    Hdmi,
    Other,
}

impl OutputKind {
    pub(crate) const fn is_headphones(self, usb_headphones: bool) -> bool {
        match self {
            Self::Wired | Self::UsbHeadset => true,
            Self::Usb => usb_headphones,
            _ => false,
        }
    }

    const fn is_probed(self) -> bool {
        matches!(self, Self::Usb)
    }

    const fn describe(self) -> &'static str {
        match self {
            Self::Speaker => "the speaker",
            Self::Wired => "wired headphones",
            Self::Usb => "a USB device",
            Self::UsbHeadset => "a USB headset",
            Self::Bluetooth => "Bluetooth",
            Self::Hdmi => "HDMI",
            Self::Other => "an output of another kind",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    Output(OutputKind),
    UnknownOutput(String),
    Late {
        latency_frames: f64,
        most_frames: f64,
    },
    Untimed,
    Feedback {
        coupling_db: f32,
        most_level: f32,
    },
    Noise {
        most_level: f32,
    },
    Take,
    Left,
    Failed(String),
}

impl Refusal {
    const fn waits_for_output(&self) -> bool {
        matches!(self, Self::Output(_) | Self::UnknownOutput(_))
    }

    const fn is_of_delay(&self) -> bool {
        matches!(self, Self::Late { .. } | Self::Untimed)
    }

    fn is_like(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Output(mine), Self::Output(theirs)) => mine == theirs,
            (
                Self::Feedback {
                    most_level: mine, ..
                },
                Self::Feedback {
                    most_level: theirs, ..
                },
            )
            | (Self::Noise { most_level: mine }, Self::Noise { most_level: theirs }) => {
                mine.to_bits() == theirs.to_bits()
            }
            _ => mem::discriminant(self) == mem::discriminant(other),
        }
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Output(kind) => write!(
                formatter,
                "the song plays to {}, and the voice is heard only in wired or USB headphones",
                kind.describe()
            ),
            Self::UnknownOutput(reason) | Self::Failed(reason) => formatter.write_str(reason),
            Self::Late {
                latency_frames,
                most_frames,
            } => write!(
                formatter,
                "the voice would come {:.1} ms late, more than {:.1} ms",
                milliseconds(*latency_frames),
                milliseconds(*most_frames)
            ),
            Self::Untimed => formatter.write_str(UNTIMED),
            Self::Feedback {
                coupling_db,
                most_level,
            } => write!(
                formatter,
                "the microphone hears the output at {coupling_db:.1} dB, and above a level of {most_level:.2} the voice would howl"
            ),
            Self::Noise { most_level } => write!(
                formatter,
                "the microphone hears too much noise to tell whether the voice would howl above a level of {most_level:.2}"
            ),
            Self::Take => formatter
                .write_str("no probe may sound into a take, so the voice waits for its end"),
            Self::Left => formatter.write_str(LEFT),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputMode {
    LowLatency,
    Timed,
}

pub trait FastInput: Sized {
    type Reader: Reader + 'static;
    type Awaited;

    fn await_output(device_id: Option<&str>, usb_headphones: bool) -> Self::Awaited;

    fn refused_at() -> Option<Instant>;

    fn open(
        device_id: Option<&str>,
        mode: InputMode,
        failure: Failure,
    ) -> Result<(Self, Self::Reader), String>;

    fn describe_failure(code: NonZeroI32) -> String;

    fn granted(&self) -> &GrantedInput;

    fn behind_frames(&self) -> i64;

    fn latency_frames(&self) -> Option<f64>;
}

pub type Route = Box<dyn Fn(&str) -> Option<OutputKind> + Send>;

pub type Current = Box<dyn Fn() -> Option<OutputKind> + Send>;

pub type Lost = Box<dyn FnOnce(&str) + Send>;

pub type Changed = Box<dyn Fn(&MonitoringState) + Send>;

pub struct MonitoringRequest {
    pub device_id: Option<String>,
    pub phone: Option<Phone>,
    pub route: Route,
    pub current: Option<Current>,
    pub usb_headphones: bool,
    pub most_frames: f64,
    pub output_correction_frames: Option<f64>,
    pub lost: Lost,
    pub changed: Changed,
}

#[derive(Clone, Debug, PartialEq)]
pub enum OpenedMonitoring {
    Heard {
        granted: GrantedInput,
        latency_frames: f64,
    },
    Muted(Refusal),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MonitoringState {
    pub latency_frames: Option<f64>,
    pub muted: Option<Refusal>,
    pub reopenings: u32,
    pub coupling: Option<Coupling>,
    pub counts: MonitorCounts,
    #[cfg(feature = "measure")]
    pub levels: VoiceLevels,
    #[cfg(feature = "measure")]
    pub silences: u32,
    #[cfg(feature = "measure")]
    pub longest_silence: Duration,
}

#[cfg(feature = "measure")]
#[derive(Clone, Default)]
struct Simulated {
    route: Arc<Mutex<Option<OutputKind>>>,
    most_frames: Arc<Mutex<Option<f64>>>,
    stall: Arc<Mutex<Option<u64>>>,
}

#[derive(Default)]
struct Cover {
    since: Option<Instant>,
    until: Option<Instant>,
}

impl Cover {
    fn change(&mut self, covered: bool) {
        let now = Instant::now();
        if !covered {
            self.until.get_or_insert(now);
            return;
        }
        if !self.holds(now, UNCOVERED) {
            self.since = Some(now);
        }
        self.until = None;
    }

    fn holds(&self, at: Instant, after: Duration) -> bool {
        self.since.is_some_and(|since| since <= at)
            && self.until.is_none_or(|until| at < until + after)
    }
}

struct Asked {
    level: AtomicU32,
    wet: AtomicU32,
    left: AtomicBool,
    cover: Mutex<Cover>,
}

impl Asked {
    fn new() -> Self {
        Self {
            level: AtomicU32::new(1.0_f32.to_bits()),
            wet: AtomicU32::new(0.0_f32.to_bits()),
            left: AtomicBool::new(false),
            cover: Mutex::default(),
        }
    }

    fn level(&self) -> f32 {
        f32::from_bits(self.level.load(Ordering::Acquire))
    }

    fn rise(&self) -> f32 {
        1.0 + f32::from_bits(self.wet.load(Ordering::Acquire))
    }

    fn reach(&self) -> f32 {
        self.level() * self.rise()
    }
}

pub struct Monitoring {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    sounding: Sounding,
    asked: Arc<Asked>,
    state: Arc<Mutex<MonitoringState>>,
    worker: Worker,
    #[cfg(feature = "measure")]
    simulated: Simulated,
}

impl Monitoring {
    pub(crate) fn new(data: Arc<Mutex<Data>>, shared: Arc<Shared>, sounding: Sounding) -> Self {
        Self {
            data,
            shared,
            sounding,
            asked: Arc::new(Asked::new()),
            state: Arc::default(),
            worker: Worker::default(),
            #[cfg(feature = "measure")]
            simulated: Simulated::default(),
        }
    }

    #[cfg(feature = "measure")]
    pub fn simulate_route(&self, kind: Option<OutputKind>) -> Result<(), String> {
        *self.simulated.route.lock().map_err(|_| POISONED)? = kind;
        Ok(())
    }

    #[cfg(feature = "measure")]
    pub fn limit_delay(&self, most_frames: Option<f64>) -> Result<(), String> {
        *self.simulated.most_frames.lock().map_err(|_| POISONED)? = most_frames;
        Ok(())
    }

    #[cfg(feature = "measure")]
    pub fn stall_input(&self, lag_frames: u64) -> Result<(), String> {
        if !self.shared.monitoring.load(Ordering::Acquire) {
            return Err(UNHEARD.to_owned());
        }
        *self.simulated.stall.lock().map_err(|_| POISONED)? = Some(lag_frames);
        Ok(())
    }

    pub fn open<F: FastInput>(
        &self,
        request: MonitoringRequest,
    ) -> Result<OpenedMonitoring, Refusal> {
        let data = Arc::clone(&self.data);
        let shared = Arc::clone(&self.shared);
        let sounding = self.sounding.clone();
        let asked = Arc::clone(&self.asked);
        let state = Arc::clone(&self.state);
        #[cfg(feature = "measure")]
        let simulated = self.simulated.clone();
        self.worker
            .start((), "musetric-monitor", move |closing, report| {
                let thread = MonitorThread {
                    data,
                    gate: Arc::new(Gate::new(Arc::clone(&shared))),
                    shared,
                    sounding,
                    asked,
                    state,
                    closing,
                    report,
                    left: Cell::new(false),
                    #[cfg(feature = "measure")]
                    simulated,
                };
                thread.run::<F>(request);
            })
            .map_err(Refusal::Failed)?
    }

    pub fn close(&self) -> Result<(), String> {
        self.worker.stop()
    }

    pub fn leave_app(&self, left: bool) {
        self.asked.left.store(left, Ordering::Release);
    }

    pub fn cover_app(&self, covered: bool) {
        let mut cover = self
            .asked
            .cover
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        cover.change(covered);
    }

    pub fn set_level(&self, level: f32) -> Result<(), String> {
        if !(0.0..=MOST_LEVEL).contains(&level) {
            return Err(format!("a level of {level} is outside 0 to {MOST_LEVEL}"));
        }
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor_level(level)
            .map_err(|refused| refused.to_string())?;
        self.asked.level.store(level.to_bits(), Ordering::Release);
        Ok(())
    }

    pub fn set_reverb(&self, kind: ReverbKind, level: f32) -> Result<(), String> {
        let reverb = Choice {
            kind,
            level: Level::new(level).map_err(|error| error.to_string())?,
        };
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor_reverb(reverb)
            .map_err(|refused| refused.to_string())?;
        let wet = level * kind.loudest_wet();
        self.asked.wet.store(wet.to_bits(), Ordering::Release);
        Ok(())
    }

    pub fn state(&self) -> Result<MonitoringState, String> {
        self.state
            .lock()
            .map(|state| state.clone())
            .map_err(|_| POISONED.to_owned())
    }

    #[cfg(feature = "measure")]
    pub fn take_levels(&self) -> Result<VoiceLevels, String> {
        self.state
            .lock()
            .map(|mut state| std::mem::take(&mut state.levels))
            .map_err(|_| POISONED.to_owned())
    }
}

struct Voice<F> {
    input: F,
    mode: InputMode,
    failure: Failure,
    watch: MonitorWatch,
    cushion_frames: usize,
    untimed_age_frames: Option<f64>,
    #[cfg(feature = "measure")]
    stall: stall::Stall,
}

impl<F: FastInput> Voice<F> {
    fn is_behind(&self, call_frames: i64) -> bool {
        let bursts = BEHIND_BURSTS * i64::from(self.input.granted().burst_frames);
        self.behind_frames() > call_frames + bursts
    }

    fn is_flowing(&self) -> bool {
        self.watch.counts().played_frames > 0
    }

    fn latency_frames(&self) -> Option<f64> {
        let known = self.untimed_age_frames.filter(|_| self.is_flowing());
        self.input.latency_frames().or(known)
    }

    #[cfg(not(feature = "measure"))]
    fn behind_frames(&self) -> i64 {
        self.input.behind_frames()
    }

    #[cfg(feature = "measure")]
    fn behind_frames(&self) -> i64 {
        self.input
            .behind_frames()
            .saturating_add(self.stall.held_frames())
    }
}

struct Ask {
    device_id: Option<String>,
    phone: Option<Phone>,
    route: Route,
    current: Option<Current>,
    usb_headphones: bool,
    most_frames: f64,
    output_correction_frames: Option<f64>,
    changed: Changed,
    #[cfg(feature = "measure")]
    simulated_route: Arc<Mutex<Option<OutputKind>>>,
    #[cfg(feature = "measure")]
    simulated_limit: Arc<Mutex<Option<f64>>>,
}

impl Ask {
    fn most_frames(&self) -> f64 {
        #[cfg(feature = "measure")]
        if let Some(most) = self.simulated_limit.lock().ok().and_then(|held| *held) {
            return most;
        }
        self.most_frames
    }
}

struct Began<F> {
    voice: Voice<F>,
    kind: OutputKind,
    latency_frames: f64,
    probed: Option<Probed>,
    verdict: Result<(), Refusal>,
}

#[derive(Clone)]
struct Probed {
    opening: u64,
    coupling: Coupling,
    evidence: Evidence,
    since: Instant,
    reach: f32,
    at: Instant,
    unsure: u32,
}

impl Probed {
    fn evidence(&self) -> Option<(Evidence, Instant)> {
        let counts = self.unsure > 0 && self.since.elapsed() < MOST_EVIDENCE_AGE;
        counts.then(|| (self.evidence.clone(), self.since))
    }

    fn pause(&self) -> Duration {
        match self.unsure {
            0 => PROBE_PAUSE,
            times => MOST_NOISE_PAUSE.min(NOISE_PAUSE * 2_u32.saturating_pow(times - 1)),
        }
    }
}

struct Followed {
    started: Option<Started>,
    judged: Option<(u64, Result<OutputKind, Refusal>)>,
    probed: Option<Probed>,
    written: f64,
    moved_at: Instant,
    behind_since: Option<Instant>,
    played: u64,
    reopened: VecDeque<Instant>,
    heard: bool,
    #[cfg(feature = "measure")]
    silence: Silence,
}

#[cfg(feature = "measure")]
#[derive(Default)]
struct Silence {
    played: u64,
    sounded_at: Option<Instant>,
    since: Option<Instant>,
}

#[cfg(feature = "measure")]
impl Silence {
    fn hear(&mut self, played: u64, heard: bool, state: &mut MonitoringState) {
        let now = Instant::now();
        let sounding = heard && played > self.played;
        self.played = played;
        if !sounding {
            if self.since.is_none() {
                self.since = self.sounded_at;
            }
            return;
        }
        if let Some(since) = self.since.take() {
            state.silences += 1;
            state.longest_silence = state.longest_silence.max(now.duration_since(since));
        }
        self.sounded_at = Some(now);
    }

    fn break_off(&mut self) {
        if self.since.is_none() {
            self.since = self.sounded_at;
        }
        self.played = 0;
    }
}

impl Followed {
    fn muted_by_output(&self) -> Option<Started> {
        match (&self.judged, &self.started) {
            (Some((_, Err(_))), Some(now)) => Some(now.clone()),
            _ => None,
        }
    }

    fn reopens_too_often(&mut self) -> bool {
        let now = Instant::now();
        self.reopened
            .retain(|at| now.duration_since(*at) < REOPENINGS_WINDOW);
        self.reopened.push_back(now);
        self.reopened.len() > MOST_REOPENINGS
    }
}

enum Parted {
    Ended(Option<String>),
    Muted(Option<Started>),
}

struct MonitorThread {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    sounding: Sounding,
    asked: Arc<Asked>,
    state: Arc<Mutex<MonitoringState>>,
    gate: Arc<Gate>,
    closing: Arc<AtomicBool>,
    report: Report<Result<OpenedMonitoring, Refusal>>,
    left: Cell<bool>,
    #[cfg(feature = "measure")]
    simulated: Simulated,
}

struct Ending<'thread> {
    monitor: &'thread MonitorThread,
    lost: Option<Lost>,
}

impl Ending<'_> {
    fn tell(&mut self, reason: &str) {
        if let Some(lost) = self.lost.take() {
            lost(reason);
        }
    }
}

impl Drop for Ending<'_> {
    fn drop(&mut self) {
        let monitor = self.monitor;
        monitor.gate.close();
        if thread::panicking() {
            let mut data = monitor.data.lock().unwrap_or_else(PoisonError::into_inner);
            data.control.set_monitor(None).ok();
            drop(data);
            self.tell(BROKEN);
        }
        monitor.shared.monitoring.store(false, Ordering::Release);
        monitor.shared.voice_waits.store(false, Ordering::Release);
    }
}

impl MonitorThread {
    fn run<F: FastInput>(self, request: MonitoringRequest) {
        self.note(|state| *state = MonitoringState::default());
        let MonitoringRequest {
            device_id,
            phone,
            route,
            current,
            usb_headphones,
            most_frames,
            output_correction_frames,
            lost,
            changed,
        } = request;
        let mut ending = Ending {
            monitor: &self,
            lost: Some(lost),
        };
        let ask = Ask {
            device_id,
            phone,
            route,
            current,
            usb_headphones,
            most_frames,
            output_correction_frames,
            changed,
            #[cfg(feature = "measure")]
            simulated_route: Arc::clone(&self.simulated.route),
            #[cfg(feature = "measure")]
            simulated_limit: Arc::clone(&self.simulated.most_frames),
        };
        self.shared.voice_waits.store(true, Ordering::Release);
        self.shared.monitoring.store(true, Ordering::Release);
        let mut answered = false;
        let ended = loop {
            let awaited = F::await_output(ask.device_id.as_deref(), ask.usb_headphones);
            let reason = self.hear::<F>(&ask, &mut answered);
            let refused_at = F::refused_at();
            drop(awaited);
            if self.left.get() {
                self.tell_opened(&ask, OpenedMonitoring::Muted(Refusal::Left), answered);
                answered = true;
            } else if reason.is_some()
                && refused_at.is_some_and(|at| self.covers(at, Duration::ZERO))
            {
                log::info!(
                    "the microphone was refused under a cover, the voice waits for the front"
                );
            } else {
                break reason;
            }
            if !self.wait_front(&ask) {
                break None;
            }
        };
        if let Some(reason) = ended {
            ending.tell(&reason);
        }
    }

    fn wait_front(&self, ask: &Ask) -> bool {
        self.shared.voice_waits.store(true, Ordering::Release);
        let mut asks_at = Instant::now();
        while !self.is_closing() {
            let left = self.asked.left.load(Ordering::Acquire);
            if !left && !self.covers(Instant::now(), Duration::ZERO) {
                break;
            }
            if left {
                self.tell_heard(ask, None, Some(Refusal::Left));
            } else if Instant::now() >= asks_at {
                self.waits_for_headphones(ask);
                asks_at = Instant::now() + ROUTE_PERIOD;
            }
            thread::park_timeout(PERIOD);
        }
        self.left.set(false);
        !self.is_closing()
    }

    fn hear<F: FastInput>(&self, ask: &Ask, answered: &mut bool) -> Option<String> {
        if !*answered && let Some(kind) = silent_route(ask) {
            self.tell_opened(ask, OpenedMonitoring::Muted(Refusal::Output(kind)), false);
            *answered = true;
        }
        let mut started = if *answered {
            self.wait_new_output(None, ask, true)?
        } else {
            match self.wait_output() {
                Ok(found) => found,
                Err(_) if self.left.get() => return None,
                Err(reason) => {
                    self.report.send(Ok(Err(Refusal::Failed(reason)))).ok();
                    return None;
                }
            }
        };
        loop {
            let mut before = Some(started.clone());
            let muted = match self.begin::<F>(ask, &started) {
                Ok(began) => {
                    let opened = match &began.verdict {
                        Ok(()) => OpenedMonitoring::Heard {
                            granted: began.voice.input.granted().clone(),
                            latency_frames: began.latency_frames,
                        },
                        Err(refusal) => OpenedMonitoring::Muted(refusal.clone()),
                    };
                    self.tell_opened(ask, opened, *answered);
                    *answered = true;
                    match self.follow(began, ask, started) {
                        Parted::Ended(reason) => return reason,
                        Parted::Muted(last) => before = last,
                    }
                    true
                }
                Err(_) if self.left.get() || (*answered && self.stops()) => return None,
                Err(Refusal::Failed(reason)) if *answered => return Some(reason),
                Err(refusal) if *answered && refusal.is_of_delay() && self.has_left(&started) => {
                    false
                }
                Err(refusal) if *answered => {
                    let muted = refusal.waits_for_output();
                    self.tell_heard(ask, None, Some(refusal));
                    muted
                }
                Err(refusal) if refusal.waits_for_output() => {
                    self.note(|state| state.muted = Some(refusal.clone()));
                    self.report
                        .send(Ok(Ok(OpenedMonitoring::Muted(refusal))))
                        .ok();
                    *answered = true;
                    true
                }
                Err(refusal) => {
                    self.report.send(Ok(Err(refusal))).ok();
                    return None;
                }
            };
            started = self.wait_new_output(before.as_ref(), ask, muted)?;
        }
    }

    fn tell_opened(&self, ask: &Ask, opened: OpenedMonitoring, answered: bool) {
        match opened {
            OpenedMonitoring::Heard { latency_frames, .. } if answered => {
                self.tell_heard(ask, Some(latency_frames), None);
            }
            OpenedMonitoring::Muted(refusal) if answered => {
                self.tell_heard(ask, None, Some(refusal));
            }
            OpenedMonitoring::Muted(refusal) => {
                self.note(|state| state.muted = Some(refusal.clone()));
                self.report
                    .send(Ok(Ok(OpenedMonitoring::Muted(refusal))))
                    .ok();
            }
            OpenedMonitoring::Heard { .. } => {
                self.report.send(Ok(Ok(opened))).ok();
            }
        }
    }

    fn waits_for_headphones(&self, ask: &Ask) -> bool {
        let silent = silent_route(ask);
        if let Some(kind) = silent {
            self.tell_heard(ask, None, Some(Refusal::Output(kind)));
        }
        silent.is_some()
    }

    fn wait_new_output(&self, before: Option<&Started>, ask: &Ask, muted: bool) -> Option<Started> {
        let mut waits = muted;
        let mut asks_at = Instant::now();
        let found = loop {
            let covered = self.rests_covered(UNCOVERED);
            if (waits || covered) && Instant::now() >= asks_at {
                waits = self.waits_for_headphones(ask);
                asks_at = Instant::now() + ROUTE_PERIOD;
            }
            self.shared
                .voice_waits
                .store(waits || covered, Ordering::Release);
            thread::park_timeout(PERIOD);
            if self.stops() {
                break None;
            }
            if !covered
                && let Some(now) = self.started()
                && Some(&now) != before
                && self.clock().is_some()
            {
                break Some(now);
            }
        };
        if found.is_some() {
            self.shared.voice_waits.store(false, Ordering::Release);
        }
        found
    }

    fn is_closing(&self) -> bool {
        self.closing.load(Ordering::Acquire) || self.shared.quit.load(Ordering::Acquire)
    }

    fn stops(&self) -> bool {
        if self.asked.left.load(Ordering::Acquire) {
            self.left.set(true);
        }
        self.left.get() || self.is_closing()
    }

    fn covers(&self, at: Instant, after: Duration) -> bool {
        self.asked
            .cover
            .lock()
            .is_ok_and(|cover| cover.holds(at, after))
    }

    fn rests_covered(&self, after: Duration) -> bool {
        self.covers(Instant::now(), after)
            && !self.shared.listening.load(Ordering::Acquire)
            && !self.sounding.plays()
    }

    fn started(&self) -> Option<Started> {
        self.shared
            .started
            .lock()
            .ok()
            .and_then(|held| held.clone())
    }

    fn has_left(&self, output: &Started) -> bool {
        self.started().as_ref() != Some(output)
    }

    fn clock(&self) -> Option<Clock> {
        self.shared.clock()
    }

    fn underruns(&self) -> i32 {
        self.clock().map_or(0, |clock| clock.xruns)
    }

    fn call_frames(&self) -> i64 {
        self.clock()
            .map_or(0, |clock| i64::from(clock.burst_frames))
    }

    fn note(&self, change: impl FnOnce(&mut MonitoringState)) {
        if let Ok(mut state) = self.state.lock() {
            change(&mut state);
        }
    }

    fn wait_output(&self) -> Result<Started, String> {
        let mut began = Instant::now();
        let mut covered = true;
        while !self.stops() {
            if let Some(started) = self.started()
                && self.clock().is_some()
            {
                self.shared.voice_waits.store(false, Ordering::Release);
                return Ok(started);
            }
            covered = covered && self.rests_covered(UNCOVERED);
            self.shared.voice_waits.store(covered, Ordering::Release);
            if covered {
                began = Instant::now();
            }
            if began.elapsed() >= PATIENCE {
                return Err(SILENT.to_owned());
            }
            thread::park_timeout(PERIOD);
        }
        Err(CLOSED.to_owned())
    }

    fn written(&self) -> f64 {
        self.clock()
            .map_or(f64::NEG_INFINITY, |clock| clock.written)
    }

    fn wait_running(&self) -> Result<(), String> {
        let began = Instant::now();
        let before = self.written();
        while self.written() <= before {
            if began.elapsed() >= PATIENCE {
                return Err(SILENT.to_owned());
            }
            self.wait(PERIOD)?;
        }
        Ok(())
    }

    fn wait(&self, time: Duration) -> Result<(), String> {
        let began = Instant::now();
        while began.elapsed() < time {
            if self.stops() {
                return Err(CLOSED.to_owned());
            }
            thread::park_timeout(PERIOD.min(time.saturating_sub(began.elapsed())));
        }
        Ok(())
    }

    fn begin<F: FastInput>(&self, ask: &Ask, started: &Started) -> Result<Began<F>, Refusal> {
        let kind = route_of(ask, started)?;
        let mut voice = self.open_timed::<F>(ask).map_err(Refusal::Failed)?;
        let latency_frames = match self.settled_latency_of(&voice, ask, started) {
            Ok(found) => found,
            Err(reason) => {
                self.take_back(voice);
                return Err(reason);
            }
        };
        let (probed, verdict) = if kind.is_probed() {
            match self.probed_for(&mut voice, started.opening, None) {
                Ok(found) => {
                    let verdict = self.loop_of(&found);
                    (Some(found), verdict)
                }
                Err(Refusal::Take) => (None, Err(Refusal::Take)),
                Err(reason) => {
                    self.take_back(voice);
                    return Err(reason);
                }
            }
        } else {
            (None, Ok(()))
        };
        if verdict.is_ok() {
            self.gate.open_for(started.opening);
        }
        self.note(|state| state.latency_frames = Some(latency_frames));
        Ok(Began {
            voice,
            kind,
            latency_frames,
            probed,
            verdict,
        })
    }

    fn probe<F: FastInput>(
        &self,
        voice: &mut Voice<F>,
        evidence: &mut Evidence,
    ) -> Result<(Coupling, f32), Refusal> {
        self.gate.close();
        let reach = self.asked.reach();
        let mut probe = Probe::FIRST;
        let coupling = loop {
            let played = probe.sound(SAMPLE_RATE);
            let caught = self.hear_loop(voice, &played)?;
            let echo = Echo {
                played: &played,
                heard: &caught,
                sample_rate: SAMPLE_RATE,
            };
            let heard = evidence
                .hear(&echo, reach)
                .map_err(|error| Refusal::Failed(error.to_string()))?;
            match probe.next(&heard, reach) {
                Some(next) => probe = next,
                None => break heard.gathered,
            }
        };
        self.note(|state| state.coupling = Some(coupling));
        Ok((coupling, reach))
    }

    fn hear_loop<F: FastInput>(
        &self,
        voice: &mut Voice<F>,
        played: &[f32],
    ) -> Result<Vec<f32>, Refusal> {
        for _ in 0..PROBE_TRIES {
            voice.watch.listen(true);
            let heard = self.hear_probe(voice, played);
            voice.watch.listen(false);
            if let Some(whole) = heard? {
                return Ok(whole);
            }
        }
        Err(Refusal::Failed(INTERRUPTED.to_owned()))
    }

    fn hear_probe<F: FastInput>(
        &self,
        voice: &mut Voice<F>,
        played: &[f32],
    ) -> Result<Option<Vec<f32>>, Refusal> {
        let underruns = self.underruns();
        voice.watch.take_listened(|_| {});
        if voice.watch.probe(played) < played.len() {
            return Err(Refusal::Failed(UNPROBED.to_owned()));
        }
        let mut heard = Vec::with_capacity(played.len() + 2 * MOST_DELAY_FRAMES);
        let mut lost_frames = 0;
        let mut stood = Instant::now();
        let mut played_at = None;
        loop {
            self.wait(PERIOD).map_err(Refusal::Failed)?;
            if voice.watch.is_probe_cut() {
                return Err(Refusal::Take);
            }
            let before = heard.len();
            lost_frames += voice
                .watch
                .take_listened(|samples| heard.extend_from_slice(samples));
            if heard.len() > before {
                stood = Instant::now();
            }
            if played_at.is_none() && !voice.watch.probes() {
                played_at = Some(heard.len());
            }
            if played_at.is_some_and(|at| heard.len() >= at + MOST_DELAY_FRAMES) {
                let whole = lost_frames == 0 && self.underruns() == underruns;
                return Ok(whole.then_some(heard));
            }
            if stood.elapsed() >= PROBE_PATIENCE {
                return Err(Refusal::Failed(UNPROBED.to_owned()));
            }
        }
    }

    fn loop_of(&self, probed: &Probed) -> Result<(), Refusal> {
        let coupling = probed.coupling;
        let most_level = coupling.most_reach() / self.asked.rise();
        match coupling.verdict(self.asked.reach()) {
            Verdict::Safe => Ok(()),
            Verdict::Unsure => Err(Refusal::Noise { most_level }),
            Verdict::Loop => Err(Refusal::Feedback {
                coupling_db: feedback::decibels(coupling.bound),
                most_level,
            }),
        }
    }

    fn probed_for<F: FastInput>(
        &self,
        voice: &mut Voice<F>,
        opening: u64,
        known: Option<Probed>,
    ) -> Result<Probed, Refusal> {
        let held = known.filter(|probed| probed.opening == opening);
        if let Some(probed) = held.as_ref()
            && !self.probes_again(probed)
        {
            return Ok(probed.clone());
        }
        let (mut evidence, since) = held
            .as_ref()
            .and_then(Probed::evidence)
            .unwrap_or_else(|| (Evidence::default(), Instant::now()));
        let unsure = held.as_ref().map_or(0, |probed| probed.unsure);
        let found = if voice.watch.is_taking() {
            Err(Refusal::Take)
        } else {
            self.probe(voice, &mut evidence)
        };
        match (found, held) {
            (Ok((coupling, reach)), _) => Ok(Probed {
                opening,
                coupling,
                evidence,
                since,
                reach,
                at: Instant::now(),
                unsure: match coupling.verdict(reach) {
                    Verdict::Unsure => unsure + 1,
                    Verdict::Safe | Verdict::Loop => 0,
                },
            }),
            (Err(Refusal::Take), Some(probed)) => Ok(probed),
            (Err(_), Some(probed)) => Ok(Probed {
                at: Instant::now(),
                unsure: probed.unsure + 1,
                ..probed
            }),
            (Err(reason), None) => Err(reason),
        }
    }

    fn probes_again(&self, probed: &Probed) -> bool {
        let reach = self.asked.reach();
        let asks = match probed.coupling.verdict(reach) {
            Verdict::Safe => false,
            Verdict::Loop => reach > probed.reach,
            Verdict::Unsure => true,
        };
        asks && probed.at.elapsed() >= probed.pause()
    }

    fn open_timed<F: FastInput>(&self, ask: &Ask) -> Result<Voice<F>, String> {
        let fast = self.open_settled::<F>(ask, InputMode::LowLatency)?;
        if fast.latency_frames().is_some() {
            return Ok(fast);
        }
        self.take_back(fast);
        self.open_settled::<F>(ask, InputMode::Timed)
    }

    fn open_settled<F: FastInput>(&self, ask: &Ask, mode: InputMode) -> Result<Voice<F>, String> {
        let mut passed = Vec::new();
        for _ in 0..TRIES {
            self.wait_running()?;
            let voice = self.open_voice::<F>(ask, mode)?;
            let settled = match self.settle(&voice) {
                Ok(settled) => settled,
                Err(reason) => {
                    self.take_back(voice);
                    return Err(reason);
                }
            };
            if settled {
                return Ok(voice);
            }
            passed.push(format!(
                "{} stood {} frames behind",
                voice.input.granted().path,
                voice.behind_frames()
            ));
            self.take_back(voice);
        }
        Err(passed.join("; "))
    }

    fn settle<F: FastInput>(&self, voice: &Voice<F>) -> Result<bool, String> {
        let began = Instant::now();
        loop {
            let ahead = !voice.is_behind(self.call_frames());
            if began.elapsed() >= SETTLE {
                return Ok(ahead);
            }
            if ahead && voice.is_flowing() && voice.latency_frames().is_some() {
                return Ok(true);
            }
            self.wait(SETTLE_POLL)?;
        }
    }

    fn open_voice<F: FastInput>(&self, ask: &Ask, mode: InputMode) -> Result<Voice<F>, String> {
        let failure = Failure::of_this_thread();
        let (input, opened) = F::open(ask.device_id.as_deref(), mode, failure.clone())?;
        let granted = input.granted();
        if granted.sample_rate != SAMPLE_RATE {
            return Err(format!(
                "the microphone gives {} Hz, not the {SAMPLE_RATE} Hz of the output",
                granted.sample_rate
            ));
        }
        let phone = ask.phone.as_ref();
        let untimed = phone
            .filter(|_| mode == InputMode::LowLatency)
            .and_then(|known| known.untimed_input_of(granted));
        let burst = usize::try_from(granted.burst_frames)
            .ok()
            .filter(|frames| *frames > 0)
            .ok_or_else(|| format!("{} gives a burst of {}", granted.path, granted.burst_frames))?;
        let cushion_frames = burst * untimed.map_or(CUSHION_BURSTS, |known| known.cushion_bursts);
        let boxed: Box<dyn Reader> = Box::new(opened);
        #[cfg(feature = "measure")]
        let (reader, stall) = stall::stalled(boxed);
        #[cfg(not(feature = "measure"))]
        let reader = boxed;
        let (heard, watch) = monitor(MonitorOptions {
            reader,
            run: Run::first(granted.sample_rate),
            cushion_frames,
            gate: Some(Arc::clone(&self.gate)),
            curve: phone.and_then(|known| known.curve_of(granted)),
        })
        .map_err(|error| error.to_string())?;
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor(Some(heard))
            .map_err(|refused| refused.to_string())?;
        drop(data);
        Ok(Voice {
            input,
            mode,
            failure,
            watch,
            cushion_frames,
            untimed_age_frames: untimed.map(|known| known.age_frames),
            #[cfg(feature = "measure")]
            stall,
        })
    }

    fn settled_latency_of<F: FastInput>(
        &self,
        voice: &Voice<F>,
        ask: &Ask,
        started: &Started,
    ) -> Result<f64, Refusal> {
        let began = Instant::now();
        loop {
            let found = self.latency_of(voice, ask, started);
            let waits = matches!(found, Err(Refusal::Late { .. }))
                && began.elapsed() < LATE_PATIENCE
                && !self.has_left(started);
            if !waits {
                return found;
            }
            self.wait(PERIOD).map_err(Refusal::Failed)?;
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a cushion is a few bursts, far below the f64 mantissa"
    )]
    fn latency_of<F: FastInput>(
        &self,
        voice: &Voice<F>,
        ask: &Ask,
        started: &Started,
    ) -> Result<f64, Refusal> {
        let input = voice.latency_frames().ok_or(Refusal::Untimed)?;
        let clock = self.clock().ok_or(Refusal::Untimed)?;
        let beyond = ask
            .output_correction_frames
            .unwrap_or_else(|| f64::from(started.granted.untold_frames));
        let output = output_frames(&clock) + beyond;
        let found = input + voice.cushion_frames as f64 + output;
        let most_frames = ask.most_frames();
        if found > most_frames {
            return Err(Refusal::Late {
                latency_frames: found,
                most_frames,
            });
        }
        Ok(found)
    }

    fn follow<F: FastInput>(&self, began: Began<F>, ask: &Ask, started: Started) -> Parted {
        let Began {
            voice: first,
            kind,
            probed,
            verdict,
            ..
        } = began;
        let mut voice = first;
        let mut followed = Followed {
            judged: Some((started.opening, Ok(kind))),
            probed,
            started: Some(started),
            written: self.written(),
            moved_at: Instant::now(),
            behind_since: None,
            played: 0,
            reopened: VecDeque::with_capacity(MOST_REOPENINGS + 1),
            heard: verdict.is_ok(),
            #[cfg(feature = "measure")]
            silence: Silence::default(),
        };
        loop {
            thread::park_timeout(PERIOD);
            if self.stops() {
                self.take_back(voice);
                return Parted::Ended(None);
            }
            if self.rests_covered(Duration::ZERO) {
                self.take_back(voice);
                return Parted::Muted(None);
            }
            self.note(|state| {
                state.counts = voice.watch.counts();
                #[cfg(feature = "measure")]
                state.levels.join(voice.watch.take_levels());
                #[cfg(feature = "measure")]
                followed
                    .silence
                    .hear(state.counts.played_frames, followed.heard, state);
            });
            #[cfg(feature = "measure")]
            self.stall(&voice);
            self.follow_output(&mut voice, ask, &mut followed);
            if let Some(now) = followed.muted_by_output() {
                self.take_back(voice);
                return Parted::Muted(Some(now));
            }
            if !followed.heard || self.loops(&followed) {
                self.judge(&mut voice, ask, &mut followed);
            }
            if !self.needs_reopening(&voice, &mut followed) {
                continue;
            }
            self.gate.close();
            followed.heard = false;
            #[cfg(feature = "measure")]
            followed.silence.break_off();
            let mode = voice.mode;
            self.take_back(voice);
            if followed.reopens_too_often() {
                return Parted::Ended(Some(format!(
                    "the microphone had to be opened again more than {MOST_REOPENINGS} times in a minute"
                )));
            }
            self.note(|state| state.reopenings += 1);
            match self.open_settled::<F>(ask, mode) {
                Ok(next) => voice = next,
                Err(reason) => return Parted::Ended(Some(reason)),
            }
            followed.played = 0;
            self.judge(&mut voice, ask, &mut followed);
        }
    }

    #[cfg(feature = "measure")]
    fn stall<F: FastInput>(&self, voice: &Voice<F>) {
        let asked = self
            .simulated
            .stall
            .lock()
            .ok()
            .and_then(|mut asked| asked.take());
        if let Some(lag_frames) = asked {
            voice.stall.lag(lag_frames);
        }
    }

    fn needs_reopening<F: FastInput>(&self, voice: &Voice<F>, followed: &mut Followed) -> bool {
        if voice.failure.code().is_some() {
            return true;
        }
        let written = self.written();
        let moved = written > followed.written;
        followed.written = written;
        let played = voice.watch.counts().played_frames;
        let dry = moved && played == followed.played;
        if moved {
            followed.moved_at = Instant::now();
            followed.played = played;
        }
        let running = followed.moved_at.elapsed() < STANDSTILL;
        if !running || !voice.is_behind(self.call_frames()) {
            followed.behind_since = None;
            return false;
        }
        if dry {
            followed.behind_since = None;
            return true;
        }
        let since = *followed.behind_since.get_or_insert_with(Instant::now);
        if since.elapsed() < SETTLE {
            return false;
        }
        followed.behind_since = None;
        true
    }

    fn loops(&self, followed: &Followed) -> bool {
        followed
            .probed
            .as_ref()
            .is_some_and(|probed| self.loop_of(probed).is_err())
    }

    fn follow_output<F: FastInput>(
        &self,
        voice: &mut Voice<F>,
        ask: &Ask,
        followed: &mut Followed,
    ) {
        let started = self.started();
        if started == followed.started {
            return;
        }
        followed.started = started;
        self.judge(voice, ask, followed);
    }

    fn judge<F: FastInput>(&self, voice: &mut Voice<F>, ask: &Ask, followed: &mut Followed) {
        let Some(now) = followed.started.clone() else {
            return;
        };
        let routed = match followed.judged.take() {
            Some((opening, verdict)) if opening == now.opening => verdict,
            _ => route_of(ask, &now),
        };
        followed.judged = Some((now.opening, routed.clone()));
        let verdict = routed.and_then(|kind| {
            followed.probed = if kind.is_probed() {
                Some(self.probed_for(voice, now.opening, followed.probed.clone())?)
            } else {
                None
            };
            if let Some(probed) = &followed.probed {
                self.loop_of(probed)?;
            }
            self.settled_latency_of(voice, ask, &now)
        });
        followed.heard = verdict.is_ok();
        match verdict {
            Ok(latency_frames) => {
                self.gate.open_for(now.opening);
                self.tell_heard(ask, Some(latency_frames), None);
            }
            Err(refusal) => {
                self.gate.close();
                if self.stops() || (refusal.is_of_delay() && self.has_left(&now)) {
                    return;
                }
                if matches!(refusal, Refusal::Late { .. }) {
                    followed.judged = Some((now.opening, Err(refusal.clone())));
                }
                self.tell_heard(ask, None, Some(refusal));
            }
        }
    }

    fn tell_heard(&self, ask: &Ask, latency_frames: Option<f64>, muted: Option<Refusal>) {
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        let changed = match (&state.muted, &muted) {
            (None, None) => state.latency_frames != latency_frames,
            (Some(before), Some(now)) => !before.is_like(now),
            _ => true,
        };
        if let Some(found) = latency_frames {
            state.latency_frames = Some(found);
        }
        state.muted = muted;
        let news = changed.then(|| state.clone());
        drop(state);
        if let Some(told) = news {
            (ask.changed)(&told);
        }
    }

    fn take_back<F: FastInput>(&self, voice: Voice<F>) {
        worker::take_back(
            &self.data,
            || voice.watch.is_freed(),
            |data| data.control.set_monitor(None).is_ok(),
        );
        drop(voice);
    }
}

fn current_route(ask: &Ask) -> Option<OutputKind> {
    let current = ask.current.as_ref()?;
    #[cfg(feature = "measure")]
    if let Some(kind) = ask.simulated_route.lock().ok().and_then(|held| *held) {
        return Some(kind);
    }
    panic::catch_unwind(AssertUnwindSafe(current))
        .ok()
        .flatten()
}

fn silent_route(ask: &Ask) -> Option<OutputKind> {
    current_route(ask).filter(|kind| !kind.is_headphones(ask.usb_headphones))
}

fn route_of(ask: &Ask, started: &Started) -> Result<OutputKind, Refusal> {
    #[cfg(feature = "measure")]
    if let Some(kind) = ask.simulated_route.lock().ok().and_then(|held| *held) {
        return if kind.is_headphones(ask.usb_headphones) {
            Ok(kind)
        } else {
            Err(Refusal::Output(kind))
        };
    }
    let path = &started.granted.path;
    let device_id = started
        .granted
        .device_id
        .as_deref()
        .ok_or_else(|| Refusal::UnknownOutput(format!("{path} does not tell its device")))?;
    let asked = panic::catch_unwind(AssertUnwindSafe(|| (ask.route)(device_id))).map_err(|_| {
        Refusal::UnknownOutput(format!(
            "the kind of the output {device_id} could not be asked"
        ))
    })?;
    match asked {
        Some(kind) if kind.is_headphones(ask.usb_headphones) => Ok(kind),
        Some(kind) => Err(Refusal::Output(kind)),
        None => Err(Refusal::UnknownOutput(format!(
            "the output {device_id} is of no known kind"
        ))),
    }
}

fn milliseconds(frames: f64) -> f64 {
    frames * 1_000.0 / f64::from(SAMPLE_RATE)
}
