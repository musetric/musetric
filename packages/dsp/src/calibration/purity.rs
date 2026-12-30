use std::f64::consts::TAU;

use super::{
    frames::{to_f64, to_index},
    schedule::CLICK_FREQUENCY,
};
use crate::render::js_round;

const TONE_SECONDS: f64 = 0.04;
const CLICK_TONE: f64 = 0.5;

pub(super) const fn is_click(tone: f64) -> bool {
    tone >= CLICK_TONE
}

pub(super) fn tone_share(heard: &[f32], sample_rate: f64) -> f64 {
    let length = to_index(js_round(TONE_SECONDS * sample_rate));
    let sound = &heard[..heard.len().min(length)];
    let turn = 2.0 * libm::cos(TAU * CLICK_FREQUENCY / sample_rate);
    let (mut last, mut before, mut power) = (0.0, 0.0, 0.0);
    for sample in sound {
        let value = f64::from(*sample);
        (last, before) = (value + turn * last - before, last);
        power += value * value;
    }
    if power > 0.0 {
        let tone = last * last + before * before - turn * last * before;
        2.0 * tone / (power * to_f64(sound.len()))
    } else {
        0.0
    }
}
