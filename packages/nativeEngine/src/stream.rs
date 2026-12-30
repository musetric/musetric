use std::{
    cell::{Cell, RefCell},
    num::NonZeroI32,
    sync::{Arc, Mutex, atomic::Ordering, mpsc::Sender},
    thread,
    time::Duration,
};

use musetric_dsp::player::Load;

use crate::{
    messenger::{Clock, Page, Shared},
    output::{
        AudioThread, Entry, Failure, Granted, Output, Position, SAMPLE_RATE, Started,
        frames_to_f64, frames_to_nanos, nanos_to_frames, time_between,
    },
    pages::Data,
    route::{DeviceChange, Route, RouteDevice},
    steady::Steady,
    take::Cut,
    unheard::Unheard,
};

const PERIOD: Duration = Duration::from_millis(20);
const POSITION_WAIT: Duration = Duration::from_millis(500);
const POSITION_POLL: Duration = Duration::from_millis(2);
const LONGEST_CHECK: Duration = Duration::from_millis(100);
const REOPEN_WAIT: Duration = Duration::from_secs(2);
const REOPEN_PAUSE: Duration = Duration::from_millis(20);
const EARLY_FRAMES: f64 = 240.0;
const STAND_FRAMES: f64 = 480.0;
pub(crate) const BLUETOOTH_DELAY_FRAMES: f64 = 12_000.0;
const BLUETOOTH_SETTLES: Duration = Duration::from_secs(1);
const CLOSED: &str = "the output was closed";
const CHOSEN: &str = "another output was chosen";

pub(crate) struct Choice {
    pub(crate) device_id: Option<String>,
    pub(crate) answer: Sender<Result<(), String>>,
}

#[derive(Clone, Copy)]
struct Heard {
    frame: f64,
    nanos: i64,
    delay: f64,
}

impl Heard {
    fn at(&self, nanos: i64) -> f64 {
        self.frame + nanos_to_frames(nanos - self.nanos)
    }
}

#[derive(Clone, Copy)]
struct Settling {
    before: Option<f64>,
    supposed: Option<Heard>,
    since: i64,
    lasts: Duration,
}

impl Settling {
    fn expected(&self, delay: f64, calm: bool, now: i64) -> Option<f64> {
        self.before.filter(|before| {
            let early = if self.supposed.is_some() {
                !calm || delay < before / 2.0
            } else {
                delay < before - EARLY_FRAMES
            };
            early && time_between(self.since, now) < self.lasts
        })
    }

    fn waits(&self, delay: f64, climbs: bool, now: i64) -> bool {
        let known = self
            .before
            .is_some_and(|before| delay >= before - EARLY_FRAMES);
        self.expected(delay, !climbs, now).is_some() || (climbs && !known)
    }
}

#[derive(Clone, Copy, Default)]
struct Closed {
    heard: Option<Heard>,
    underruns: i32,
}

#[derive(Clone, Copy, Default)]
struct Met {
    stopped: bool,
    told: bool,
}

struct Loss {
    reason: String,
    then: Option<String>,
    at: i64,
    told: Option<i64>,
    brief_streams: u32,
    tried: bool,
    met: Met,
}

impl Loss {
    fn at(now: i64, reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            then: None,
            at: now,
            told: None,
            brief_streams: 0,
            tried: false,
            met: Met::default(),
        }
    }

    fn meeting(self, met: Met) -> Self {
        Self {
            met: Met {
                stopped: self.met.stopped || met.stopped,
                ..met
            },
            ..self
        }
    }

    fn again(self, now: i64, reason: String) -> Self {
        let told = self.told.unwrap_or(now);
        if time_between(told, now) >= REOPEN_WAIT {
            return Self::at(now, reason);
        }
        Self {
            then: Some(reason),
            at: self.at + now - told,
            told: None,
            brief_streams: self.brief_streams + 1,
            tried: self.brief_streams > 0,
            ..self
        }
    }

    fn after_attempt(self, reason: String) -> Self {
        Self {
            then: Some(reason),
            tried: true,
            ..self
        }
    }

    fn lasted(&self, now: i64) -> bool {
        self.tried && time_between(self.at, now) >= REOPEN_WAIT
    }

    fn describe(&self) -> String {
        let reason = &self.reason;
        self.then.as_ref().map_or_else(
            || reason.clone(),
            |then| format!("{reason}, and then {then}"),
        )
    }
}

struct Progress {
    frame: Option<i64>,
    checked: i64,
    still: Duration,
}

