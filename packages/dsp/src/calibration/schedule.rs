use std::f64::consts::PI;

use super::frames::{to_f64, to_index, to_sample};
use crate::render::js_round;

pub const CLICK_COUNT: usize = 5;
pub const CLICK_FREQUENCY: f64 = 1800.0;

const CLICK_DELAY_SECONDS: f64 = 0.25;
const CLICK_INTERVAL_SECONDS: f64 = 1.0;
const CLICK_TAIL_SECONDS: f64 = 1.1;
const CLICK_DURATION_SECONDS: f64 = 0.08;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Schedule {
    pub click_frames: [f64; CLICK_COUNT],
    pub end_frame: f64,
}

#[must_use]
pub fn schedule(now: f64, sample_rate: f64) -> Schedule {
    let click_time = now + CLICK_DELAY_SECONDS;
    let click_frames = std::array::from_fn(|index| {
        js_round((click_time + to_f64(index) * CLICK_INTERVAL_SECONDS) * sample_rate)
    });
    let end_frame = click_frames[CLICK_COUNT - 1] + js_round(CLICK_TAIL_SECONDS * sample_rate);
    Schedule {
        click_frames,
        end_frame,
    }
}

#[must_use]
pub const fn seconds() -> f64 {
    CLICK_DELAY_SECONDS + to_f64(CLICK_COUNT - 1) * CLICK_INTERVAL_SECONDS + CLICK_TAIL_SECONDS
}

#[must_use]
pub(super) fn first_click_frames(sample_rate: f64) -> f64 {
    js_round(CLICK_DELAY_SECONDS * sample_rate)
}

#[must_use]
pub(super) fn click_offset(index: usize, sample_rate: f64) -> f64 {
    js_round(to_f64(index) * CLICK_INTERVAL_SECONDS * sample_rate)
}

#[must_use]
pub fn longest_window(sample_rate: f64) -> usize {
    let interval = js_round(CLICK_INTERVAL_SECONDS * sample_rate) + 1.0;
    to_index(interval.max(js_round(CLICK_TAIL_SECONDS * sample_rate)))
}

pub(super) fn tone(sample_rate: f64, phase: f64) -> Vec<f32> {
    let length = to_index(js_round(sample_rate * CLICK_DURATION_SECONDS));
    let frames = to_f64(length);
    (0..length)
        .map(|index| {
            let at = to_f64(index);
            let time = at / sample_rate;
            let progress = at / frames;
            let envelope = (1.0 - progress) * (1.0 - progress);
            to_sample(libm::sin(time * PI * 2.0 * CLICK_FREQUENCY + phase) * envelope)
        })
        .collect()
}

#[must_use]
pub fn click(sample_rate: f64) -> Vec<f32> {
    tone(sample_rate, 0.0)
}
