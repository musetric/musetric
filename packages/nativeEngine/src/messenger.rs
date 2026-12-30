use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::Sender,
    },
    thread,
    time::Duration,
};

use musetric_dsp::{
    page_window::Window,
    player::words::{self, Recorded},
};

use crate::{
    Events, Refusal,
    calibration::{Listener, Notice},
    output::{Started, nanos_to_frames, time_between},
    pages::{Data, Order},
    remote::{Follower, Heard},
    route::RouteChange,
    stream::Choice,
    take::Recorder,
};

const PERIOD: Duration = Duration::from_millis(5);
const CLOCK_PERIOD: Duration = Duration::from_millis(100);
const MOVED_FRAMES: f64 = 240.0;
const WORDS_RESERVE: usize = 4_096;
pub(crate) const AUDIO_THREAD_FAILED: &str = "the native engine's audio thread failed";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clock {
    pub frame: f64,
    pub nanos: i64,
    pub written: f64,
    pub read_nanos: i64,
    pub ahead: f64,
    pub xruns: i32,
    pub allocations: u32,
    pub buffer_frames: i32,
    pub burst_frames: i32,
    pub processed: bool,
    pub stand: Option<f64>,
    pub opening: u64,
}

impl Clock {
    fn heard_at(&self, nanos: i64) -> f64 {
        self.frame + nanos_to_frames(nanos - self.nanos)
    }

    fn has_left(&self, before: &Self) -> bool {
        (self.frame - before.heard_at(self.nanos)).abs() > MOVED_FRAMES
    }

    fn is_news(&self, before: &Self) -> bool {
        self.has_left(before) || self.stand != before.stand
    }
}

#[must_use]
pub fn non_finite_name(word: f64) -> Option<&'static str> {
    if word.is_finite() {
        None
    } else if word.is_nan() {
        Some("NaN")
    } else if word > 0.0 {
        Some("Infinity")
    } else {
        Some("-Infinity")
    }
}

pub trait Page: Send + Sync {
    fn events(&self, words: &[f64]);
    fn failed(&self, reason: &str);
    fn clock(&self, clock: &Clock);
    fn reopened(&self, report: &str);
    fn closed(&self, reason: &str);
    fn route_changed(&self, change: RouteChange);
    fn ask(&self, number: u64);
    fn input_level(&self, level: f64);
    fn calibrated(&self, notice: &Notice, latency_frames: Option<f64>);
    fn heard(&self, _chunk: &[u8]) {}
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct Noted {
    pub(crate) notices: Mutex<Vec<Notice>>,
    pub(crate) chunks: Mutex<Vec<Vec<u8>>>,
}

#[cfg(test)]
impl Page for Noted {
    fn events(&self, _: &[f64]) {}

    fn failed(&self, _: &str) {}

    fn clock(&self, _: &Clock) {}

    fn reopened(&self, _: &str) {}

    fn closed(&self, _: &str) {}

    fn route_changed(&self, _: RouteChange) {}

    fn ask(&self, _: u64) {}

    fn input_level(&self, _: f64) {}

    fn calibrated(&self, notice: &Notice, _: Option<f64>) {
        self.notices
            .lock()
            .expect("nothing panicked")
            .push(notice.clone());
    }