impl Progress {
    const fn new(now: i64) -> Self {
        Self {
            frame: None,
            checked: now,
            still: Duration::ZERO,
        }
    }

    fn follow(&mut self, frame: Option<i64>, now: i64) {
        let passed = time_between(self.checked, now).min(LONGEST_CHECK);
        self.checked = now;
        if frame.is_some() && frame != self.frame {
            self.frame = frame;
            self.still = Duration::ZERO;
        } else {
            self.still += passed;
        }
    }

    fn stopped(&self) -> Option<String> {
        let (wait, what) = match self.frame {
            Some(_) => (POSITION_WAIT, "stood still for"),
            None => (REOPEN_WAIT, "gave no position within"),
        };
        (self.still >= wait).then(|| format!("{what} {} ms", wait.as_millis()))
    }
}

#[derive(Clone, Copy)]
enum Silence {
    Written(i64),
    Heard(i64),
}

impl Silence {
    fn follow(before: Option<Self>, plays: bool, position: &Position, now: i64) -> Option<Self> {
        let sounds = frames_to_f64(position.frame) + nanos_to_frames(now - position.nanos);
        match before {
            _ if plays => None,
            None => Some(Self::Written(position.written)),
            Some(Self::Written(last)) if sounds >= frames_to_f64(last) => Some(Self::Heard(now)),
            held => held,
        }
    }

    fn lasted(self, time: Duration, now: i64) -> bool {
        matches!(self, Self::Heard(since) if time_between(since, now) >= time)
    }
}

#[derive(Clone, Copy)]
struct Asked {
    written: i64,
    nanos: i64,
    heard: f64,
    stood: bool,
}

impl Asked {
    fn of(position: &Position, at: f64) -> Self {
        let heard = at + nanos_to_frames(position.written_nanos - position.nanos);
        Self {
            written: position.written,
            nanos: position.written_nanos,
            heard: heard.min(frames_to_f64(position.written)),
            stood: false,
        }
    }

    fn follow(before: Option<Self>, found: Self, path: &str, now: i64) -> Self {
        match before {
            Some(last) if last.written == found.written => last,
            Some(last) if last.stood => {
                let ms = nanos_to_frames(now - last.nanos) * 1_000.0 / f64::from(SAMPLE_RATE);
                log::info!("{path} asked for frames again after {ms:.0} ms");
                found
            }
            _ => found,
        }
    }
}

fn delay_at(position: &Position, at: f64) -> f64 {
    frames_to_f64(position.written) - at - nanos_to_frames(position.written_nanos - position.nanos)
}

fn stand_frames(granted: &Granted) -> f64 {
    STAND_FRAMES.max(f64::from(granted.buffer_frames + granted.burst_frames))
}

struct Stream<O> {
    output: O,
    opening: u64,
    audio: AudioThread,
    failure: Failure,
    sounds: i64,
    progress: Progress,
    base: f64,
    heard: Option<Heard>,
    settling: Option<Settling>,
    steady: Steady,
    earlier_underruns: i32,
    underruns: i32,
    keeps_buffer: bool,
    passed: Vec<String>,
    lost: Option<Loss>,
    silence: Option<Silence>,
    asked: Option<Asked>,
    stood: Option<f64>,
    clocked: bool,
    unheard: Unheard,
}

impl<O: Output> Stream<O> {
    fn started(&self) -> Started {
        Started {
            granted: self.output.granted().clone(),
            opening: self.opening,
            passed: self.passed.clone(),
        }
    }

    const fn all_underruns(&self) -> i32 {
        self.earlier_underruns + self.underruns
    }

    fn heard_when_lost(&self) -> Option<f64> {
        let lost = self.failure.first_nanos()?;
        let heard = self.heard.filter(|_| self.clocked)?;
        Some(heard.at(lost))
    }

    fn loss(&self) -> Option<(String, DeviceChange)> {
        if let Some(told) = weigh(&self.failure, |code| self.output.change(code)) {
            return Some((O::describe_failure(told.code), told.change));
        }
        if let Some(moved) = self.output.moved() {
            return Some(moved);
        }
        let stopped = self.progress.stopped()?;
        let reason = format!("{} {stopped}", self.output.granted().path);
        Some((reason, DeviceChange::Unknown))
    }

    fn rested(&self) -> bool {
        self.silence
            .zip(O::REST)
            .is_some_and(|(silence, time)| silence.lasted(time, O::clock_nanos()))
    }

    fn base(&self) -> f64 {
        self.base - self.audio.silent_without_turn()
    }

