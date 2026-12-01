use std::f64::consts::PI;

use crate::render::js_round;

pub const CLICK_COUNT: usize = 5;
pub const CLICK_FREQUENCY: f64 = 1800.0;

const CLICK_DELAY_SECONDS: f64 = 0.25;
const CLICK_INTERVAL_SECONDS: f64 = 1.0;
const CLICK_TAIL_SECONDS: f64 = 1.1;
const CLICK_DURATION_SECONDS: f64 = 0.08;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Schedule {
    pub click_time: f64,
    pub click_frames: [f64; CLICK_COUNT],
    pub end_frame: f64,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a click index and the frames of a click are far below the f64 mantissa"
)]
const fn to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the frames of a click are a small whole number"
)]
const fn to_frames(value: f64) -> usize {
    value as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a sample of the click is an f32, as an AudioBuffer holds it"
)]
const fn to_sample(value: f64) -> f32 {
    value as f32
}

#[must_use]
pub fn schedule(now: f64, sample_rate: f64) -> Schedule {
    let click_time = now + CLICK_DELAY_SECONDS;
    let click_frames = std::array::from_fn(|index| {
        js_round((click_time + to_f64(index) * CLICK_INTERVAL_SECONDS) * sample_rate)
    });
    let end_frame = click_frames[CLICK_COUNT - 1] + js_round(CLICK_TAIL_SECONDS * sample_rate);
    Schedule {
        click_time,
        click_frames,
        end_frame,
    }
}

#[must_use]
pub fn click(sample_rate: f64) -> Vec<f32> {
    let length = to_frames(js_round(sample_rate * CLICK_DURATION_SECONDS));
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
