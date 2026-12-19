use std::{num::NonZero, thread::available_parallelism};

use musetric_dsp::{CHANNELS, cancel::take_out_song};

const FULL_SCALE: f32 = 32768.0;
const LOST_FRAMES: usize = 32;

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

fn stretches(length: usize, holds: impl Fn(usize) -> bool) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut index = 0;
    while index < length {
        let start = index;
        while index < length && holds(index) {
            index += 1;
        }
        if index == start {
            index += 1;
        } else {
            found.push((start, index));
        }
    }
    found
}

pub(super) fn clean_run(sung: &[i16], played: &[i16], sample_rate: u32) -> Vec<i16> {
    let take: Vec<f32> = sung.iter().copied().map(to_float).collect();
    let speaker: Vec<[f32; CHANNELS]> = played
        .as_chunks::<CHANNELS>()
        .0
        .iter()
        .map(|pair| pair.map(to_float))
        .collect();
    let mut cleaned: Vec<i16> = take_out_song(&take, &speaker, sample_rate, threads())
        .into_iter()
        .map(to_sample)
        .collect();
    for (start, end) in stretches(sung.len(), |index| sung[index] == 0) {
        if end - start >= LOST_FRAMES {
            cleaned[start..end].fill(0);
        }
    }
    cleaned
}

#[cfg(test)]
mod tests {
    use super::clean_run;

    fn hiss(length: usize, seed: u64) -> Vec<i16> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                i16::try_from((state >> 52) % 2_001).unwrap_or(0) - 1_000
            })
            .collect()
    }

    #[test]
    fn keeps_what_the_microphone_lost_silent() {
        let mut sung = hiss(48_000, 4);
        sung[10_000..20_000].fill(0);
        let played: Vec<i16> = hiss(96_000, 5);

        let cleaned = clean_run(&sung, &played, 48_000);

        assert_eq!(cleaned.len(), sung.len());
        assert!(cleaned[10_000..20_000].iter().all(|sample| *sample == 0));
    }
}