    fn suppose(&self, position: &Position, steadied: f64, now: i64) -> Option<f64> {
        let settling = self.settling?;
        let supposed = settling.supposed?;
        let calm = self.steady.calm(position.written_nanos);
        settling.expected(delay_at(position, steadied), calm, now)?;
        Some(supposed.at(position.nanos) - self.base())
    }

    fn follow_stand(&mut self, found: Asked, plays: bool, now: i64) -> Option<f64> {
        let path = &self.output.granted().path;
        let asked = Asked::follow(self.asked, found, path, now);
        let waited = nanos_to_frames(now - asked.nanos);
        let stands = plays && waited >= stand_frames(self.output.granted());
        if stands && !asked.stood {
            let ms = waited * 1_000.0 / f64::from(SAMPLE_RATE);
            log::info!(
                "{path} asked for no frames for {ms:.0} ms while the song played, so the page's cursor waits where it was heard"
            );
        }
        self.asked = Some(Asked {
            stood: asked.stood || stands,
            ..asked
        });
        stands.then_some(asked.heard)
    }
}

fn find_entry<O: Output>(
    output: &O,
    audio: &AudioThread,
    last: &Heard,
    settling: &Settling,
) -> Entry {
    let position = output.position();
    let now = O::clock_nanos();
    let silent = audio.silent();
    let delay = position.map(|found| {
        let sounds = frames_to_f64(found.frame) + nanos_to_frames(now - found.nanos);
        let told = (silent - sounds).max(0.0);
        settling.expected(told, false, now).unwrap_or(told)
    });
    let known = delay.unwrap_or(0.0);
    Entry {
        until: last.at(now) + known,
        delay: known,
        later: delay.map_or(0.0, |found| found - last.delay),
    }
}

struct Opened<O> {
    output: O,
    opening: u64,
    audio: AudioThread,
    failure: Failure,
}

impl<O: Output> Opened<O> {
    fn start(self, heard: Option<Heard>, settling: Settling, passed: Vec<String>) -> Stream<O> {
        let Self {
            output,
            opening,
            audio,
            failure,
        } = self;
        let (base, Entry { delay, .. }) = audio.take_turn(|| {
            heard.map_or_else(Entry::default, |last| {
                find_entry(&output, &audio, &last, &settling)
            })
        });
        let now = O::clock_nanos();
        Stream {
            output,
            opening,
            audio,
            failure,
            progress: Progress::new(now),
            sounds: now + frames_to_nanos(delay),
            base,
            heard,
            settling: Some(settling),
            steady: Steady::default(),
            earlier_underruns: 0,
            underruns: 0,
            keeps_buffer: false,
            passed,
            lost: None,
            silence: None,
            asked: None,
            stood: None,
            clocked: false,
            unheard: Unheard::default(),
        }
    }
}

struct Told {
    code: NonZeroI32,
    change: DeviceChange,
}

fn weigh(failure: &Failure, change_of: impl Fn(NonZeroI32) -> DeviceChange) -> Option<Told> {
    let told = failure.last_first().map(|code| Told {
        code,
        change: change_of(code),
    });
    told.min_by_key(|found| found.change)
}

struct Failed {
    reason: String,
    reopens: bool,
    change: DeviceChange,
}

enum Waited {
    Lost(Told),
    Late(String),
}

pub(crate) struct OutputThread {
    pub(crate) audio: AudioThread,
    pub(crate) shared: Arc<Shared>,
    pub(crate) page: Arc<dyn Page>,
    pub(crate) route: Route,
    pub(crate) data: Arc<Mutex<Data>>,
    pub(crate) device_id: RefCell<Option<String>>,
    pub(crate) heard_through: RefCell<Option<Granted>>,
    pub(crate) bluetooth_delay: Cell<f64>,
}

impl OutputThread {
    pub(crate) fn run<O: Output>(self, opened: impl FnOnce(Result<(), String>)) {
        let mut left = if O::REST == Some(Duration::ZERO) {
            opened(Ok(()));
            self.audio.leave_turn(None);
            let start = Heard {
                frame: 0.0,
                nanos: O::clock_nanos(),
                delay: 0.0,
            };
            let closed = Closed {
                heard: Some(start),
                underruns: 0,
            };
            let first = self.open_for_play::<O>(closed, Met::default());
            first.map(|stream| Stream {
                lost: None,
                ..stream
            })
        } else {
            let first = self.open::<O>(None, &mut Loss::at(O::clock_nanos(), CLOSED));
            if let Ok(stream) = &first {
                self.keep_started(stream);
            }
            let (stream, told) = first.map_or_else(
                |reason| (None, Err(reason)),
                |stream| (Some(stream), Ok(())),
            );
            opened(told);
            stream
        };
        while let Some(mut stream) = left
            && !self.quits()
        {
            stream.output.keep_fast(self.audio.load());
            self.follow_underruns(&mut stream);
            self.publish(&mut stream);
            thread::park_timeout(PERIOD);
            left = self.keep_open(stream);
        }
    }

