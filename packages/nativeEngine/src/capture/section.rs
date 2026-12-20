use std::ops::Range;

use musetric_dsp::{capture::CaptureRing, gap::silent_frames};

use super::{Run, frames_of};
use crate::place::Place;

const STEER_SECONDS: f64 = 4.0;
const STEERED_SECONDS: f64 = 0.005;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Stored {
    pub(super) lost: f64,
    pub(super) silent: f64,
    pub(super) late: f64,
    pub(super) restarted: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Part {
    pub(super) silent: usize,
    pub(super) sounding: usize,
    pub(super) goes_on: bool,
}

pub(super) struct Section {
    pub(super) run: Run,
    pub(super) is_heard: bool,
    pub(super) is_closed: bool,
    place: Option<Place>,
    is_guessed: bool,
    ring: CaptureRing,
    position: Option<f64>,
    unheard: Option<Range<f64>>,
}

impl Section {
    pub(super) fn new(run: Run) -> Self {
        let mut ring = CaptureRing::new();
        ring.set_step(run.step());
        Self {
            run,
            is_heard: false,
            is_closed: false,
            place: None,
            is_guessed: false,
            ring,
            position: None,
            unheard: None,
        }
    }

    pub(super) const fn is_placed(&self) -> bool {
        self.place.is_some()
    }

    pub(super) const fn is_measured(&self) -> bool {
        self.place.is_some() && !self.is_guessed
    }

    pub(super) fn follow_on(&mut self, before: &Self, first: i64) {
        let Some(end) = before.lies_at(before.ring.held().end) else {
            return;
        };
        self.place = Some(Place {
            from: f64::NEG_INFINITY,
            start: end - frames_to_f64(first) / self.run.step(),
        });
        self.is_guessed = true;
    }

    pub(super) fn begins(&self) -> Option<f64> {
        self.lies_at(self.ring.held().start)
    }

    pub(super) fn lies_at(&self, frame: i64) -> Option<f64> {
        Some(self.place?.start + frames_to_f64(frame) / self.run.step())
    }

    pub(super) fn ended(&self, heard: f64) -> Option<f64> {
        let from = self.position.or_else(|| self.find(heard))?;
        let over = from - frames_to_f64(self.ring.held().end);
        (self.is_closed && over >= 0.0).then(|| heard - (over / self.run.step()).floor())
    }

    pub(super) fn holds(&self, frames: usize) -> bool {
        self.position.is_some_and(|position| {
            frames_to_f64(self.ring.held().end) - position > count_to_f64(frames) * self.run.step()
        })
    }

    pub(super) fn can_move_to(&self, place: Place, heard: f64) -> bool {
        self.place.is_none() || place.from <= heard
    }

    pub(super) fn move_to(&mut self, place: Place) -> bool {
        let moved = self.place.is_some_and(|known| place.from > known.from);
        if moved {
            self.leave();
        }
        self.place = Some(place);
        self.is_guessed = false;
        moved && self.is_heard
    }

    pub(super) fn leave_far(&mut self, heard: f64) -> bool {
        let reach = STEERED_SECONDS * f64::from(self.run.rate);
        let is_far = self
            .position
            .zip(self.find(heard))
            .is_some_and(|(position, target)| (target - position).abs() > reach);
        if is_far {
            self.leave();
        }
        is_far
    }

    pub(super) fn store(&mut self, frame: i64, samples: &[f32]) -> Stored {
        let held = self.ring.held();
        let goes_back = frame + frames_of(samples) <= held.end;
        let restarted = goes_back && !samples.is_empty() && !held.is_empty();
        if restarted {
            self.ring.clear();
            self.leave();
        }
        let known = self.ring.held().end;
        let missing = frames_to_f64(self.ring.write(frame, samples));
        let given = frames_to_f64(frame.max(known))..frames_to_f64(self.ring.held().end);
        let late = self.unheard.as_ref().map_or(0.0, |unheard| {
            given.end.min(unheard.end) - given.start.max(unheard.start)
        });
        Stored {
            lost: missing / self.run.step(),
            silent: silent_frames(missing) / self.run.step(),
            late: late.max(0.0) / self.run.step(),
            restarted,
        }
    }

    pub(super) fn render(&mut self, output: &mut [f32], heard: f64) -> Option<Part> {
        let target = self.find(heard)?;
        let before = self.position.take();
        let (from, ratio) = before.map_or_else(
            || (target, self.run.step()),
            |position| (position, self.steer(target - position)),
        );
        let held = self.ring.held();
        let silent = count_until(held.start, from, ratio).min(output.len());
        let until = count_until(held.end, from, ratio).min(output.len());
        let sounding = until - silent;
        let begun = from + ratio * count_to_f64(silent);
        let next = self.ring.render(&mut output[silent..until], begun, ratio);
        let passed = from + ratio * count_to_f64(output.len());
        self.is_heard |= sounding > 0;
        if sounding > 0 && (self.is_closed || until == output.len()) {
            self.position = Some(next);
        }
        if self.is_heard {
            let known = self.unheard.take().filter(|_| sounding == 0);
            let unheard_from = known.map_or(next, |unheard| unheard.start);
            self.unheard = Some(unheard_from..passed);
        }
        (sounding > 0).then_some(Part {
            silent,
            sounding,
            goes_on: before.is_some(),
        })
    }

    fn leave(&mut self) {
        self.position = None;
        self.unheard = None;
    }

    fn find(&self, heard: f64) -> Option<f64> {
        Some((heard - self.place?.start) * self.run.step())
    }

    fn steer(&self, error: f64) -> f64 {
        self.run.step() * (1.0 + error / (STEER_SECONDS * f64::from(self.run.rate)))
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a count below zero is none, and one above a quantum is cut to it"
)]
fn count_until(frame: i64, from: f64, ratio: f64) -> usize {
    ((frames_to_f64(frame) - from) / ratio).ceil() as usize
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of the device is far below the f64 mantissa"
)]
const fn frames_to_f64(frames: i64) -> f64 {
    frames as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a count of frames is one quantum at most"
)]
pub(super) const fn count_to_f64(count: usize) -> f64 {
    count as f64
}
