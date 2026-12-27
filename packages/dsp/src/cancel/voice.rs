use std::ops::Range;

use rustfft::num_complex::Complex32;

use super::{Spectra, narrow_weight};

const REACH: usize = 2;
const QUIET_SHARE: f64 = 0.02;
const OVER_QUIET: f64 = 4.0;
const BENT_SHARE: f64 = 0.03;
const FLOOR: f64 = 1e-24;
const LEFT_FLOOR: f32 = 1e-14;

#[expect(clippy::cast_precision_loss, reason = "only a few frames lie near one")]
fn near(powers: &[f64], frame: usize) -> f64 {
    let around = frame.saturating_sub(REACH)..(frame + REACH + 1).min(powers.len());
    let count = around.len() as f64;
    powers[around].iter().sum::<f64>() / count
}

fn weight(over: f64) -> f32 {
    narrow_weight(1.0 / (1.0 + over * over))
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the frame count is far below the f64 mantissa, and the share lies between 0 and 1"
)]
fn quiet(ratios: &[f64]) -> Option<f64> {
    let mut sorted: Vec<f64> = ratios
        .iter()
        .copied()
        .filter(|ratio| ratio.is_finite())
        .collect();
    sorted.sort_by(f64::total_cmp);
    let place = ((sorted.len().checked_sub(1)?) as f64 * QUIET_SHARE) as usize;
    sorted.get(place).copied()
}

pub(super) fn first_weights(spectra: &Spectra, band: &Range<usize>) -> Vec<f32> {
    let mut heard = vec![0.0_f64; spectra.length];
    let mut song = vec![0.0_f64; spectra.length];
    for bin in band.clone() {
        for (sum, value) in heard.iter_mut().zip(spectra.heard(bin)) {
            *sum += f64::from(value.norm_sqr());
        }
        for channel in 0..spectra.played.len() {
            for (sum, value) in song.iter_mut().zip(spectra.played_now(channel, bin)) {
                *sum += f64::from(value.norm_sqr());
            }
        }
    }
    let ratios: Vec<f64> = (0..spectra.length)
        .map(|frame| {
            let played = near(&song, frame);
            if spectra.lost[frame] || played <= FLOOR {
                f64::INFINITY
            } else {
                near(&heard, frame) / played
            }
        })
        .collect();
    let Some(quiet) = quiet(&ratios) else {
        return vec![0.0; spectra.length];
    };
    let base = quiet * OVER_QUIET + FLOOR;
    ratios.iter().map(|ratio| weight(ratio / base)).collect()
}

struct Frame {
    kept: f32,
    alone: f32,
    sung: f32,
}

#[expect(clippy::cast_precision_loss, reason = "only a few frames lie near one")]
fn frames(spectra: &Spectra, echo: &[Complex32], band: &Range<usize>) -> Vec<Frame> {
    let mut lefts = vec![0.0_f64; spectra.length];
    let mut songs = vec![0.0_f64; spectra.length];
    for bin in band.clone() {
        let line = &echo[bin * spectra.length..(bin + 1) * spectra.length];
        let sums = lefts.iter_mut().zip(&mut songs);
        for ((left, song), (heard, value)) in sums.zip(spectra.heard(bin).iter().zip(line)) {
            *left += f64::from((heard - value).norm_sqr());
            *song += f64::from(value.norm_sqr());
        }
    }
    (0..spectra.length)
        .map(|frame| {
            let bent = BENT_SHARE * near(&songs, frame) + FLOOR;
            let alone = weight(near(&lefts, frame) / bent);
            let count = REACH.min(frame) + 1 + REACH.min(spectra.length - 1 - frame);
            let kept = if spectra.lost[frame] { 0.0 } else { 1.0 };
            Frame {
                kept,
                alone: kept * alone,
                sung: (1.0 - alone) / count as f32,
            }
        })
        .collect()
}

pub(super) fn weights(spectra: &Spectra, echo: &[Complex32], band: &Range<usize>) -> Vec<f32> {
    let frames = frames(spectra, echo, band);
    let alone = frames.iter().map(|frame| frame.alone).sum::<f32>() + LEFT_FLOOR;
    let mut lefts = vec![0.0_f32; spectra.length + 2 * REACH];
    let mut weights = Vec::with_capacity(echo.len());
    for (bin, line) in echo.chunks(spectra.length).enumerate() {
        let values = spectra.heard(bin).iter().zip(line);
        for (left, (heard, value)) in lefts[REACH..].iter_mut().zip(values) {
            *left = (heard - value).norm_sqr();
        }
        let shares = lefts[REACH..].iter().zip(&frames);
        let bent = shares.map(|(left, frame)| left * frame.alone).sum::<f32>() / alone;
        weights.extend(lefts.array_windows().zip(&frames).map(|(near, frame)| {
            let near: &[f32; 2 * REACH + 1] = near;
            let left = frame.alone * bent + frame.sung * near.iter().sum::<f32>();
            frame.kept / (left + LEFT_FLOOR)
        }));
    }
    weights
}