    fn quits(&self) -> bool {
        self.shared.quit.load(Ordering::Acquire)
    }

    fn keep_started<O: Output>(&self, stream: &Stream<O>) {
        if let Ok(mut held) = self.shared.started.lock() {
            *held = Some(stream.started());
        }
    }

    fn open<O: Output>(&self, heard: Option<Heard>, loss: &mut Loss) -> Result<Stream<O>, String> {
        let mut passed = Vec::new();
        let mut left = O::ATTEMPTS;
        while let [attempt, rest @ ..] = left
            && !self.quits()
            && !self.rests::<O>()
        {
            let failed = match self.open_attempt::<O>(*attempt, heard, rest.is_empty()) {
                Ok(opened) => {
                    let granted = opened.output.granted();
                    let built_in = opened.output.is_built_in_speaker();
                    let met = self.meet_output(granted, built_in, loss.met.told);
                    loss.met.stopped |= met.stopped;
                    let settling = self.settle(&opened.output, heard);
                    return Ok(opened.start(heard, settling, passed));
                }
                Err(failed) => failed,
            };
            if !failed.reopens {
                left = rest;
            }
            let met = self.meet_opening(failed.change);
            if met.stopped {
                log::info!(
                    "{}, so the song stopped while the output opened",
                    failed.reason
                );
            }
            loss.met.stopped |= met.stopped;
            loss.met.told |= met.told;
            passed.push(failed.reason);
        }
        Err(passed.join("; "))
    }

    fn settle<O: Output>(&self, output: &O, heard: Option<Heard>) -> Settling {
        let since = O::clock_nanos();
        if output.is_bluetooth() && heard.is_some() {
            return Settling {
                before: Some(self.bluetooth_delay.get()),
                supposed: heard,
                since,
                lasts: BLUETOOTH_SETTLES,
            };
        }
        let granted = output.granted();
        let same =
            self.heard_through.borrow().as_ref().is_some_and(|last| {
                last.path == granted.path && last.device_id == granted.device_id
            });
        Settling {
            before: heard.filter(|_| same).map(|last| last.delay),
            supposed: None,
            since,
            lasts: O::SETTLES,
        }
    }

    fn rests<O: Output>(&self) -> bool {
        if O::REST != Some(Duration::ZERO) {
            return false;
        }
        self.audio.take_changes();
        !self.audio.plays() && !self.keeps_open::<O>()
    }

    fn keeps_open<O: Output>(&self) -> bool {
        O::REST.is_some()
            && (self.shared.listening.load(Ordering::Acquire)
                || (self.shared.monitoring.load(Ordering::Acquire)
                    && !self.shared.voice_waits.load(Ordering::Acquire)))
    }

    fn open_attempt<O: Output>(
        &self,
        attempt: O::Attempt,
        heard: Option<Heard>,
        last: bool,
    ) -> Result<Opened<O>, Failed> {
        let audio = self.audio.next_turn();
        let failure = Failure::timed(O::clock_nanos);
        let opening = self.shared.openings.fetch_add(1, Ordering::AcqRel) + 1;
        let device_id = self
            .device_id
            .borrow()
            .clone()
            .filter(|id| O::has_device(id));
        let output = O::open(
            attempt,
            device_id.as_deref(),
            audio.clone(),
            failure.clone(),
        )
        .map_err(|reason| {
            let told = weigh(&failure, O::change_unopened);
            Failed {
                reason,
                reopens: false,
                change: told.map_or(DeviceChange::Unknown, |found| found.change),
            }
        })?;
        if !last || heard.is_some() {
            match self.wait_position(&output, &failure, heard) {
                Err(Waited::Lost(told)) => {
                    let path = &output.granted().path;
                    return Err(Failed {
                        reason: format!("{path}: {}", O::describe_failure(told.code)),
                        reopens: O::reopens(told.code),
                        change: told.change,
                    });
                }
                Err(Waited::Late(reason)) if !last => {
                    return Err(Failed {
                        reason,
                        reopens: false,
                        change: DeviceChange::Unknown,
                    });
                }
                Ok(()) | Err(Waited::Late(_)) => {}
            }
        }
        Ok(Opened {
            output,
            opening,
            audio,
            failure,
        })
    }

