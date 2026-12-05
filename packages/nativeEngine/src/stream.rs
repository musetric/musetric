use std::{
    cell::RefCell,
    sync::{Arc, atomic::Ordering, mpsc::Sender},
    thread,
    time::{Duration, Instant},
};

use crate::{
    messenger::{Clock, Page, Shared},
    output::{
        AudioThread, Failure, Output, Position, SAMPLE_RATE, Started, frames_to_f64,
        nanos_to_frames,
    },
};

const PERIOD: Duration = Duration::from_millis(20);
const POSITION_WAIT: Duration = Duration::from_millis(500);
const POSITION_POLL: Duration = Duration::from_millis(2);
const LONGEST_CHECK: Duration = Duration::from_millis(100);
const REOPEN_WAIT: Duration = Duration::from_secs(2);
const REOPEN_PAUSE: Duration = Duration::from_millis(20);
const CLOSED: &str = "the output was closed";
const CHOSEN: &str = "another output was chosen";

pub(crate) struct Choice {
    pub(crate) device: Option<String>,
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

#[derive(Clone, Copy, Default)]
struct Closed {
    heard: Option<Heard>,
    underruns: i32,
}

struct Loss {
    reason: String,
    then: Option<String>,
    at: Instant,
    told: Option<Instant>,
}

impl Loss {
    fn now(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            then: None,
            at: Instant::now(),
            told: None,
        }
    }

    fn and_then(self, reason: String) -> Self {
        Self {
            then: Some(reason),
            ..self
        }
    }

    fn again(self) -> Option<Self> {
        let sounded = self.told.map_or(Duration::ZERO, |told| told.elapsed());
        (sounded < REOPEN_WAIT).then(|| Self {
            at: self.at + sounded,
            told: None,
            ..self
        })
    }

    fn lasted(&self) -> bool {
        self.then.is_some() && self.at.elapsed() >= REOPEN_WAIT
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
    checked: Instant,
    still: Duration,
}

impl Progress {
    fn new() -> Self {
        Self {
            frame: None,
            checked: Instant::now(),
            still: Duration::ZERO,
        }
    }

    fn follow(&mut self, frame: Option<i64>) {
        let passed = self.checked.elapsed().min(LONGEST_CHECK);
        self.checked = Instant::now();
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
    Heard(Instant),
}

impl Silence {
    fn follow(before: Option<Self>, plays: bool, position: &Position) -> Option<Self> {
        match before {
            _ if plays => None,
            None => Some(Self::Written(position.written)),
            Some(Self::Written(last)) if position.frame >= last => {
                Some(Self::Heard(Instant::now()))
            }
            held => held,
        }
    }

    fn lasted(self, time: Duration) -> bool {
        matches!(self, Self::Heard(since) if since.elapsed() >= time)
    }
}

struct Stream<O> {
    output: O,
    audio: AudioThread,
    failure: Failure,
    progress: Progress,
    sounds: Instant,
    base: f64,
    heard: Option<Heard>,
    earlier_underruns: i32,
    underruns: i32,
    passed: Vec<String>,
    lost: Option<Loss>,
    silence: Option<Silence>,
}

impl<O: Output> Stream<O> {
    fn started(&self) -> Started {
        Started {
            granted: self.output.granted().clone(),
            passed: self.passed.clone(),
        }
    }

    const fn all_underruns(&self) -> i32 {
        self.earlier_underruns + self.underruns
    }

    fn loss(&self) -> Option<String> {
        if let Some(code) = self.failure.code() {
            return Some(O::describe_failure(code));
        }
        let stopped = self.progress.stopped()?;
        Some(format!("{} {stopped}", self.output.granted().path))
    }

