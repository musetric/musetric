use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::Sender,
    },
    thread,
    time::{Duration, Instant},
};

use musetric_dsp::{page_window::Window, player::words};

use crate::{
    Events, Refusal,
    output::Started,
    pages::{Data, Order},
};

const PERIOD: Duration = Duration::from_millis(5);
const CLOCK_PERIOD: Duration = Duration::from_millis(100);
const WORDS_RESERVE: usize = 4_096;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Clock {
    pub frame: f64,
    pub nanos: i64,
    pub written: f64,
    pub read_nanos: i64,
    pub xruns: i32,
    pub allocations: u32,
    pub buffer_frames: i32,
    pub burst_frames: i32,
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
}

#[derive(Default)]
pub struct Shared {
    pub clock: Mutex<Option<Clock>>,
    pub started: Mutex<Option<Started>>,
    pub quit: AtomicBool,
}

pub struct Messenger {
    pub events: Events,
    pub data: Arc<Mutex<Data>>,
    pub page: Arc<dyn Page>,
    pub orders: Sender<Order>,
    pub shared: Arc<Shared>,
}

impl Messenger {
    pub fn run(mut self) {
        let mut read = Vec::with_capacity(WORDS_RESERVE);
        let mut posted = Vec::with_capacity(WORDS_RESERVE);
        let mut clocked = Instant::now();
        let mut lost_refusals = 0;
        while !self.shared.quit.load(Ordering::Acquire) {
            thread::sleep(PERIOD);
            read.clear();
            let failed = self.events.read(&mut read);
            posted.clear();
            if !self.split(&read, &mut posted) {
                self.page.failed("the engine posted words it does not know");
            }
            if !posted.is_empty() {
                self.page.events(&posted);
            }
            if failed {
                self.post_failure();
            }
            if clocked.elapsed() >= CLOCK_PERIOD {
                clocked = Instant::now();
                self.post_clock();
                self.post_refusals(&mut lost_refusals);
            }
        }
    }

    fn post_failure(&self) {
        let lost = self.events.lost_words();
        if lost == 0 {
            self.page.failed("the native engine's audio thread failed");
        } else {
            self.page.failed(&format!(
                "the native engine's audio thread failed, and {lost} words of its events were lost"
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

    fn post_clock(&self) {
        let clock = self.shared.clock.lock().ok().and_then(|found| *found);
        if let Some(found) = clock {
            self.page.clock(&found);
        }
    }

    fn split(&self, read: &[f64], posted: &mut Vec<f64>) -> bool {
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

    fn route(&self, event: &[f64], posted: &mut Vec<f64>) -> bool {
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