    fn wait_position<O: Output>(
        &self,
        output: &O,
        failure: &Failure,
        heard: Option<Heard>,
    ) -> Result<(), Waited> {
        let started = O::clock_nanos();
        while !self.quits() && time_between(started, O::clock_nanos()) < POSITION_WAIT {
            if let Some(told) = weigh(failure, |code| output.change(code)) {
                return Err(Waited::Lost(told));
            }
            if output.position().is_some() {
                return Ok(());
            }
            thread::sleep(POSITION_POLL);
            self.pass_time::<O>(heard);
        }
        Err(Waited::Late(format!(
            "{} gave no position within {} ms",
            output.granted().path,
            POSITION_WAIT.as_millis()
        )))
    }

    fn keep_open<O: Output>(&self, stream: Stream<O>) -> Option<Stream<O>> {
        if let Some(choice) = self.take_choice() {
            return self.change_device(stream, choice);
        }
        let failed = stream.loss();
        let rests =
            failed.is_none() && stream.rested() && !self.keeps_open::<O>() && stream.audio.rest();
        if failed.is_none() && !rests {
            return Some(stream);
        }
        let silent = O::REST.is_some() && matches!(stream.silence, Some(Silence::Heard(_)));
        let closed = Closed {
            heard: stream.heard,
            underruns: stream.all_underruns(),
        };
        let stood = stream.stood.or_else(|| stream.heard_when_lost());
        self.leave::<O>(&stream.audio, stood);
        let met = failed
            .as_ref()
            .map_or_default(|(_, change)| self.meet_change(*change, stood));
        let loss = failed
            .filter(|_| !silent)
            .map(|(reason, _)| match stream.lost {
                Some(before) => before.again(O::clock_nanos(), reason),
                None => Loss::at(O::clock_nanos(), reason),
            });
        let Some(found) = loss else {
            self.forget_started();
            stream.output.rest();
            return self.open_for_play(closed, met);
        };
        drop(stream.output);
        self.open_again(closed, found.meeting(met))
    }

    fn leave<O: Output>(&self, audio: &AudioThread, stand: Option<f64>) {
        audio.leave_turn(stand);
        if audio.microphone_had_take() {
            O::end_take();
        }
        if let Ok(mut data) = self.data.lock() {
            data.control.close_output();
        }
    }

    fn meet_output(&self, granted: &Granted, built_in: bool, told: bool) -> Met {
        let (moved, elsewhere) = self.data.lock().map_or((false, false), |mut data| {
            let device_id = granted.device_id.clone();
            let moved = data.control.open_output(device_id, built_in);
            (moved, data.control.plays_elsewhere())
        });
        if moved && !told {
            self.audio.take_changes();
            return self.meet_change(DeviceChange::TakenOver, None);
        }
        if !elsewhere {
            return Met::default();
        }
        self.audio.take_changes();
        Met {
            stopped: self.stop_for(DeviceChange::TakenOver, None),
            told,
        }
    }

    fn meet_opening(&self, change: DeviceChange) -> Met {
        if change == DeviceChange::Unknown {
            return Met::default();
        }
        self.audio.take_changes();
        self.meet_change(change, None)
    }

    fn meet_change(&self, lost: DeviceChange, stand: Option<f64>) -> Met {
        let change = self.route.weigh_stream_loss(lost);
        let told = self.route.tell(RouteDevice::Output, change);
        let stopped = self.stop_for(change, stand);
        self.route.note_stream_loss(change);
        Met { stopped, told }
    }

    fn stop_for(&self, change: DeviceChange, stand: Option<f64>) -> bool {
        let records = self.audio.records();
        let plays = self.audio.plays();
        let runs = records && !self.audio.closes_take();
        let stops = runs || change == DeviceChange::Gone;
        if stops {
            self.audio.pause(stand);
        } else {
            self.audio.take_changes();
        }
        if records {
            self.route.cut_take(Cut::Output, None).ok();
        }
        stops && plays
    }

    fn take_choice(&self) -> Option<Choice> {
        self.shared.choice.lock().ok()?.take()
    }

    fn keep_choice(&self) {
        if let Some(choice) = self.take_choice() {
            self.keep(choice);
        }
    }