    fn rested(&self) -> bool {
        self.silence
            .zip(O::REST)
            .is_some_and(|(silence, time)| silence.lasted(time))
    }
}

struct Taken {
    base: f64,
    delay: f64,
}

fn take_over<O: Output>(output: &O, audio: &AudioThread, heard: Option<Heard>) -> Taken {
    let Some(last) = heard else {
        return Taken {
            base: audio.take_turn(0.0, 0.0),
            delay: 0.0,
        };
    };
    let silent = audio.silent();
    let now = O::clock_nanos();
    let delay = output.position().map(|position| {
        let sounds = frames_to_f64(position.frame) + nanos_to_frames(now - position.nanos);
        (silent - sounds).max(0.0)
    });
    let later = delay.map_or(0.0, |found| found - last.delay);
    let known = delay.unwrap_or(0.0);
    Taken {
        base: audio.take_turn(last.at(now) + known, later),
        delay: known,
    }
}

pub(crate) struct OutputThread {
    pub(crate) audio: AudioThread,
    pub(crate) shared: Arc<Shared>,
    pub(crate) page: Arc<dyn Page>,
    pub(crate) device: RefCell<Option<String>>,
}

impl OutputThread {
    pub(crate) fn run<O: Output>(self, opened: impl FnOnce(Result<(), String>)) {
        let mut left = if O::REST == Some(Duration::ZERO) {
            opened(Ok(()));
            self.audio.leave_turn();
            self.open_for_play::<O>(Closed::default())
        } else {
            let first = self.open::<O>(None);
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

    fn open<O: Output>(&self, heard: Option<Heard>) -> Result<Stream<O>, String> {
        let mut passed = Vec::new();
        let mut left = O::ATTEMPTS;
        while let [attempt, rest @ ..] = left
            && !self.quits()
            && !self.rests::<O>()
        {
            match self.open_attempt(*attempt, heard, rest.is_empty()) {
                Ok(found) => return Ok(Stream { passed, ..found }),
                Err(reason) => passed.push(reason),
            }
            left = rest;
        }
        Err(passed.join("; "))
    }

    fn rests<O: Output>(&self) -> bool {
        if O::REST != Some(Duration::ZERO) {
            return false;
        }
        self.audio.take_changes();
        !self.audio.plays()
    }

    fn open_attempt<O: Output>(
        &self,
        attempt: O::Attempt,
        heard: Option<Heard>,
        last: bool,
    ) -> Result<Stream<O>, String> {
        let audio = self.audio.next_turn();
        let failure = Failure::of_this_thread();
        let device = self.device.borrow().clone();
        let output = O::open(attempt, device.as_deref(), audio.clone(), failure.clone())?;
        if !last {
            self.wait_position(&output, &failure, heard)?;
        } else if heard.is_some() {
            self.wait_position(&output, &failure, heard).ok();
        }
        let Taken { base, delay } = take_over(&output, &audio, heard);
        Ok(Stream {
            output,
            audio,
            failure,
            progress: Progress::new(),
            sounds: Instant::now() + Duration::from_secs_f64(delay / f64::from(SAMPLE_RATE)),
            base,
            heard,
            earlier_underruns: 0,
            underruns: 0,
            passed: Vec::new(),
            lost: None,
            silence: None,
        })
    }

    fn wait_position<O: Output>(
        &self,
        output: &O,
        failure: &Failure,
        heard: Option<Heard>,
    ) -> Result<(), String> {
        let path = &output.granted().path;
        let started = Instant::now();
        while !self.quits() && started.elapsed() < POSITION_WAIT {
            if let Some(code) = failure.code() {
                return Err(format!("{path}: {}", O::describe_failure(code)));
            }
            if output.position().is_some() {
                return Ok(());
            }
            thread::sleep(POSITION_POLL);
            self.pass_time::<O>(heard);
        }
        Err(format!(
            "{path} gave no position within {} ms",
            POSITION_WAIT.as_millis()
        ))
    }

    fn keep_open<O: Output>(&self, mut stream: Stream<O>) -> Option<Stream<O>> {
        let choice = self.take_choice();
        let found = stream.loss();
        if choice.is_none() && found.is_none() && !stream.rested() {
            return Some(stream);
        }
        let again = stream.lost.take().and_then(Loss::again);
        let closed = Closed {
            heard: stream.heard,
            underruns: stream.all_underruns(),
        };
        stream.audio.leave_turn();
        drop(stream.output);
        if let Some(chosen) = choice {
            if !self.rests::<O>() {
                return self.change_device(closed, chosen);
            }
            self.keep(chosen);
        }
        let Some(reason) = found else {
            return self.open_for_play(closed);
        };
        let lost = match again {
            Some(before) => before.and_then(reason),
            None => Loss::now(reason),
        };
        self.open_again(closed, lost)
    }

    fn take_choice(&self) -> Option<Choice> {
        self.shared.choice.lock().ok()?.take()
    }

    fn change_device<O: Output>(&self, closed: Closed, choice: Choice) -> Option<Stream<O>> {
        let lost = Loss::now(CHOSEN);
        let before = self.device.replace(choice.device);
        let opened = self.open(closed.heard);
        if opened.is_err() {
            self.device.replace(before);
        }
        choice
            .answer
            .send(opened.as_ref().map(|_| ()).map_err(Clone::clone))
            .ok();
        match opened {
            Ok(found) => Some(self.keep_next(found, closed, lost)),
            Err(_) => self.open_again(closed, lost),
        }
    }

    fn keep_next<O: Output>(&self, found: Stream<O>, closed: Closed, lost: Loss) -> Stream<O> {
        let next = Stream {
            earlier_underruns: closed.underruns,
            lost: Some(lost),
            ..found
        };
        self.keep_started(&next);
        next
    }

    fn open_for_play<O: Output>(&self, closed: Closed) -> Option<Stream<O>> {
        self.wait_for_play::<O>(closed.heard);
        self.open_again(closed, Loss::now(CLOSED))
    }

    fn open_again<O: Output>(&self, closed: Closed, mut loss: Loss) -> Option<Stream<O>> {
        while !self.quits() {
            self.keep_choice();
            let lasted = loss.lasted();
            if lasted && self.audio.plays() {
                self.audio.pause();
                self.page.closed(&loss.describe());
            }
            if lasted || self.rests::<O>() {
                self.wait_for_play::<O>(closed.heard);
                loss = Loss::now(CLOSED);
            } else if loss.then.is_some() {
                self.pass_pause::<O>(closed.heard);
            }
            match self.open(closed.heard) {
                Ok(found) => return Some(self.keep_next(found, closed, loss)),
                Err(reason) => loss = loss.and_then(reason),
            }
        }
        None
    }

    fn wait_for_play<O: Output>(&self, heard: Option<Heard>) {
        while !self.quits() && !self.audio.plays() {
            self.pass_pause::<O>(heard);
            self.audio.take_changes();
            self.keep_choice();
        }
    }

    fn keep_choice(&self) {
        if let Some(choice) = self.take_choice() {
            self.keep(choice);
        }
    }

    fn keep(&self, choice: Choice) {
        self.device.replace(choice.device);
        choice.answer.send(Ok(())).ok();
    }

    fn pass_pause<O: Output>(&self, heard: Option<Heard>) {
        thread::sleep(REOPEN_PAUSE);
        self.pass_time::<O>(heard);
    }

    fn pass_time<O: Output>(&self, heard: Option<Heard>) {
        if let Some(last) = heard {
            self.audio.pass_until(last.at(O::clock_nanos()));
        }
    }

    fn follow_underruns<O: Output>(&self, stream: &mut Stream<O>) {
        let now = stream.output.underruns();
        if now <= stream.underruns {
            return;
        }
        stream.underruns = now;
        if let Err(reason) = stream.output.widen() {
            thread::park_timeout(PERIOD);
            if stream.failure.code().is_none() {
                self.page.failed(&reason);
            }
            return;
        }
        self.keep_started(stream);
    }

    fn tell_reopened<O: Output>(&self, stream: &mut Stream<O>, clock: &Clock) {
        let Some(mut lost) = stream.lost.take_if(|lost| lost.told.is_none()) else {
            return;
        };
        self.page.clock(clock);
        self.page.reopened(&format!(
            "{}, and the sound came back in {} ms through {}",
            lost.reason,
            stream.sounds.duration_since(lost.at).as_millis(),
            stream.started().describe()
        ));
        lost.told = Some(Instant::now());
        stream.lost = Some(lost);
    }

    fn publish<O: Output>(&self, stream: &mut Stream<O>) {
        let plays = self.audio.played();
        let found = stream.output.position();
        stream.progress.follow(found.map(|position| position.frame));
        let Some(position) = found else {
            return;
        };
        stream.silence = Silence::follow(stream.silence, plays, &position);
        let base = stream.base - stream.audio.silent();
        let frame = base + frames_to_f64(position.frame);
        let written = base + frames_to_f64(position.written);
        let nanos = position.nanos;
        stream.heard = Some(Heard {
            frame,
            nanos,
            delay: written - frame - nanos_to_frames(position.written_nanos - nanos),
        });
        let granted = stream.output.granted();
        let clock = Clock {
            frame,
            nanos,
            written,
            read_nanos: position.written_nanos,
            xruns: stream.all_underruns(),
            allocations: self.audio.allocations(),
            buffer_frames: granted.buffer_frames,
            burst_frames: granted.burst_frames,
        };
        if let Ok(mut slot) = self.shared.clock.lock() {
            *slot = Some(clock);
        }
        self.tell_reopened(stream, &clock);
    }
}