    fn heard(&self, chunk: &[u8]) {
        self.chunks
            .lock()
            .expect("nothing panicked")
            .push(chunk.to_vec());
    }
}

#[derive(Default)]
pub(crate) struct Told {
    pub(crate) clock: Option<Clock>,
    pub(crate) report: Option<String>,
}

#[derive(Default)]
pub struct Shared {
    pub(crate) choice: Mutex<Option<Choice>>,
    pub(crate) told: Mutex<Told>,
    pub started: Mutex<Option<Started>>,
    pub quit: AtomicBool,
    pub listening: AtomicBool,
    pub monitoring: AtomicBool,
    pub voice_waits: AtomicBool,
    pub openings: AtomicU64,
    pub answered: AtomicU64,
    pub take_frames: AtomicU64,
}

impl Shared {
    pub(crate) fn clock(&self) -> Option<Clock> {
        self.told.lock().ok()?.clock
    }
}

pub struct Messenger {
    pub events: Events,
    pub data: Arc<Mutex<Data>>,
    pub page: Arc<dyn Page>,
    pub orders: Sender<Order>,
    pub shared: Arc<Shared>,
    pub(crate) follower: Option<Follower>,
    pub(crate) clock_nanos: fn() -> i64,
    pub(crate) recorder: Recorder,
    pub(crate) listener: Listener,
}

impl Messenger {
    pub fn run(mut self) {
        let mut read = Vec::with_capacity(WORDS_RESERVE);
        let mut posted = Vec::with_capacity(WORDS_RESERVE);
        let mut clocked = (self.clock_nanos)();
        let mut last_clock = None;
        let mut lost_refusals = 0;
        while !self.shared.quit.load(Ordering::Acquire) {
            thread::sleep(PERIOD);
            read.clear();
            let failed = self.events.read(&mut read);
            let now = (self.clock_nanos)();
            let due = time_between(clocked, now) >= CLOCK_PERIOD;
            self.post_clock(due, &mut last_clock);
            if due || !read.is_empty() {
                self.tell_card(&read, now);
            }
            posted.clear();
            if !self.split(&read, &mut posted) {
                self.page.failed("the engine posted words it does not know");
            }
            if !posted.is_empty() {
                self.page.events(&posted);
            }
            if failed {
                self.post_failure();
                self.recorder.fail();
                self.listener.fail();
            }
            self.recorder.step();
            self.listener.step();
            self.listener.step_tap(self.shared.clock().as_ref());
            if due {
                clocked = now;
                self.post_refusals(&mut lost_refusals);
            }
        }
    }

    fn tell_card(&mut self, events: &[f64], now: i64) {
        let heard = Heard {
            events,
            song: self.song(),
            output_frame: self.shared.clock().map(|clock| clock.heard_at(now)),
        };
        if let Some(follower) = &mut self.follower {
            follower.follow(&heard);
        }
    }

    fn song(&self) -> Option<f64> {
        self.data.lock().ok().and_then(|data| data.control.song())
    }

    fn post_failure(&mut self) {
        if let Some(follower) = &mut self.follower {
            follower.stop();
        }
        let lost = self.events.lost_words();
        if lost == 0 {
            self.page.failed(AUDIO_THREAD_FAILED);
        } else {
            self.page.failed(&format!(
                "{AUDIO_THREAD_FAILED}, and {lost} words of its events were lost"
            ));
        }
    }

    fn post_refusals(&self, lost_before: &mut usize) {
        let Ok(mut data) = self.data.lock() else {
            self.page.failed("the native engine's data are poisoned");
            return;
        };
        let refusals = data.control.take_refusals();
        let lost_now = data.control.lost_refusals();
        drop(data);
        let lost = lost_now.saturating_sub(*lost_before);
        *lost_before = lost_now;
        if refusals.is_empty() && lost == 0 {
            return;
        }
        let mut named: Vec<String> = refusals.iter().map(name_refusal).collect();
        if lost > 0 {
            named.push(format!("{lost} more"));
        }
        self.page
            .failed(&format!("the native engine refused {}", named.join(", ")));
    }

    fn post_clock(&self, due: bool, last: &mut Option<Clock>) {
        let Ok(mut told) = self.shared.told.lock() else {
            return;
        };
        let clock = told.clock;
        let report = told.report.take();
        drop(told);
        if let Some(found) = &report {
            self.page.reopened(found);
        }
        let news = |found: &Clock| last.is_none_or(|before| found.is_news(&before));
        if let Some(found) = clock.filter(|found| due || report.is_some() || news(found)) {
            self.page.clock(&found);
            *last = Some(found);
        }
    }

    fn split(&mut self, read: &[f64], posted: &mut Vec<f64>) -> bool {
        let mut at = 0;
        while at < read.len() {
            let Some(length) = words::event_length(&read[at..]) else {
                return false;
            };
            if !self.route(&read[at..at + length], posted) {
                return false;
            }
            at += length;
        }
        true
    }

    fn route(&mut self, event: &[f64], posted: &mut Vec<f64>) -> bool {
        if let Some(recorded) = words::recorded(event) {
            if matches!(recorded, Recorded::Flushed { .. }) {
                posted.extend_from_slice(event);
            }
            return self.recorder.hear(recorded);
        }
        let Some((frame, loop_span)) = words::window_request(event) else {
            posted.extend_from_slice(event);
            return true;
        };
        let window = Window { frame, loop_span };
        self.orders.send(Order::Window(window)).is_ok()
    }
}

fn name_refusal(refusal: &Refusal) -> String {
    match refusal {
        Refusal::Track(track) => format!("the layout of the track {track}"),
        Refusal::Page(shape) => format!("the page {} of the track {}", shape.index, shape.track),
    }
}
