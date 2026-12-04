use std::{
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use crate::{
    messenger::{Clock, Page, Shared},
    output::{AudioThread, Failure, Output, SAMPLE_RATE, Started, frames_to_f64, nanos_to_frames},
};

const PERIOD: Duration = Duration::from_millis(20);
const POSITION_WAIT: Duration = Duration::from_millis(500);
const POSITION_POLL: Duration = Duration::from_millis(2);
const LONGEST_CHECK: Duration = Duration::from_millis(100);
const REOPEN_WAIT: Duration = Duration::from_secs(2);
const REOPEN_PAUSE: Duration = Duration::from_millis(20);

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

struct Loss {
    reason: String,
    at: Instant,
    told: Option<Instant>,
    brief_streams: u32,
}

impl Loss {
    fn now(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            at: Instant::now(),
            told: None,
            brief_streams: 0,
        }
    }

    fn again(self) -> Option<Self> {
        let sounded = self.told.map_or(Duration::ZERO, |told| told.elapsed());
        (sounded < REOPEN_WAIT).then(|| Self {
            at: self.at + sounded,
            told: None,
            brief_streams: self.brief_streams + 1,
            ..self
        })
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

struct Stream<O> {
    output: O,
    audio: AudioThread,
    failure: Failure,
    sounds: Instant,
    progress: Progress,
    base: f64,
    heard: Option<Heard>,
    earlier_underruns: i32,
    underruns: i32,
    passed: Vec<String>,
    lost: Option<Loss>,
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
}

impl OutputThread {
    pub(crate) fn run<O: Output>(self, opened: impl FnOnce(Result<(), String>)) {
        let mut stream = match self.open::<O>(None) {
            Ok(found) => found,
            Err(reason) => {
                opened(Err(reason));
                return;
            }
        };
        self.keep_started(&stream);
        opened(Ok(()));
        while !self.quits() {
            let Some(running) = self.keep_open(stream) else {
                return;
            };
            stream = running;
            stream.output.keep_fast(self.audio.load());
            self.follow_underruns(&mut stream);
            self.publish(&mut stream);
            thread::park_timeout(PERIOD);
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
        {
            match self.open_attempt(*attempt, heard, rest.is_empty()) {
                Ok(found) => return Ok(Stream { passed, ..found }),
                Err(reason) => passed.push(reason),
            }
            left = rest;
        }
        Err(passed.join("; "))
    }

    fn open_attempt<O: Output>(
        &self,
        attempt: O::Attempt,
        heard: Option<Heard>,
        last: bool,
    ) -> Result<Stream<O>, String> {
        let audio = self.audio.next_turn();
        let failure = Failure::of_this_thread();
        let output = O::open(attempt, audio.clone(), failure.clone())?;
        if (!last || heard.is_some())
            && let Err(reason) = self.wait_position(&output, &failure, heard)
            && (!last || failure.code().is_some())
        {
            return Err(reason);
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

    fn keep_open<O: Output>(&self, stream: Stream<O>) -> Option<Stream<O>> {
        match stream.loss() {
            Some(reason) => self.reopen(stream, reason),
            None => Some(stream),
        }
    }

    fn reopen<O: Output>(&self, stream: Stream<O>, mut reason: String) -> Option<Stream<O>> {
        let earlier_underruns = stream.all_underruns();
        let heard = stream.heard;
        let again = stream.lost.and_then(Loss::again);
        let mut lost = again.unwrap_or_else(|| Loss::now(reason.as_str()));
        let mut waits = lost.brief_streams > 0;
        let mut tried = lost.brief_streams > 1;
        stream.audio.leave_turn();
        drop(stream.output);
        while !self.quits() {
            if tried && lost.at.elapsed() >= REOPEN_WAIT {
                self.close_until_play::<O>(heard, &format!("{}, and then {reason}", lost.reason));
                lost = Loss::now("the output was closed");
            } else if waits {
                self.pass_pause::<O>(heard);
            }
            match self.open(heard) {
                Ok(found) => {
                    let next = Stream {
                        earlier_underruns,
                        lost: Some(lost),
                        ..found
                    };
                    self.keep_started(&next);
                    return Some(next);
                }
                Err(failed) => reason = failed,
            }
            waits = true;
            tried = true;
        }
        None
    }

    fn close_until_play<O: Output>(&self, heard: Option<Heard>, reason: &str) {
        if self.audio.plays() {
            self.audio.pause();
            self.page.closed(reason);
        }
        while !self.quits() && !self.audio.plays() {
            self.pass_pause::<O>(heard);
            self.audio.pass_quantum();
        }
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

    fn tell_reopened<O: Output>(&self, stream: &mut Stream<O>) -> bool {
        let Some(mut lost) = stream.lost.take_if(|lost| lost.told.is_none()) else {
            return false;
        };
        let in_all = if lost.brief_streams > 0 {
            " in all"
        } else {
            ""
        };
        self.page.reopened(&format!(
            "{}, and the sound came back in {} ms{in_all} through {}",
            lost.reason,
            stream.sounds.duration_since(lost.at).as_millis(),
            stream.started().describe()
        ));
        lost.told = Some(Instant::now());
        stream.lost = Some(lost);
        true
    }

    fn publish<O: Output>(&self, stream: &mut Stream<O>) {
        let found = stream.output.position();
        stream.progress.follow(found.map(|position| position.frame));
        let Some(position) = found else {
            return;
        };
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
        let reopened = self.tell_reopened(stream);
        if let Ok(mut slot) = self.shared.clock.lock() {
            *slot = Some(clock);
        }
        if reopened {
            self.page.clock(&clock);
        }
    }
}
