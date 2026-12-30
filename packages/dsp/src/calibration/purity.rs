use std::f64::consts::TAU;

use super::{
    frames::{to_f64, to_index},
    schedule::{CLICK_FREQUENCY, envelope},
};
use crate::render::js_round;

const TONE_SECONDS: f64 = 0.04;
const CUT_SHORT_SECONDS: f64 = 0.005;
const CLICK_TONE: f64 = 0.5;

pub(super) const fn is_click(tone: f64) -> bool {
    tone >= CLICK_TONE
}

pub(super) fn tone_length(sample_rate: f64) -> f64 {
    js_round(TONE_SECONDS * sample_rate)
}

pub(super) fn tone_share(heard: &[f32], sample_rate: f64) -> f64 {
    let length = to_index(tone_length(sample_rate));
    let sound = &heard[..heard.len().min(length)];
    let as_played = likeness(sound, sample_rate, envelope);
    let cut_short = likeness(sound, sample_rate, |time| {
        libm::exp(-time / CUT_SHORT_SECONDS)
    });
    as_played.max(cut_short)
}

fn likeness(sound: &[f32], sample_rate: f64, fade: impl Fn(f64) -> f64) -> f64 {
    let turn = 2.0 * libm::cos(TAU * CLICK_FREQUENCY / sample_rate);
    let (mut last, mut before) = (0.0, 0.0);
    let (mut power, mut faded) = (0.0, 0.0);
    for (index, sample) in sound.iter().enumerate() {
        let value = f64::from(*sample);
        let gain = fade(to_f64(index) / sample_rate);
        (last, before) = (value * gain + turn * last - before, last);
        power += value * value;
        faded += gain * gain;
    }
    if power > 0.0 {
        let tone = last * last + before * before - turn * last * before;
        2.0 * tone / (power * faded)
    } else {
        0.0
    }
}
