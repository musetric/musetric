use std::{
    sync::{Arc, atomic::Ordering},
    thread,
    time::Duration,
};

use crate::{
    Callback,
    aaudio::{AudioError, Faults, Granted, Output, Request, Sharing, monotonic_nanos},
    messenger::{Clock, Page, Shared},
};

const SAMPLE_RATE: i32 = 48_000;
const CHANNELS: i32 = 2;
const START_BURSTS: i32 = 2;
const PERIOD: Duration = Duration::from_millis(20);

pub(crate) enum Opened {
    Running(Granted),
    Refused(String),
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of the stream is far below the f64 mantissa"
)]
const fn frames_to_f64(frames: i64) -> f64 {
    frames as f64
}

fn open(callback: Box<Callback>, faults: &Arc<Faults>) -> Result<Output, String> {
    let mut held = callback;
    let mut reasons = Vec::new();
    for sharing in [Sharing::Exclusive, Sharing::Shared] {
        let request = Request {
            sample_rate: SAMPLE_RATE,
            sharing,
            device_id: None,
        };
        match Output::open(&request, held, Arc::clone(faults), thread::current()) {
            Ok(output) => return Ok(output),
            Err((error, back)) => {
                reasons.push(error.to_string());
                held = back;
            }
        }
    }
    Err(reasons.join("; "))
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
        let mut output = match open(callback, &faults) {
            Ok(output) => output,
            Err(reason) => {
                opened(Opened::Refused(reason));
                return;
            }
        };
        if let Some(reason) = refusal(&output.granted) {
            output.close();
            opened(Opened::Refused(reason));
            return;
        }
        let burst = output.granted.burst_frames;
        if let Err(error) = output.set_buffer_frames(START_BURSTS * burst) {
            self.page.failed(&error.to_string());
        }
        if let Err(error) = output.start() {
            output.close();
            opened(Opened::Refused(error.to_string()));
            return;
        }
        opened(Opened::Running(output.granted));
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
            self.publish(&output, counts);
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

    fn publish(&self, output: &Output, counts: Counts) {
        let Some(stamp) = output.timestamp() else {
            return;
        };
        let clock = Clock {
            frame: frames_to_f64(stamp.frame),
            nanos: stamp.nanos,
            written: frames_to_f64(output.frames_written()),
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
