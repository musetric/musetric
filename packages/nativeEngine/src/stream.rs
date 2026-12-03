use std::{
    sync::{Arc, atomic::Ordering},
    thread,
    time::{Duration, Instant},
};

use crate::{
    Callback,
    aaudio::{AudioError, Faults, Granted, Layout, Output, Request, Sharing, monotonic_nanos},
    messenger::{Clock, Page, Shared},
};

const SAMPLE_RATE: i32 = 48_000;
const CHANNELS: i32 = 2;
const START_BURSTS: i32 = 2;
const PERIOD: Duration = Duration::from_millis(20);
const STAMP_WAIT: Duration = Duration::from_millis(500);
const STAMP_POLL: Duration = Duration::from_millis(10);

#[derive(Clone, Copy)]
struct Attempt {
    sharing: Sharing,
    layout: Layout,
    low_latency: bool,
    needs_stamp: bool,
}

const ATTEMPTS: [Attempt; 3] = [
    Attempt {
        sharing: Sharing::Exclusive,
        layout: Layout::StereoMask,
        low_latency: true,
        needs_stamp: true,
    },
    Attempt {
        sharing: Sharing::Shared,
        layout: Layout::ChannelCount,
        low_latency: true,
        needs_stamp: true,
    },
    Attempt {
        sharing: Sharing::Shared,
        layout: Layout::ChannelCount,
        low_latency: false,
        needs_stamp: false,
    },
];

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

fn refusal(granted: &Granted) -> Option<String> {
    if granted.sample_rate != SAMPLE_RATE {
        return Some(format!(
            "the output plays at {} Hz, not the {SAMPLE_RATE} Hz of every master, and the engine has no resampler at its output",
            granted.sample_rate
        ));
    }
    if granted.channels != CHANNELS || !granted.float {
        return Some(format!(
            "the output gave {} channels of {}, not two channels of floats",
            granted.channels,
            if granted.float { "floats" } else { "integers" }
        ));
    }
    None
}

fn stamped_within(output: &Output, wait: Duration) -> bool {
    let started = Instant::now();
    while started.elapsed() < wait {
        if output.timestamp().is_some() {
            return true;
        }
        thread::sleep(STAMP_POLL);
    }
    false
}

enum Tried {
    Started(Output),
    Passed(Box<Callback>, String),
}

fn try_attempt(attempt: Attempt, callback: Box<Callback>, faults: &Arc<Faults>) -> Tried {
    let request = Request {
        sample_rate: SAMPLE_RATE,
        sharing: attempt.sharing,
        layout: attempt.layout,
        low_latency: attempt.low_latency,
        device_id: None,
    };
    let mut output = match Output::open(&request, callback, Arc::clone(faults), thread::current()) {
        Ok(output) => output,
        Err((error, back)) => return Tried::Passed(back, error.to_string()),
    };
    if let Some(reason) = refusal(&output.granted) {
        return Tried::Passed(output.close(), reason);
    }
    let burst = output.granted.burst_frames;
    if let Err(error) = output.set_buffer_frames(START_BURSTS * burst) {
        return Tried::Passed(output.close(), error.to_string());
    }
    if let Err(error) = output.start() {
        return Tried::Passed(output.close(), error.to_string());
    }
    if attempt.needs_stamp && !stamped_within(&output, STAMP_WAIT) {
        let reason = format!(
            "{:?} {} gave no timestamp within {} ms",
            output.granted.sharing,
            if output.granted.mmap == Some(true) {
                "MMAP"
            } else {
                "Legacy"
            },
            STAMP_WAIT.as_millis()
        );
        return Tried::Passed(output.close(), reason);
    }
    Tried::Started(output)
}

fn open(
    callback: Box<Callback>,
    faults: &Arc<Faults>,
) -> Result<(Output, f64, Vec<String>), String> {
    let mut held = callback;
    let mut passed = Vec::new();
    for attempt in ATTEMPTS {
        let base = held.delivered();
        match try_attempt(attempt, held, faults) {
            Tried::Started(output) => return Ok((output, base, passed)),
            Tried::Passed(back, reason) => {
                passed.push(reason);
                held = back;
            }
        }
    }
    Err(passed.join("; "))
}

#[derive(Clone, Copy)]
struct Counts {
    xruns: i32,
    burst: i32,
    allocations: u32,
}

pub(crate) struct OutputThread {
    pub(crate) shared: Arc<Shared>,
    pub(crate) page: Arc<dyn Page>,
}

impl OutputThread {
    pub(crate) fn run(self, callback: Box<Callback>, opened: impl FnOnce(Opened)) {
        let faults = Arc::new(Faults::default());
        let (mut output, base, passed) = match open(callback, &faults) {
            Ok(found) => found,
            Err(reason) => {
                opened(Opened::Refused(reason));
                return;
            }
        };
        let burst = output.granted.burst_frames;
        opened(Opened::Running(Started {
            granted: output.granted,
            passed,
        }));
        let mut xruns = 0;
        while !self.shared.quit.load(Ordering::Acquire) {
            thread::park_timeout(PERIOD);
            if let Some(code) = faults.error() {
                self.page.failed(
                    &AudioError {
                        call: "the output's stream",
                        code,
                    }
                    .to_string(),
                );
                break;
            }
            let now = output.xruns();
            if now > xruns {
                xruns = now;
                self.grow(&mut output, burst);
            }
            let counts = Counts {
                xruns,
                burst,
                allocations: faults.allocations(),
            };
            self.publish(&output, base, counts);
        }
        output.close();
    }

    fn grow(&self, output: &mut Output, burst: i32) {
        let wider = output.granted.buffer_frames + burst;
        if wider <= output.granted.capacity_frames
            && let Err(error) = output.set_buffer_frames(wider)
        {
            self.page.failed(&error.to_string());
        }
    }

    fn publish(&self, output: &Output, base: f64, counts: Counts) {
        let Some(stamp) = output.timestamp() else {
            return;
        };
        let clock = Clock {
            frame: base + frames_to_f64(stamp.frame),
            nanos: stamp.nanos,
            written: base + frames_to_f64(output.frames_written()),
            read_nanos: monotonic_nanos(),
            xruns: counts.xruns,
            allocations: counts.allocations,
            buffer_frames: output.buffer_frames(),
            burst_frames: counts.burst,
        };
        if let Ok(mut slot) = self.shared.clock.lock() {
            *slot = Some(clock);
        }
    }
}