    fn keep(&self, choice: Choice) {
        self.device_id.replace(choice.device_id);
        choice.answer.send(Ok(())).ok();
    }

    fn change_device<O: Output>(&self, stream: Stream<O>, choice: Choice) -> Option<Stream<O>> {
        if *self.device_id.borrow() == choice.device_id {
            self.keep(choice);
            return Some(stream);
        }
        let closed = Closed {
            heard: stream.heard,
            underruns: stream.all_underruns(),
        };
        self.leave::<O>(&stream.audio, None);
        self.route.stop_listening();
        let met = Met {
            stopped: self.stop_for(DeviceChange::TakenOver, None),
            told: true,
        };
        if self.rests::<O>() {
            self.forget_started();
            drop(stream.output);
            self.keep(choice);
            return self.open_for_play(closed, Met::default());
        }
        drop(stream.output);
        let before = self.device_id.replace(choice.device_id);
        let mut loss = Loss::at(O::clock_nanos(), CHOSEN).meeting(met);
        let opened = self.open::<O>(closed.heard, &mut loss);
        if opened.is_err() {
            self.device_id.replace(before);
        }
        choice
            .answer
            .send(opened.as_ref().map(|_| ()).map_err(Clone::clone))
            .ok();
        match opened {
            Ok(found) => Some(self.keep_next(found, closed, loss)),
            Err(reason) => self.open_again(closed, loss.after_attempt(reason)),
        }
    }

    fn keep_next<O: Output>(&self, found: Stream<O>, closed: Closed, loss: Loss) -> Stream<O> {
        let next = Stream {
            earlier_underruns: closed.underruns,
            lost: Some(loss),
            ..found
        };
        self.keep_started(&next);
        next
    }

    fn forget_started(&self) {
        if let Ok(mut held) = self.shared.started.lock() {
            *held = None;
        }
    }

    fn open_for_play<O: Output>(&self, closed: Closed, met: Met) -> Option<Stream<O>> {
        self.wait_for_play::<O>(closed.heard);
        self.open_again(closed, Loss::at(O::clock_nanos(), CLOSED).meeting(met))
    }

    fn open_again<O: Output>(&self, closed: Closed, mut loss: Loss) -> Option<Stream<O>> {
        while !self.quits() {
            self.keep_choice();
            let lasted = loss.lasted(O::clock_nanos());
            if lasted && self.audio.plays() {
                self.audio.pause(None);
                self.page.closed(&loss.describe());
            }
            if lasted || self.rests::<O>() {
                self.wait_for_play::<O>(closed.heard);
                loss = Loss::at(O::clock_nanos(), CLOSED);
            } else if loss.then.is_some() {
                self.pass_pause::<O>(closed.heard);
            }
            match self.open(closed.heard, &mut loss) {
                Ok(found) => return Some(self.keep_next(found, closed, loss)),
                Err(reason) => loss = loss.after_attempt(reason),
            }
        }
        None
    }

    fn wait_for_play<O: Output>(&self, heard: Option<Heard>) {
        self.forget_started();
        while !self.quits() && !self.audio.plays() && !self.keeps_open::<O>() {
            self.pass_pause::<O>(heard);
            self.audio.take_changes();
            self.keep_choice();
        }
    }

    fn pass_pause<O: Output>(&self, heard: Option<Heard>) {
        thread::sleep(REOPEN_PAUSE);
        self.pass_time::<O>(heard);
    }

    fn pass_time<O: Output>(&self, heard: Option<Heard>) {
        if self.audio.records() {
            self.audio.take_waiting_changes();
        } else if let Some(last) = heard {
            self.audio.pass_until(last.at(O::clock_nanos()));
        }
    }

    fn follow_underruns<O: Output>(&self, stream: &mut Stream<O>) {
        if stream.output.underruns() <= stream.underruns {
            return;
        }
        if !stream.keeps_buffer {
            if let Err(reason) = stream.output.widen() {
                log::warn!("the output plays on with the buffer it has: {reason}");
                stream.keeps_buffer = true;
            }
            self.keep_started(stream);
        }
        stream.underruns = stream.output.underruns();
    }

    fn describe_return<O: Output>(stream: &mut Stream<O>, plays: bool) -> Option<String> {
        let mut lost = stream.lost.take_if(|lost| lost.told.is_none())?;
        let in_all = if lost.brief_streams > 0 {
            " in all"
        } else {
            ""
        };
        let back = if lost.met.stopped {
            "so the song stopped, and the output opened again"
        } else if plays {
            "and the sound came back"
        } else {
            "and the output opened again"
        };
        let report = format!(
            "{}, {back} in {} ms{in_all} through {}",
            lost.reason,
            time_between(lost.at, stream.sounds).as_millis(),
            stream.started().describe()
        );
        lost.told = Some(O::clock_nanos());
        stream.lost = Some(lost);
        Some(report)
    }

