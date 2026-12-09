use std::{
    collections::VecDeque,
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

use musetric_dsp::reverb::Level;

use crate::{
    capture::{Reader, Run},
    input::{GrantedInput, output_frames},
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
const MOST_LEVEL: f32 = 32.0;
const PATIENCE: Duration = Duration::from_secs(3);
const SETTLE: Duration = Duration::from_millis(150);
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

pub trait FastInput: Sized {
    type Reader: Reader + 'static;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, Self::Reader), String>;

    fn describe_failure(code: NonZeroI32) -> String;

    fn granted(&self) -> &GrantedInput;

    fn behind_frames(&self) -> i64;

    fn latency_frames(&self) -> Option<f64>;
}

pub type Route = Box<dyn Fn(&str) -> Option<OutputKind> + Send>;

pub type Lost = Box<dyn FnOnce(&str) + Send>;

pub struct MonitoringRequest {
    pub device_id: Option<String>,
    pub route: Route,
    pub most_frames: f64,
    pub lost: Lost,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OpenedMonitoring {
    pub granted: GrantedInput,
    pub latency_frames: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MonitoringState {
    pub latency_frames: Option<f64>,
    pub muted: Option<String>,
    pub reopenings: u32,
    pub counts: MonitorCounts,
    #[cfg(feature = "measure")]
    pub levels: VoiceLevels,
}

pub struct Monitoring {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    state: Arc<Mutex<MonitoringState>>,
    listening: Arc<Mutex<Option<Listening>>>,
    worker: Worker,
}

impl Monitoring {
    pub(crate) fn new(data: Arc<Mutex<Data>>, shared: Arc<Shared>) -> Self {
        Self {
            data,
            shared,
            state: Arc::default(),
            listening: Arc::default(),
            worker: Worker::default(),
        }
    }

    pub fn open<F: FastInput>(
        &self,
        request: MonitoringRequest,
    ) -> Result<OpenedMonitoring, String> {
        let data = Arc::clone(&self.data);
        let shared = Arc::clone(&self.shared);
        let state = Arc::clone(&self.state);
        let listening = Arc::clone(&self.listening);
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
                };
                thread.run::<F>(request);
            })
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
    failure: Failure,
    watch: MonitorWatch,
    cushion_frames: usize,
}

impl<F: FastInput> Voice<F> {
    fn is_behind(&self, call_frames: i64) -> bool {
        let bursts = BEHIND_BURSTS * i64::from(self.input.granted().burst_frames);
        self.input.behind_frames() > call_frames + bursts
    }
}

struct Ask {
    device_id: Option<String>,
    route: Route,
    most_frames: f64,
}

struct Followed {
    started: Option<Started>,
    routed: Option<(u64, Result<(), String>)>,
    written: f64,
    behind_since: Option<Instant>,
    reopened: VecDeque<Instant>,
    heard: bool,
}

impl Followed {
    fn reopens_too_often(&mut self) -> bool {
        let now = Instant::now();
        self.reopened
            .retain(|at| now.duration_since(*at) < REOPENINGS_WINDOW);
        self.reopened.push_back(now);
        self.reopened.len() > MOST_REOPENINGS
    }
}

struct MonitorThread {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    state: Arc<Mutex<MonitoringState>>,
    listening: Arc<Mutex<Option<Listening>>>,
    gate: Arc<Gate>,
    closing: Arc<AtomicBool>,
    report: Report<OpenedMonitoring>,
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
            route,
            most_frames,
            lost,
        } = request;
        let mut ending = Ending {
            monitor: &self,
            lost: Some(lost),
        };
        let ask = Ask {
            device_id,
            route,
            most_frames,
        };
        if let Some(reason) = self.hear::<F>(&ask) {
            ending.tell(&reason);
        }
    }

    fn hear<F: FastInput>(&self, ask: &Ask) -> Option<String> {
        let begun = self.begin::<F>(ask);
        let (voice, started) = match begun {
            Ok((voice, opened, started)) => {
                self.report.send(Ok(opened)).ok();
                (voice, started)
            }
            Err(reason) => {
                self.report.send(Err(reason)).ok();
                return None;
            }
        };
        self.follow(voice, ask, started)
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
    ) -> Result<(Voice<F>, OpenedMonitoring, Started), String> {
        let started = self.wait_output()?;
        route_of(ask, &started)?;
        let voice = self.open_settled::<F>(ask)?;
        let latency_frames = match self.latency_of(&voice, ask) {
            Ok(found) => found,
            Err(reason) => {
                self.take_back(voice);
                return Err(reason);
            }
        };
        self.gate.open_for(started.opening);
        self.note(|state| state.latency_frames = Some(latency_frames));
        let opened = OpenedMonitoring {
            granted: voice.input.granted().clone(),
            latency_frames,
        };
        Ok((voice, opened, started))
    }

    fn open_settled<F: FastInput>(&self, ask: &Ask) -> Result<Voice<F>, String> {
        let mut passed = Vec::new();
        for _ in 0..TRIES {
            self.wait_running()?;
            let voice = self.open_voice::<F>(ask)?;
            if let Err(reason) = self.wait(SETTLE) {
                self.take_back(voice);
                return Err(reason);
            }
            if !voice.is_behind(self.call_frames()) {
                return Ok(voice);
            }
            passed.push(format!(
                "{} stood {} frames behind",
                voice.input.granted().path,
                voice.input.behind_frames()
            ));
            self.take_back(voice);
        }
        Err(passed.join("; "))
    }

    fn open_voice<F: FastInput>(&self, ask: &Ask) -> Result<Voice<F>, String> {
        let failure = Failure::of_this_thread();
        let (input, reader) = F::open(ask.device_id.as_deref(), failure.clone())?;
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
        let (heard, watch) = monitor(MonitorOptions {
            reader: Box::new(reader),
            run: Run::first(granted.sample_rate),
            cushion_frames,
            gate: Some(Arc::clone(&self.gate)),
        })
        .map_err(|error| error.to_string())?;
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_monitor(Some(heard))
            .map_err(|refused| refused.to_string())?;
        drop(data);
        Ok(Voice {
            input,
            failure,
            watch,
            cushion_frames,
        })
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a cushion is a few bursts, far below the f64 mantissa"
    )]
    fn latency_of<F: FastInput>(&self, voice: &Voice<F>, ask: &Ask) -> Result<f64, String> {
        let input = voice.input.latency_frames().ok_or(UNTIMED)?;
        let clock = self.clock().ok_or(UNTIMED)?;
        let found = input + voice.cushion_frames as f64 + output_frames(&clock);
        if found > ask.most_frames {
            return Err(format!(
                "the voice would come {:.1} ms late, more than {:.1} ms",
                milliseconds(found),
                milliseconds(ask.most_frames)
            ));
        }
        Ok(found)
    }

    fn follow<F: FastInput>(&self, first: Voice<F>, ask: &Ask, started: Started) -> Option<String> {
        let mut voice = first;
        let mut followed = Followed {
            routed: Some((started.opening, Ok(()))),
            started: Some(started),
            written: self.written(),
            behind_since: None,
            reopened: VecDeque::with_capacity(MOST_REOPENINGS + 1),
            heard: true,
        };
        loop {
            thread::park_timeout(PERIOD);
            self.listen(&mut voice.watch);
            if self.is_closing() {
                self.take_back(voice);
                return None;
            }
            self.note(|state| {
                state.counts = voice.watch.counts();
                #[cfg(feature = "measure")]
                state.levels.join(voice.watch.take_levels());
            });
            self.follow_output(&voice, ask, &mut followed);
            if !followed.heard {
                self.judge(&voice, ask, &mut followed);
            }
            if !self.needs_reopening(&voice, &mut followed) {
                continue;
            }
            self.gate.close();
            followed.heard = false;
            self.take_back(voice);
            if followed.reopens_too_often() {
                return Some(format!(
                    "the microphone had to be opened again more than {MOST_REOPENINGS} times in a minute"
                ));
            }
            self.note(|state| state.reopenings += 1);
            match self.open_settled::<F>(ask) {
                Ok(next) => voice = next,
                Err(reason) => return Some(reason),
            }
            self.judge(&voice, ask, &mut followed);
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
        let running = written > followed.written;
        followed.written = written;
        if !running || !voice.is_behind(self.call_frames()) {
            followed.behind_since = None;
            return false;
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
                self.note(|state| {
                    state.latency_frames = Some(latency_frames);
                    state.muted = None;
                });
            }
            Err(reason) => {
                self.gate.close();
                self.note(|state| state.muted = Some(reason));
            }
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

fn route_of(ask: &Ask, started: &Started) -> Result<(), String> {
    let path = &started.granted.path;
    let device_id = started
        .granted
        .device_id
        .as_deref()
        .ok_or_else(|| format!("{path} does not tell its device"))?;
    let asked = panic::catch_unwind(AssertUnwindSafe(|| (ask.route)(device_id)))
        .map_err(|_| format!("the kind of the output {device_id} could not be asked"))?;
    match asked {
        Some(kind) if kind.is_headphones() => Ok(()),
        Some(kind) => Err(format!(
            "the song plays to {}, and the voice is heard only in wired or USB headphones",
            kind.describe()
        )),
        None => Err(format!("the output {device_id} is of no known kind")),
    }
}

fn milliseconds(frames: f64) -> f64 {
    frames * 1_000.0 / f64::from(SAMPLE_RATE)
}
