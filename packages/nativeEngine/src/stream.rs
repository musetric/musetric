use std::{
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use crate::{
    Callback,
    messenger::{Clock, Page, Shared},
    output::{AudioThread, Failure, Granted, Output},
};

const PERIOD: Duration = Duration::from_millis(20);
const POSITION_WAIT: Duration = Duration::from_millis(500);
const POSITION_POLL: Duration = Duration::from_millis(10);

pub(crate) struct Started {
    pub(crate) granted: Granted,
    pub(crate) passed: Vec<String>,
}

pub(crate) enum Opened {
    Running(Started),
    Refused(String),
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of the stream is far below the f64 mantissa"
)]
const fn frames_to_f64(frames: i64) -> f64 {
    frames as f64
}

struct Stream<O> {
    output: O,
    failure: Failure,
    base: f64,
    underruns: i32,
    passed: Vec<String>,
}

impl<O: Output> Stream<O> {
    fn follow_underruns(&mut self) -> Result<(), String> {
        let now = self.output.underruns();
        if now <= self.underruns {
            return Ok(());
        }
        self.underruns = now;
        self.output.widen()
    }
}

fn wait_position<O: Output>(output: &O, failure: &Failure) -> Result<(), String> {
    let path = &output.granted().path;
    let started = Instant::now();
    loop {
        if let Some(code) = failure.code() {
            return Err(format!("{path}: {}", O::describe_failure(code)));
        }
        if output.position().is_some() {
            return Ok(());
        }
        if started.elapsed() >= POSITION_WAIT {
            return Err(format!(
                "{path} gave no position within {} ms",
                POSITION_WAIT.as_millis()
            ));
        }
        thread::sleep(POSITION_POLL);
    }
}

fn open_attempt<O: Output>(
    attempt: O::Attempt,
    audio: &AudioThread,
    failure: &Failure,
    last: bool,
) -> Result<O, String> {
    let output = O::open(attempt, audio.clone(), failure.clone())?;
    if !last {
        wait_position(&output, failure)?;
    }
    Ok(output)
}

fn open<O: Output>(audio: &AudioThread) -> Result<Stream<O>, String> {
    let mut passed = Vec::new();
    let mut left = O::ATTEMPTS;
    while let [attempt, rest @ ..] = left {
        let base = audio.delivered();
        let failure = Failure::of_this_thread();
        match open_attempt::<O>(*attempt, audio, &failure, rest.is_empty()) {
            Ok(output) => {
                return Ok(Stream {
                    output,
                    failure,
                    base,
                    underruns: 0,
                    passed,
                });
            }
            Err(reason) => passed.push(reason),
        }
        left = rest;
    }
    Err(passed.join("; "))
}

pub(crate) struct OutputThread {
    pub(crate) shared: Arc<Shared>,
    pub(crate) page: Arc<dyn Page>,
}

impl OutputThread {
    pub(crate) fn run<O: Output>(self, callback: Callback, opened: impl FnOnce(Opened)) {
        let audio = AudioThread::new(callback);
        let mut stream = match open::<O>(&audio) {
            Ok(found) => found,
            Err(reason) => {
                opened(Opened::Refused(reason));
                return;
            }
        };
        opened(Opened::Running(Started {
            granted: stream.output.granted().clone(),
            passed: stream.passed.clone(),
        }));
        while !self.shared.quit.load(Ordering::Acquire) {
            thread::park_timeout(PERIOD);
            if let Some(code) = stream.failure.code() {
                self.page.failed(&O::describe_failure(code));
                break;
            }
            if let Err(reason) = stream.follow_underruns() {
                self.page.failed(&reason);
            }
            self.publish(&stream, audio.allocations());
        }
    }

    fn publish<O: Output>(&self, stream: &Stream<O>, allocations: u32) {
        let Some(position) = stream.output.position() else {
            return;
        };
        let granted = stream.output.granted();
        let clock = Clock {
            frame: stream.base + frames_to_f64(position.frame),
            nanos: position.nanos,
            written: stream.base + frames_to_f64(position.written),
            read_nanos: position.written_nanos,
            xruns: stream.underruns,
            allocations,
            buffer_frames: granted.buffer_frames,
            burst_frames: granted.burst_frames,
        };
        if let Ok(mut slot) = self.shared.clock.lock() {
            *slot = Some(clock);
        }
    }
}
