use std::{num::NonZero, thread::available_parallelism};

use musetric_dsp::{CHANNELS, cancel::take_out_song};

const FULL_SCALE: f32 = 32768.0;

fn to_float(sample: i16) -> f32 {
    f32::from(sample) / FULL_SCALE
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sample is rounded and clamped to the range of a sample"
)]
fn to_sample(value: f32) -> i16 {
    (value * FULL_SCALE)
        .round()
        .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

fn threads() -> usize {
    available_parallelism().map_or(1, |count| NonZero::get(count).saturating_sub(1).max(1))
}

pub(super) fn clean_run(sung: &[i16], played: &[i16], sample_rate: u32) -> Vec<i16> {
    let take: Vec<f32> = sung.iter().copied().map(to_float).collect();
    let speaker: Vec<[f32; CHANNELS]> = played
        .as_chunks::<CHANNELS>()
        .0
        .iter()
        .map(|pair| pair.map(to_float))
        .collect();
    take_out_song(&take, &speaker, sample_rate, threads())
        .into_iter()
        .map(to_sample)
        .collect()
}
