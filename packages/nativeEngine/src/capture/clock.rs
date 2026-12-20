use std::sync::{Arc, atomic::Ordering};

use rtrb::{Consumer, Producer, RingBuffer};

use super::{Losses, Run, SECTIONS, Shared, section::Section};
use crate::place::{Place, Places, SETTLED};

const PLACES: usize = 64;
const NANOS_PER_SECOND: f64 = 1e9;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Moment {
    pub frame: f64,
    pub nanos: i64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Captured {
    pub run: Run,
    pub moment: Moment,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Posted {
    pub(super) run: u32,
    pub(super) place: Place,
}

pub(super) struct Link {
    pub(super) places: Consumer<Posted>,
    pub(super) opened: Consumer<Box<Section>>,
    pub(super) spent: Producer<Box<Section>>,
}

pub struct CaptureClock {
    shared: Arc<Shared>,
    run: Run,
    next: Option<Run>,
    places: Places,
    posted: Producer<Posted>,
    begun: Producer<Box<Section>>,
    left: Consumer<Box<Section>>,
    sections: usize,
    opening: Option<u64>,
}

impl CaptureClock {
    pub(super) fn open(run: Run, shared: Arc<Shared>) -> (Self, Link) {
        let (posted, places) = RingBuffer::new(PLACES);
        let (begun, opened) = RingBuffer::new(SECTIONS);
        let (spent, left) = RingBuffer::new(SECTIONS);
        let clock = Self {
            shared,
            run,
            next: None,
            places: Places::new(SETTLED),
            posted,
            begun,
            left,
            sections: 1,
            opening: None,
        };
        let link = Link {
            places,
            opened,
            spent,
        };
        (clock, link)
    }

    pub fn follow(&mut self, heard: Moment, captured: Captured) {
        let Captured { run, moment } = captured;
        if !self.reaches(run) {
            return;
        }
        let passed = nanos_between(moment.nanos, heard.nanos) / NANOS_PER_SECOND;
        let frame = moment.frame + passed * f64::from(run.rate);
        let start = heard.frame - frame / run.step();
        if let Some(place) = self.places.follow(heard.frame, start) {
            let posted = Posted {
                run: run.number,
                place,
            };
            self.posted.push(posted).ok();
        }
    }

    pub fn meet_opening(&mut self, opening: u64) {
        if self
            .opening
            .replace(opening)
            .is_some_and(|last| last != opening)
        {
            self.places.begin_line();
        }
    }

    pub fn move_round_trip(&self, latency_frames: f64) {
        self.shared
            .latency_frames
            .store(latency_frames.to_bits(), Ordering::Release);
    }

    #[must_use]
    pub fn is_ready(&self) -> bool {
        self.shared.ready.load(Ordering::Acquire)
    }

    #[must_use]
    pub fn is_sounding(&self) -> bool {
        self.shared.sounding.load(Ordering::Relaxed)
    }

    #[must_use]
    pub fn is_freed(&self) -> bool {
        Arc::strong_count(&self.shared) == 1
    }

    #[must_use]
    pub fn losses(&self) -> Losses {
        Losses {
            lost_frames: self.shared.lost_frames.load(Ordering::Relaxed),
            silent_frames: self.shared.silent_frames.load(Ordering::Relaxed),
            late_frames: self.shared.late_frames.load(Ordering::Relaxed),
            jumps: self.shared.jumps.load(Ordering::Relaxed),
            clamped_frames: self.shared.clamped_frames.load(Ordering::Relaxed),
            broken_frames: self.shared.broken_frames.load(Ordering::Relaxed),
        }
    }

    fn reaches(&mut self, run: Run) -> bool {
        while self.left.pop().is_ok() {
            self.sections -= 1;
        }
        if run.number > self.run.number {
            if self.next != Some(run) && !self.open_section(run) {
                return false;
            }
            self.run = run;
            self.next = None;
            self.places = Places::new(if self.is_ready() { 1 } else { SETTLED });
        }
        if self.next.is_none() {
            let next = Run {
                number: self.run.number + 1,
                ..self.run
            };
            self.next = self.open_section(next).then_some(next);
        }
        run == self.run
    }

    fn open_section(&mut self, run: Run) -> bool {
        let opened =
            self.sections < SECTIONS && self.begun.push(Box::new(Section::new(run))).is_ok();
        self.sections += usize::from(opened);
        opened
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "two moments of one take are hours apart at most"
)]
const fn nanos_between(from: i64, to: i64) -> f64 {
    (to - from) as f64
}
