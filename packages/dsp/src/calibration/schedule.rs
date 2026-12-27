use std::f64::consts::PI;

use super::frames::{to_f64, to_index, to_sample};
use crate::render::js_round;

pub const CLICK_COUNT: usize = 5;
pub const CLICK_FREQUENCY: f64 = 1800.0;

const CLICK_DELAY_SECONDS: f64 = 0.25;
pub(super) const CLICK_INTERVAL_SECONDS: f64 = 1.0;
const CLICK_TAIL_SECONDS: f64 = 1.1;
const CLICK_DURATION_SECONDS: f64 = 0.08;

const SHORT_CLICK_SECONDS: f64 = 0.03;
const SHORT_CLICK_RISE_SECONDS: f64 = 0.0002;

struct Partial {
    frequency: f64,
    level: f64,
    fall_seconds: f64,
    phase: f64,
}

const SHORT_CLICK_PARTIALS: [Partial; 4] = [
    Partial {
        frequency: CLICK_FREQUENCY,
        level: 1.0,
        fall_seconds: 0.0042,
        phase: 0.4,
    },
    Partial {
        frequency: 2650.0,
        level: 0.55,
        fall_seconds: 0.003,
        phase: 1.9,
    },
    Partial {
        frequency: 3900.0,
        level: 0.4,
        fall_seconds: 0.002,
        phase: 4.1,
    },
    Partial {
        frequency: 5600.0,
        level: 0.22,
        fall_seconds: 0.0014,
        phase: 2.6,
    },
];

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
pub fn longest_window(sample_rate: f64) -> usize {
    let interval = js_round(CLICK_INTERVAL_SECONDS * sample_rate) + 1.0;
    to_index(interval.max(js_round(CLICK_TAIL_SECONDS * sample_rate)))
}

#[must_use]
pub fn click(sample_rate: f64) -> Vec<f32> {
    let length = to_index(js_round(sample_rate * CLICK_DURATION_SECONDS));
    let frames = to_f64(length);
    (0..length)
        .map(|index| {
            let at = to_f64(index);
            let time = at / sample_rate;
            let progress = at / frames;
            let envelope = (1.0 - progress) * (1.0 - progress);
            to_sample(libm::sin(time * PI * 2.0 * CLICK_FREQUENCY) * envelope)
        })
        .collect()
}

#[must_use]
pub fn short_click(sample_rate: f64) -> Vec<f32> {
    let length = to_index(js_round(sample_rate * SHORT_CLICK_SECONDS));
    let samples: Vec<f64> = (0..length)
        .map(|index| {
            let time = to_f64(index) / sample_rate;
            let rise = (time / SHORT_CLICK_RISE_SECONDS).min(1.0);
            let tones: f64 = SHORT_CLICK_PARTIALS
                .iter()
                .map(|partial| {
                    let turn = time * PI * 2.0 * partial.frequency + partial.phase;
                    partial.level * libm::sin(turn) * libm::exp(-time / partial.fall_seconds)
                })
                .sum();
            tones * rise
        })
        .collect();
    let peak = samples
        .iter()
        .fold(0.0, |most: f64, sample| most.max(sample.abs()));
    samples
        .iter()
        .map(|sample| to_sample(sample / peak))
        .collect()
}
