use std::{
    mem,
    num::NonZeroI32,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::microphone::MicrophoneCurve;

use crate::{
    calibration::ListenOrder,
    capture::{CaptureClock, CaptureOptions, Captured, Losses, Moment, Reader, Run, capture},
    messenger::{Clock, Shared},
    output::{Failure, SAMPLE_RATE},
    pages::Data,
    route::{DeviceChange, Route, RouteDevice},
    take::{Cut, END_LIMIT},
    worker::{self, Report, Worker},
};

pub const MICROPHONE_ACCESS_DENIED: &str = "microphone-access-denied";
const PERIOD: Duration = Duration::from_millis(20);
const PATIENCE: Duration = Duration::from_secs(3);
const RETURN_POLL: Duration = Duration::from_millis(5);
const ROUND_TRIP_MARGIN_FRAMES: f64 = 7_200.0;
const INPUT_LATENCY_FRAMES: f64 = 960.0;
const OUTRUN_TIME: Duration = Duration::from_millis(500);
const SPARE_FRAMES: f64 = 1_920.0;
const FRAMES_PER_NANO: f64 = SAMPLE_RATE as f64 / 1e9;
const UNTIMED_INPUTS: [(&str, UntimedInput); 1] = [(
    "MT2111",
    UntimedInput {
        age_frames: 120.0,
        cushion_bursts: 2,
    },
)];
const POISONED: &str = "the native engine's state is poisoned";
const CLOSED: &str = "the microphone was closed while it opened";
const OUTRUN: &str = "the output became slower than the round trip of the take";
const UNPLACED: &str = "the output gives no position, and a take would have no place in the song";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrantedInput {
    pub path: String,
    pub device_id: String,
    pub sample_rate: u32,
    pub burst_frames: i32,
    pub capacity_frames: i32,
}

pub trait Input: Sized {
    type Reader: Reader + 'static;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, Self::Reader), String>;

    fn describe_failure(code: NonZeroI32) -> String;

    #[must_use]
    fn change(&self, _code: NonZeroI32) -> DeviceChange {
        DeviceChange::Unknown
    }

    fn granted(&self) -> &GrantedInput;

    #[must_use]
    fn is_built_in(&self) -> bool {
        false
    }

    fn position(&self) -> Option<Captured>;

    fn overruns(&self) -> i32;
}

#[derive(Clone, Copy)]
pub(crate) struct UntimedInput {
    pub(crate) age_frames: f64,
    pub(crate) cushion_bursts: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Phone {
    pub model: String,
    pub built_in_ids: Vec<String>,
}

impl Phone {
    fn built_in(&self, granted: &GrantedInput) -> bool {
        self.built_in_ids.contains(&granted.device_id)
    }

    fn processed_as(&self, granted: &GrantedInput) -> Option<&str> {
        self.built_in(granted).then_some(self.model.as_str())
    }

    pub(crate) fn curve_of(&self, granted: &GrantedInput) -> Option<MicrophoneCurve> {
        self.built_in(granted)
            .then(|| MicrophoneCurve::new(&self.model))
    }

    pub(crate) fn untimed_input_of(&self, granted: &GrantedInput) -> Option<UntimedInput> {
        let model = self.processed_as(granted)?;
        UNTIMED_INPUTS
            .iter()
            .find(|(prefix, _)| model.starts_with(prefix))
            .map(|(_, known)| *known)
    }
}

pub struct InputRequest {
    pub number: u64,
    pub device_id: Option<String>,
    pub phone: Option<Phone>,
    pub moved: Box<dyn FnMut(f64) + Send>,
    pub lost: Box<dyn FnOnce(&str) + Send>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OpenedInput {
    pub granted: GrantedInput,
    pub latency_frames: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InputCounts {
    pub losses: Losses,
    pub overruns: i32,
}

pub struct Microphone {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    route: Route,
    counts: Arc<Mutex<InputCounts>>,
    worker: Worker<u64>,
    lost: Arc<Mutex<Option<String>>>,
}

impl Microphone {
    pub(crate) fn new(data: Arc<Mutex<Data>>, shared: Arc<Shared>, route: Route) -> Self {
        Self {
            data,
            shared,
            route,
            counts: Arc::default(),
            worker: Worker::default(),
            lost: Arc::default(),
        }
    }

    pub fn open<I: Input>(&self, request: InputRequest) -> Result<OpenedInput, String> {
        *self.lost.lock().map_err(|_| POISONED)? = None;
        let data = Arc::clone(&self.data);
        let shared = Arc::clone(&self.shared);
        let route = self.route.clone();
        let counts = Arc::clone(&self.counts);
        let lost = Arc::clone(&self.lost);
        self.worker
            .start(request.number, "musetric-input", move |closing, report| {
                let thread = InputThread {
                    data,
                    shared,
                    route,
                    counts,
                    closing,
                    lost,
                    report,
                };
                thread.run::<I>(request);
            })
    }

    pub fn close(&self, number: u64) -> Result<(), String> {
        self.worker.stop_numbered(number)
    }

    pub(crate) fn close_any(&self) -> Result<(), String> {
        self.worker.stop()
    }

    pub fn lose(&self, reason: &str) {
        if let Ok(mut lost) = self.lost.lock() {
            lost.get_or_insert_with(|| reason.to_owned());
        }
    }

    #[must_use]
    pub fn is_open(&self) -> bool {
        self.worker.is_running()
    }

    pub fn counts(&self) -> Result<InputCounts, String> {
        self.counts
            .lock()
            .map(|counts| *counts)
            .map_err(|_| POISONED.to_owned())
    }
}

struct Stood {
    run: Run,
    frame: f64,
    since: Instant,
}

#[derive(Default)]
struct Outrun {
    since: Option<Instant>,
    lasted: Duration,
}

impl Outrun {
    fn follow(&mut self, in_time: bool, at: Instant) {
        if in_time {
            *self = Self::default();
            return;
        }
        let since = *self.since.get_or_insert(at);
        self.lasted = at.duration_since(since);
    }

    fn is_long(&self) -> bool {
        self.lasted >= OUTRUN_TIME
    }
}

struct Listening<I> {
    input: I,
    failure: Failure,
    clock: CaptureClock,
    latency_frames: f64,
    moved: Option<Box<dyn FnMut(f64) + Send>>,
    stood: Stood,
    outrun: Outrun,
    opening: u64,
    is_cramped: bool,
}

impl<I: Input> Listening<I> {
    fn opened(&self) -> OpenedInput {
        OpenedInput {
            granted: self.input.granted().clone(),
            latency_frames: self.latency_frames,
        }
    }

    fn counts(&self) -> InputCounts {
        InputCounts {
            losses: self.clock.losses(),
            overruns: self.input.overruns(),
        }
    }

    fn follow(&mut self, heard: Option<Clock>) {
        let Some(captured) = self.input.position() else {
            return;
        };
        let Captured { run, moment } = captured;
        if run != self.stood.run || moment.frame > self.stood.frame {
            self.stood = Stood {
                run,
                frame: moment.frame,
                since: Instant::now(),
            };
        }
        if let Some(clock) = heard {
            let needed_frames = output_frames(&clock) + INPUT_LATENCY_FRAMES;
            let spare_frames = self.latency_frames - needed_frames;
            self.outrun.follow(spare_frames >= 0.0, Instant::now());
            if mem::replace(&mut self.opening, clock.opening) != clock.opening {
                self.is_cramped = spare_frames < SPARE_FRAMES;
            }
            self.clock.meet_opening(clock.opening);
            self.clock.follow(
                Moment {
                    frame: clock.frame,
                    nanos: clock.nanos,
                },
                captured,
            );
        }
    }

    fn loss(&self) -> Option<Loss> {
        if let Some(code) = self.failure.code() {
            return Some(Loss {
                cut: Cut::Microphone(I::describe_failure(code)),
                change: self.input.change(code),
            });
        }
        (self.stood.since.elapsed() >= PATIENCE)
            .then(|| Loss::unknown(Cut::Microphone(self.describe_silence())))
    }

    fn is_outrun(&self) -> bool {
        self.outrun.is_long()
    }

    fn is_ending(&self) -> bool {
        self.failure.code().is_some() && self.clock.is_sounding()
    }

    fn describe_silence(&self) -> String {
        format!(
            "{} gave no sound for {} s",
            self.input.granted().path,
            PATIENCE.as_secs()
        )
    }
}

struct Loss {
    cut: Cut,
    change: DeviceChange,
}

impl Loss {
    const fn unknown(cut: Cut) -> Self {
        Self {
            cut,
            change: DeviceChange::Unknown,
        }
    }

    const fn reason(&self) -> &str {
        match &self.cut {
            Cut::Microphone(reason) => reason.as_str(),
            _ => OUTRUN,
        }
    }
}

enum End {
    Closed,
    Lost(Loss),
}

struct InputThread {
    data: Arc<Mutex<Data>>,
    shared: Arc<Shared>,
    route: Route,
    counts: Arc<Mutex<InputCounts>>,
    closing: Arc<AtomicBool>,
    lost: Arc<Mutex<Option<String>>>,
    report: Report<OpenedInput>,
}

impl InputThread {
    fn run<I: Input>(self, request: InputRequest) {
        self.shared.listening.store(true, Ordering::Release);
        self.hear::<I>(request);
        self.shared.listening.store(false, Ordering::Release);
    }

    fn hear<I: Input>(&self, request: InputRequest) {
        let InputRequest {
            device_id,
            phone,
            moved,
            lost,
            ..
        } = request;
        let mut listening = match self.listen::<I>(device_id.as_deref(), phone.as_ref()) {
            Ok(found) => found,
            Err(reason) => {
                self.report.send(Err(reason)).ok();
                return;
            }
        };
        if let Err(loss) = self.wait_ready(&mut listening) {
            self.route.tell(RouteDevice::Microphone, loss.change);
            self.take_back(listening);
            self.report.send(Err(loss.reason().to_owned())).ok();
            return;
        }
        if let Ok(mut data) = self.data.lock() {
            data.control.pair_microphone();
        }
        self.report.send(Ok(listening.opened())).ok();
        listening.moved = Some(moved);
        let ended = self.follow(&mut listening);
        if let Some(loss) = &ended {
            self.route.tell(RouteDevice::Microphone, loss.change);
            self.cut(loss.cut.clone());
        }
        self.take_back(listening);
        if let Some(loss) = ended {
            lost(loss.reason());
        }
    }

    fn cut(&self, loss: Cut) {
        let (ended, told) = mpsc::channel();
        self.route.cut_take(loss, Some(ended)).ok();
        let began = Instant::now();
        while !self.is_closing() && began.elapsed() < END_LIMIT {
            if told.recv_timeout(PERIOD) == Err(RecvTimeoutError::Disconnected) {
                return;
            }
        }
    }

    fn is_closing(&self) -> bool {
        self.closing.load(Ordering::Acquire) || self.shared.quit.load(Ordering::Acquire)
    }

    fn lost_reason(&self) -> Option<String> {
        self.lost.lock().ok()?.clone()
    }

    fn heard(&self) -> Option<Clock> {
        self.shared.clock()
    }

    fn output_started(&self) -> bool {
        self.shared.started.lock().is_ok_and(|held| held.is_some())
    }

    fn listen<I: Input>(
        &self,
        device_id: Option<&str>,
        phone: Option<&Phone>,
    ) -> Result<Listening<I>, String> {
        let output = self.wait_output()?;
        let failure = Failure::of_this_thread();
        let (input, reader) = I::open(device_id, failure.clone())?;
        let latency_frames = round_trip(&output);
        let run = Run::first(input.granted().sample_rate);
        let model = phone.and_then(|known| known.processed_as(input.granted()));
        let order = ListenOrder::Microphone {
            phone: model.map(str::to_owned),
        };
        self.route.listening.send(order).ok();
        let (heard, clock) = capture(CaptureOptions {
            reader: Box::new(reader),
            run,
            latency_frames,
            phone: model.map(MicrophoneCurve::new),
            built_in: model.is_some() || input.is_built_in(),
        });
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        data.control
            .set_capture(Some(heard))
            .map_err(|refused| refused.to_string())?;
        drop(data);
        Ok(Listening {
            input,
            failure,
            clock,
            latency_frames,
            moved: None,
            stood: Stood {
                run,
                frame: f64::NEG_INFINITY,
                since: Instant::now(),
            },
            outrun: Outrun::default(),
            opening: output.opening,
            is_cramped: false,
        })
    }

    fn wait_output(&self) -> Result<Clock, String> {
        let began = Instant::now();
        while !self.is_closing() {
            if let Some(reason) = self.lost_reason() {
                return Err(reason);
            }
            if self.output_started()
                && let Some(clock) = self.heard()
            {
                return Ok(clock);
            }
            if began.elapsed() >= PATIENCE {
                return Err(UNPLACED.to_owned());
            }
            thread::park_timeout(PERIOD);
        }
        Err(CLOSED.to_owned())
    }

    fn step<I: Input>(&self, listening: &mut Listening<I>) -> Result<(), End> {
        thread::park_timeout(PERIOD);
        if self.is_closing() {
            return Err(End::Closed);
        }
        if let Some(reason) = self.lost_reason() {
            return Err(End::Lost(Loss::unknown(Cut::Microphone(reason))));
        }
        if let Some(reason) = listening.loss() {
            return Err(End::Lost(reason));
        }
        if listening.is_outrun() && !self.move_round_trip(listening) {
            return Err(End::Lost(Loss::unknown(Cut::Output)));
        }
        listening.follow(self.heard());
        if mem::take(&mut listening.is_cramped) {
            self.move_round_trip(listening);
        }
        if let Ok(mut counts) = self.counts.lock() {
            *counts = listening.counts();
        }
        Ok(())
    }

    fn move_round_trip<I: Input>(&self, listening: &mut Listening<I>) -> bool {
        let Some(output) = self.heard() else {
            return false;
        };
        let latency_frames = round_trip(&output);
        let Ok(mut data) = self.data.lock() else {
            return false;
        };
        if !data.control.move_round_trip(listening.moved.is_some()) {
            return false;
        }
        if let Some(moved) = &mut listening.moved {
            moved(latency_frames);
        }
        listening.clock.move_round_trip(latency_frames);
        drop(data);
        log::info!(
            "the output became slower, and the microphone hears {latency_frames} frames behind the song now"
        );
        listening.latency_frames = latency_frames;
        listening.outrun = Outrun::default();
        true
    }

    fn wait_ready<I: Input>(&self, listening: &mut Listening<I>) -> Result<(), Loss> {
        let began = Instant::now();
        while !listening.clock.is_ready() {
            if began.elapsed() >= PATIENCE {
                return Err(Loss::unknown(Cut::Microphone(listening.describe_silence())));
            }
            self.step(listening).map_err(|end| match end {
                End::Closed => Loss::unknown(Cut::Microphone(CLOSED.to_owned())),
                End::Lost(loss) => loss,
            })?;
        }
        Ok(())
    }

    fn follow<I: Input>(&self, listening: &mut Listening<I>) -> Option<Loss> {
        loop {
            match self.step(listening) {
                Ok(()) => {}
                Err(End::Closed) => return None,
                Err(End::Lost(loss)) => {
                    self.hear_out(listening, loss.change);
                    return Some(loss);
                }
            }
        }
    }

    fn hear_out<I: Input>(&self, listening: &Listening<I>, change: DeviceChange) {
        if change != DeviceChange::Unknown {
            self.route.stop_listening();
        }
        let began = Instant::now();
        while listening.is_ending() && !self.is_closing() && began.elapsed() < PATIENCE {
            thread::sleep(RETURN_POLL);
        }
    }

    fn take_back<I: Input>(&self, listening: Listening<I>) {
        worker::take_back(
            &self.data,
            || listening.clock.is_freed(),
            |data| data.control.set_capture(None).is_ok(),
        );
        drop(listening);
    }
}

fn round_trip(output: &Clock) -> f64 {
    output_frames(output) + ROUND_TRIP_MARGIN_FRAMES
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a position is read within seconds of the moment it tells"
)]
pub(crate) fn output_frames(clock: &Clock) -> f64 {
    let passed = (clock.read_nanos - clock.nanos) as f64 * FRAMES_PER_NANO;
    clock.written - clock.frame - passed
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::Outrun;

    fn followed(readings: &[bool], apart: Duration) -> Outrun {
        let started = Instant::now();
        let mut outrun = Outrun::default();
        let moments = std::iter::successors(Some(started), |at| Some(*at + apart));
        for (in_time, at) in readings.iter().zip(moments) {
            outrun.follow(*in_time, at);
        }
        outrun
    }

    #[test]
    fn takes_an_output_for_slower_after_half_a_second_of_readings_however_seldom() {
        let every = |ms: u64| Duration::from_millis(ms);
        assert!(!followed(&[false], every(1_000)).is_long());
        assert!(followed(&[false; 2], every(1_000)).is_long());
        assert!(!followed(&[false; 5], every(100)).is_long());
        assert!(followed(&[false; 6], every(100)).is_long());
        assert!(!followed(&[false; 25], every(20)).is_long());
        assert!(followed(&[false; 26], every(20)).is_long());
    }

    #[test]
    fn counts_again_after_a_reading_in_time() {
        let mut readings = [false; 40];
        readings[20] = true;
        assert!(!followed(&readings, Duration::from_millis(20)).is_long());
    }
}