    fn publish<O: Output>(&self, stream: &mut Stream<O>) {
        let plays = self.audio.load() != Load::Idle;
        let now = O::clock_nanos();
        let found = stream.output.position();
        stream
            .progress
            .follow(found.map(|position| position.frame), now);
        let Some(position) = found else {
            return;
        };
        stream.silence = Silence::follow(stream.silence, plays, &position, now);
        let burst = f64::from(stream.output.granted().burst_frames);
        let steadied = stream.steady.follow(&position, burst);
        let supposed = stream.suppose(&position, steadied, now);
        let at = supposed.unwrap_or(steadied);
        let stand = stream.follow_stand(Asked::of(&position, at), plays, now);
        let Some((busy, recovery)) = stream.audio.clock_busy() else {
            return;
        };
        stream
            .audio
            .follow_busy(|stretch| stream.unheard.follow(stretch));
        stream.unheard.follow(busy);
        stream.audio.accept_busy(recovery);
        let heard = stream.unheard.place(at, stand);
        let asked = stream.asked.map_or(at, |last| last.heard);
        stream.unheard.forget_until(at.min(asked));
        let base = stream.base();
        let frame = base + heard.frame;
        let written = base - busy.frames + frames_to_f64(position.written);
        let nanos = position.nanos;
        let delay = delay_at(&position, at);
        if supposed.is_none()
            && let Some(settling) = stream.settling
        {
            let climbs = stream.steady.climbs(position.written_nanos, burst);
            if settling.waits(delay, climbs, now) {
                return;
            }
            stream.settling = None;
            let granted = stream.output.granted().clone();
            self.heard_through.replace(Some(granted));
        }
        if stream.settling.is_none() && stream.output.is_bluetooth() {
            self.bluetooth_delay.set(delay);
        }
        stream.heard = Some(Heard {
            frame,
            nanos,
            delay,
        });
        stream.clocked = true;
        let granted = stream.output.granted();
        if heard.told.is_none() {
            stream.steady.fill(&position);
        }
        let clock = Clock {
            frame,
            nanos,
            written,
            read_nanos: position.written_nanos,
            ahead: stream.steady.ahead(at, nanos),
            xruns: stream.all_underruns(),
            allocations: self.audio.allocations(),
            buffer_frames: granted.buffer_frames,
            burst_frames: granted.burst_frames,
            processed: granted.processed,
            stand: heard.told.map(|told| base + told),
            opening: stream.opening,
        };
        stream.stood = heard.stood.map(|stood| base + stood);
        let report = Self::describe_return(stream, plays);
        if let Ok(mut told) = self.shared.told.lock() {
            told.clock = Some(clock);
            told.report = report.or_else(|| told.report.take());
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        cell::{Cell, RefCell},
        num::NonZeroI32,
        sync::{Arc, Mutex, mpsc},
        time::Duration,
    };

    use musetric_dsp::player::{Command, PlayerCommandKind};

    use super::{BLUETOOTH_DELAY_FRAMES, Opened, OutputThread, Settling, Stream};
    use crate::{
        messenger::{Noted, Page, Shared},
        output::{AudioThread, Failure, Granted, Output, Position},
        pages::Data,
        route::Route,
    };

    const MILLISECOND: i64 = 1_000_000;

    thread_local! {
        static NOW: Cell<i64> = const { Cell::new(0) };
    }

    fn pass(milliseconds: i64) {
        NOW.set(NOW.get() + milliseconds * MILLISECOND);
    }

    struct PlacedOutput {
        frame: Cell<i64>,
        written: Cell<i64>,
        stall: i64,
        granted: Granted,
    }

    impl Output for PlacedOutput {
        type Attempt = ();
        const ATTEMPTS: &'static [()] = &[()];

        fn clock_nanos() -> i64 {
            NOW.get()
        }

        fn open((): (), _: Option<&str>, _: AudioThread, _: Failure) -> Result<Self, String> {
            Err("the test constructs its output".to_owned())
        }

        fn describe_failure(_: NonZeroI32) -> String {
            "the test output failed".to_owned()
        }
        fn granted(&self) -> &Granted {
            &self.granted
        }
        fn position(&self) -> Option<Position> {
            let nanos = Self::clock_nanos();
            pass(self.stall);
            Some(Position {
                frame: self.frame.get(),
                nanos,
                written: self.written.get(),
                written_nanos: nanos,
            })
        }
        fn underruns(&self) -> i32 {
            0
        }
        fn widen(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    fn render(audio: &AudioThread, bursts: usize) {
        let mut samples = [0.0; 192];
        for _ in 0..bursts {
            audio.render(&mut samples);
        }
    }

    fn opened(output: PlacedOutput) -> (OutputThread, Stream<PlacedOutput>) {
        let engine = crate::open(48_000);
        let audio = AudioThread::new(engine.callback).next_turn();
        let (takes, _) = mpsc::channel();
        let (listening, _) = mpsc::channel();
        let page: Arc<dyn Page> = Arc::new(Noted::default());
        let data = Arc::new(Mutex::new(Data {
            control: engine.control,
            layout_revision: 0,
        }));
        let worker = OutputThread {
            audio: audio.clone(),
            shared: Arc::new(Shared::default()),
            page: Arc::clone(&page),
            route: Route {
                page,
                data: Arc::downgrade(&data),
                takes,
                listening,
                sounding: audio.sounding(),
                pull: Arc::default(),
            },
            data,
            device_id: RefCell::new(None),
            heard_through: RefCell::new(None),
            bluetooth_delay: Cell::new(BLUETOOTH_DELAY_FRAMES),
        };
        let opened = Opened {
            output,
            opening: 1,
            audio,
            failure: Failure::of_this_thread(),
        };
        let stream = opened.start(
            None,
            Settling {
                before: None,
                supposed: None,
                since: 0,
                lasts: Duration::ZERO,
            },
            Vec::new(),
        );
        (worker, stream)
    }

    fn granted(buffer_frames: i32) -> Granted {
        Granted {
            path: "test".to_owned(),
            device_id: None,
            burst_frames: 96,
            buffer_frames,
            capacity_frames: 7584,
            untold_frames: 0,
            processed: false,
        }
    }

    #[test]
    fn tells_no_stand_of_an_output_that_plays_though_its_thread_stalls_after_every_position() {
        let (worker, mut stream) = opened(PlacedOutput {
            frame: Cell::new(0),
            written: Cell::new(0),
            stall: 15,
            granted: granted(192),
        });
        let mut data = worker.data.lock().expect("the data are held");
        let frame_count = 480_000.0;
        let mount = data.control.apply(Command::Mount { frame_count });
        mount.expect("the mount fits");
        let play = f64::from(PlayerCommandKind::Play as u8);
        let played = data.control.send_words(&[play, 1.0, 1.0, 0.0, 0.0, 0.0]);
        played.expect("the play fits");
        drop(data);

        for round in 1..=5 {
            render(&stream.audio, 10);
            pass(20);
            stream.output.frame.set(960 * round);
            stream.output.written.set(960 * round + 192);
            worker.publish(&mut stream);
            let clock = worker.shared.clock().expect("a clock is published");
            assert_eq!(clock.stand, None, "in the round {round}");
        }
    }

    #[test]
    fn publishes_the_sound_and_stand_across_separate_busy_stretches() {
        let (worker, mut stream) = opened(PlacedOutput {
            frame: Cell::new(480),
            written: Cell::new(7584),
            stall: 0,
            granted: granted(7584),
        });
        let audio = stream.audio.clone();
        let shared = Arc::clone(&worker.shared);
        render(&audio, 1);
        audio.while_held(|| render(&audio, 4));
        render(&audio, 50);
        audio.while_held(|| render(&audio, 4));
        render(&audio, 20);

        worker.publish(&mut stream);
        let first_clock = shared.clock().expect("the first clock is published");
        assert_eq!(first_clock.frame, 96.0);
        assert_eq!(first_clock.written, 6816.0);
        assert_eq!(first_clock.stand, Some(4896.0));

        stream.output.frame.set(2880);
        worker.publish(&mut stream);
        let between_clock = shared.clock().expect("the middle clock is published");
        assert_eq!(between_clock.frame, 2496.0);
        assert_eq!(between_clock.stand, Some(4896.0));

        stream.output.frame.set(5472);
        worker.publish(&mut stream);
        let second_clock = shared.clock().expect("the second clock is published");
        assert_eq!(second_clock.frame, 4896.0);
        assert_eq!(second_clock.stand, Some(4896.0));
        assert_eq!(stream.stood, Some(4896.0));
    }
}
