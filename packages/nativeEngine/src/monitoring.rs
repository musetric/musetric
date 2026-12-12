use std::{
    collections::VecDeque,
    fmt, mem,
    num::NonZeroI32,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

mod loudness;
#[cfg(feature = "measure")]
mod stall;

use musetric_dsp::reverb::Level;

use crate::{
    capture::{Reader, Run},
    input::{GrantedInput, Phone, output_frames},
    messenger::{Clock, Shared},
    monitor::{Gate, MonitorCounts, MonitorOptions, MonitorWatch, monitor},
    output::{Failure, SAMPLE_RATE, Started},
    pages::Data,
    worker::{self, Report, Worker},
};

#[cfg(feature = "measure")]
use crate::monitor::VoiceLevels;

pub use loudness::{Listening, VoiceLoudness};

const PERIOD: Duration = Duration::from_millis(20);
const MOST_LEVEL: f32 = 64.0;
const PATIENCE: Duration = Duration::from_secs(3);
const SETTLE: Duration = Duration::from_millis(150);
const SETTLE_POLL: Duration = Duration::from_millis(5);
const STANDSTILL: Duration = Duration::from_millis(100);
const TRIES: usize = 3;
const BEHIND_BURSTS: i64 = 4;
const MOST_REOPENINGS: usize = 10;
const REOPENINGS_WINDOW: Duration = Duration::from_secs(60);
const POISONED: &str = "the native engine's state is poisoned";
const CLOSED: &str = "monitoring was closed while it opened";
const BROKEN: &str = "the thread of monitoring failed";
const SILENT: &str = "the output does not play, and the voice has nowhere to go";
const UNHEARD: &str = "the voice is not heard, so there is nothing to measure";
const UNASKED: &str = "no measuring of the voice began";
const UNTIMED: &str =
    "the microphone or the output gives no timestamps, and the delay of the voice is unknown";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OutputKind {
    Speaker,
    Wired,
    Usb,
    Bluetooth,
    Hdmi,
    Other,
}

impl OutputKind {
    const fn is_headphones(self) -> bool {
        matches!(self, Self::Wired | Self::Usb)
    }

    const fn describe(self) -> &'static str {
        match self {
            Self::Speaker => "the speaker",
            Self::Wired => "wired headphones",
            Self::Usb => "a USB device",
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
    Failed(String),
}

impl Refusal {
    const fn waits_for_output(&self) -> bool {
        matches!(self, Self::Output(_) | Self::UnknownOutput(_))
    }

    fn is_like(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Output(mine), Self::Output(theirs)) => mine == theirs,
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

pub type Lost = Box<dyn FnOnce(&str) + Send>;

pub type Changed = Box<dyn Fn(&MonitoringState) + Send>;

pub struct MonitoringRequest {
    pub device_id: Option<String>,
    pub phone: Option<Phone>,
    pub route: Route,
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

pub struct Monitoring {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    state: Arc<Mutex<MonitoringState>>,
    listening: Arc<Mutex<Option<Listening>>>,
    worker: Worker,
    #[cfg(feature = "measure")]
    simulated: Simulated,
}

impl Monitoring {
    pub(crate) fn new(data: Arc<Mutex<Data>>, shared: Arc<Shared>) -> Self {
        Self {
            data,
            shared,
            state: Arc::default(),
            listening: Arc::default(),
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
        let state = Arc::clone(&self.state);
        let listening = Arc::clone(&self.listening);
        #[cfg(feature = "measure")]
        let simulated = self.simulated.clone();
        self.worker
            .start((), "musetric-monitor", move |closing, report| {
                let thread = MonitorThread {
                    data,
                    gate: Arc::new(Gate::new(Arc::clone(&shared))),
                    shared,
                    state,
                    listening,
                    closing,
                    report,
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

    pub fn set_level(&self, level: f32) -> Result<(), String> {
        if !(0.0..=MOST_LEVEL).contains(&level) {
            return Err(format!("a level of {level} is outside 0 to {MOST_LEVEL}"));
        }
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor_level(level)
            .map_err(|refused| refused.to_string())
    }

    pub fn set_reverb(&self, level: f32) -> Result<(), String> {
        let reverb = Level::new(level).map_err(|error| error.to_string())?;
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor_reverb(reverb)
            .map_err(|refused| refused.to_string())
    }

    pub fn start_listening(&self) -> Result<(), String> {
        if !self.shared.monitoring.load(Ordering::Acquire) {
            return Err(UNHEARD.to_owned());
        }
        let listening = Listening::new()?;
        *self.listening.lock().map_err(|_| POISONED)? = Some(listening);
        Ok(())
    }

    pub fn finish_listening(&self) -> Result<VoiceLoudness, String> {
        let listening = self.listening.lock().map_err(|_| POISONED)?.take();
        listening.ok_or(UNASKED)?.finish()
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
    #[cfg(feature = "measure")]
    stall: stall::Stall,
}

impl<F: FastInput> Voice<F> {
    fn is_behind(&self, call_frames: i64) -> bool {
        let bursts = BEHIND_BURSTS * i64::from(self.input.granted().burst_frames);
        self.behind_frames() > call_frames + bursts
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
    most_frames: f64,
    output_correction_frames: Option<f64>,
    changed: Changed,
    #[cfg(feature = "measure")]
    simulated_route: Arc<Mutex<Option<OutputKind>>>,
}

struct Followed {
    started: Option<Started>,
    routed: Option<(u64, Result<(), Refusal>)>,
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
    fn muted_by_route(&self) -> Option<Started> {
        match (&self.routed, &self.started) {
            (Some((_, Err(refusal))), Some(now)) if refusal.waits_for_output() => Some(now.clone()),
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
    Muted(Started),
}

struct MonitorThread {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    state: Arc<Mutex<MonitoringState>>,
    listening: Arc<Mutex<Option<Listening>>>,
    gate: Arc<Gate>,
    closing: Arc<AtomicBool>,
    report: Report<Result<OpenedMonitoring, Refusal>>,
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
    }
}

impl MonitorThread {
    fn run<F: FastInput>(self, request: MonitoringRequest) {
        self.note(|state| *state = MonitoringState::default());
        if let Ok(mut listening) = self.listening.lock() {
            *listening = None;
        }
        self.shared.monitoring.store(true, Ordering::Release);
        let MonitoringRequest {
            device_id,
            phone,
            route,
            most_frames,
            output_correction_frames,
            lost,
            changed,
        } = request;
        #[cfg(feature = "measure")]
        let simulated_limit = self
            .simulated
            .most_frames
            .lock()
            .ok()
            .and_then(|held| *held);
        let mut ending = Ending {
            monitor: &self,
            lost: Some(lost),
        };
        let ask = Ask {
            device_id,
            phone,
            route,
            #[cfg(feature = "measure")]
            most_frames: simulated_limit.unwrap_or(most_frames),
            #[cfg(not(feature = "measure"))]
            most_frames,
            output_correction_frames,
            changed,
            #[cfg(feature = "measure")]
            simulated_route: Arc::clone(&self.simulated.route),
        };
        if let Some(reason) = self.hear::<F>(&ask) {
            ending.tell(&reason);
        }
    }

    fn hear<F: FastInput>(&self, ask: &Ask) -> Option<String> {
        let mut started = match self.wait_output() {
            Ok(found) => found,
            Err(reason) => {
                self.report.send(Ok(Err(Refusal::Failed(reason)))).ok();
                return None;
            }
        };
        let mut answered = false;
        loop {
            match self.begin::<F>(ask, &started) {
                Ok((voice, latency_frames)) => {
                    let heard = OpenedMonitoring::Heard {
                        granted: voice.input.granted().clone(),
                        latency_frames,
                    };
                    self.tell_opened(ask, heard, answered);
                    answered = true;
                    match self.follow(voice, ask, started) {
                        Parted::Ended(reason) => return reason,
                        Parted::Muted(now) => started = now,
                    }
                }
                Err(_) if answered && self.is_closing() => return None,
                Err(Refusal::Failed(reason)) if answered => return Some(reason),
                Err(refusal) if answered => self.tell_heard(ask, None, Some(refusal)),
                Err(refusal) if refusal.waits_for_output() => {
                    self.note(|state| state.muted = Some(refusal.clone()));
                    self.report
                        .send(Ok(Ok(OpenedMonitoring::Muted(refusal))))
                        .ok();
                    answered = true;
                }
                Err(refusal) => {
                    self.report.send(Ok(Err(refusal))).ok();
                    return None;
                }
            }
            started = self.wait_new_output(&started)?;
        }
    }

    fn tell_opened(&self, ask: &Ask, opened: OpenedMonitoring, answered: bool) {
        match opened {
            OpenedMonitoring::Heard { latency_frames, .. } if answered => {
                self.tell_heard(ask, Some(latency_frames), None);
            }
            _ => {
                self.report.send(Ok(Ok(opened))).ok();
            }
        }
    }

    fn wait_new_output(&self, before: &Started) -> Option<Started> {
        loop {
            thread::park_timeout(PERIOD);
            if self.is_closing() {
                return None;
            }
            if let Some(now) = self.started()
                && now != *before
                && self.clock().is_some()
            {
                return Some(now);
            }
        }
    }

    fn is_closing(&self) -> bool {
        self.closing.load(Ordering::Acquire) || self.shared.quit.load(Ordering::Acquire)
    }

    fn started(&self) -> Option<Started> {
        self.shared
            .started
            .lock()
            .ok()
            .and_then(|held| held.clone())
    }

    fn clock(&self) -> Option<Clock> {
        self.shared.clock.lock().ok().and_then(|held| *held)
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
        let began = Instant::now();
        while !self.is_closing() {
            if let Some(started) = self.started()
                && self.clock().is_some()
            {
                return Ok(started);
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
            if self.is_closing() {
                return Err(CLOSED.to_owned());
            }
            thread::park_timeout(PERIOD.min(time.saturating_sub(began.elapsed())));
        }
        Ok(())
    }

    fn begin<F: FastInput>(
        &self,
        ask: &Ask,
        started: &Started,
    ) -> Result<(Voice<F>, f64), Refusal> {
        route_of(ask, started)?;
        let voice = self.open_timed::<F>(ask).map_err(Refusal::Failed)?;
        let latency_frames = match self.latency_of(&voice, ask) {
            Ok(found) => found,
            Err(reason) => {
                self.take_back(voice);
                return Err(reason);
            }
        };
        self.gate.open_for(started.opening);
        self.note(|state| state.latency_frames = Some(latency_frames));
        Ok((voice, latency_frames))
    }

    fn open_timed<F: FastInput>(&self, ask: &Ask) -> Result<Voice<F>, String> {
        let fast = self.open_settled::<F>(ask, InputMode::LowLatency)?;
        if fast.input.latency_frames().is_some() {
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
            let flowing = voice.watch.counts().played_frames > 0;
            if ahead && flowing && voice.input.latency_frames().is_some() {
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
        let cushion_frames = usize::try_from(granted.burst_frames)
            .ok()
            .filter(|frames| *frames > 0)
            .ok_or_else(|| format!("{} gives a burst of {}", granted.path, granted.burst_frames))?;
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
            curve: ask.phone.as_ref().and_then(|phone| phone.curve_of(granted)),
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
            #[cfg(feature = "measure")]
            stall,
        })
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a cushion is a few bursts, far below the f64 mantissa"
    )]
    fn latency_of<F: FastInput>(&self, voice: &Voice<F>, ask: &Ask) -> Result<f64, Refusal> {
        let input = voice.input.latency_frames().ok_or(Refusal::Untimed)?;
        let clock = self.clock().ok_or(Refusal::Untimed)?;
        let output = output_frames(&clock) + ask.output_correction_frames.unwrap_or(0.0);
        let found = input + voice.cushion_frames as f64 + output;
        if found > ask.most_frames {
            return Err(Refusal::Late {
                latency_frames: found,
                most_frames: ask.most_frames,
            });
        }
        Ok(found)
    }

    fn follow<F: FastInput>(&self, first: Voice<F>, ask: &Ask, started: Started) -> Parted {
        let mut voice = first;
        let mut followed = Followed {
            routed: Some((started.opening, Ok(()))),
            started: Some(started),
            written: self.written(),
            moved_at: Instant::now(),
            behind_since: None,
            played: 0,
            reopened: VecDeque::with_capacity(MOST_REOPENINGS + 1),
            heard: true,
            #[cfg(feature = "measure")]
            silence: Silence::default(),
        };
        loop {
            thread::park_timeout(PERIOD);
            self.listen(&mut voice.watch);
            if self.is_closing() {
                self.take_back(voice);
                return Parted::Ended(None);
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
            self.follow_output(&voice, ask, &mut followed);
            if let Some(now) = followed.muted_by_route() {
                self.take_back(voice);
                return Parted::Muted(now);
            }
            if !followed.heard {
                self.judge(&voice, ask, &mut followed);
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
            self.judge(&voice, ask, &mut followed);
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

    fn listen(&self, watch: &mut MonitorWatch) {
        let Ok(mut listening) = self.listening.lock() else {
            return;
        };
        if let Some(heard) = listening.as_mut() {
            watch.listen(true);
            let lost = watch.take_listened(|samples| heard.hear(samples));
            heard.lose(lost);
        } else {
            watch.listen(false);
            watch.take_listened(|_| {});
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

    fn follow_output<F: FastInput>(&self, voice: &Voice<F>, ask: &Ask, followed: &mut Followed) {
        let started = self.started();
        if started == followed.started {
            return;
        }
        followed.started = started;
        self.judge(voice, ask, followed);
    }

    fn judge<F: FastInput>(&self, voice: &Voice<F>, ask: &Ask, followed: &mut Followed) {
        let Some(now) = followed.started.as_ref() else {
            return;
        };
        let routed = match followed.routed.take() {
            Some((opening, verdict)) if opening == now.opening => verdict,
            _ => route_of(ask, now),
        };
        followed.routed = Some((now.opening, routed.clone()));
        let verdict = routed.and_then(|()| self.latency_of(voice, ask));
        followed.heard = verdict.is_ok();
        match verdict {
            Ok(latency_frames) => {
                self.gate.open_for(now.opening);
                self.tell_heard(ask, Some(latency_frames), None);
            }
            Err(refusal) => {
                self.gate.close();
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

fn route_of(ask: &Ask, started: &Started) -> Result<(), Refusal> {
    #[cfg(feature = "measure")]
    if let Some(kind) = ask.simulated_route.lock().ok().and_then(|held| *held) {
        return if kind.is_headphones() {
            Ok(())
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
        Some(kind) if kind.is_headphones() => Ok(()),
        Some(kind) => Err(Refusal::Output(kind)),
        None => Err(Refusal::UnknownOutput(format!(
            "the output {device_id} is of no known kind"
        ))),
    }
}

fn milliseconds(frames: f64) -> f64 {
    frames * 1_000.0 / f64::from(SAMPLE_RATE)
}
