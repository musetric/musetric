use std::ops::Range;

use rustfft::num_complex::Complex32;

use super::{Spectra, narrow_weight};

const REACH: usize = 2;
const QUIET_SHARE: f64 = 0.1;
const OVER_QUIET: f64 = 4.0;
const OVER_ECHO: f64 = 0.01;
const FLOOR: f64 = 1e-24;

fn spread(sums: &[f64], frame: usize) -> f64 {
    let near = frame.saturating_sub(REACH)..(frame + REACH + 1).min(sums.len());
    sums[near].iter().sum()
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

pub(super) fn before_fit(spectra: &Spectra, band: &Range<usize>) -> Vec<f32> {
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
            let played = spread(&song, frame);
            if played > FLOOR {
                spread(&heard, frame) / played
            } else {
                f64::INFINITY
            }
        })
        .collect();
    let Some(quiet) = quiet(&ratios) else {
        return vec![1.0; spectra.length];
    };
    let base = quiet * OVER_QUIET + FLOOR;
    ratios.iter().map(|ratio| weight(ratio / base)).collect()
}

pub(super) fn after_fit(spectra: &Spectra, echo: &[Complex32], band: &Range<usize>) -> Vec<f32> {
    let mut lefts = vec![0.0_f64; spectra.length];
    let mut founds = vec![0.0_f64; spectra.length];
    for bin in band.clone() {
        let line = &echo[bin * spectra.length..(bin + 1) * spectra.length];
        let frames = lefts
            .iter_mut()
            .zip(&mut founds)
            .zip(spectra.heard(bin).iter().zip(line));
        for ((left, found), (heard, value)) in frames {
            *left += f64::from((heard - value).norm_sqr());
            *found += f64::from(value.norm_sqr());
        }
    }
    (0..spectra.length)
        .map(|frame| weight(spread(&lefts, frame) / (OVER_ECHO * spread(&founds, frame) + FLOOR)))
        .collect()
}
