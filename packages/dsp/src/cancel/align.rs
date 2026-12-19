use std::ops::Range;

use rustfft::{
    Fft, FftPlanner,
    num_complex::{Complex32, Complex64},
};

use crate::CHANNELS;

const KEPT_LATER_MS: usize = 300;
const KEPT_EARLIER_MS: usize = 50;
const LOWEST_HZ: usize = 300;
const HIGHEST_HZ: usize = 6_000;
const PATH_LATE: isize = 3;
const PROMINENCE: f32 = 16.0;

struct Search {
    earlier: usize,
    lags: usize,
    size: usize,
    band: Range<usize>,
}

impl Search {
    fn new(sample_rate: u32) -> Option<Self> {
        let rate = usize::try_from(sample_rate).ok()?;
        let later = rate * KEPT_LATER_MS / 1_000;
        let earlier = rate * KEPT_EARLIER_MS / 1_000;
        let lags = later + earlier + 1;
        if lags <= 1 {
            return None;
        }
        let size = (2 * lags).next_power_of_two();
        let band =
            (LOWEST_HZ * size).div_ceil(rate).max(1)..(HIGHEST_HZ * size / rate + 1).min(size / 2);
        Some(Self {
            earlier,
            lags,
            size,
            band,
        })
    }

    fn stride(&self) -> usize {
        self.size - self.lags
    }
}

fn widen(value: Complex32) -> Complex64 {
    Complex64::new(f64::from(value.re), f64::from(value.im))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a whitened value lies on the unit circle"
)]
fn narrow(value: Complex64) -> Complex32 {
    Complex32::new(value.re as f32, value.im as f32)
}

fn spectrum(
    forward: &dyn Fft<f32>,
    buffer: &mut [Complex32],
    scratch: &mut [Complex32],
    sample: impl Fn(usize) -> f32,
) {
    for (index, value) in buffer.iter_mut().enumerate() {
        *value = Complex32::new(sample(index), 0.0);
    }
    forward.process_with_scratch(buffer, scratch);
}

fn cross_spectrum(search: &Search, sung: &[f32], played: &[[f32; CHANNELS]]) -> Vec<Complex64> {
    let forward = FftPlanner::new().plan_fft_forward(search.size);
    let mut heard = vec![Complex32::default(); search.size];
    let mut reference = vec![Complex32::default(); search.size];
    let mut scratch = vec![Complex32::default(); forward.get_inplace_scratch_len()];
    let mut cross = vec![Complex64::default(); search.band.len()];
    for start in (0..sung.len()).step_by(search.stride()) {
        spectrum(forward.as_ref(), &mut heard, &mut scratch, |index| {
            sung.get(start + index)
                .filter(|_| index < search.stride())
                .copied()
                .unwrap_or(0.0)
        });
        spectrum(forward.as_ref(), &mut reference, &mut scratch, |index| {
            (start + index)
                .checked_sub(search.earlier)
                .and_then(|at| played.get(at))
                .map_or(0.0, |pair| pair.iter().sum())
        });
        for (sum, bin) in cross.iter_mut().zip(search.band.clone()) {
            *sum += widen(heard[bin]).conj() * widen(reference[bin]);
        }
    }
    cross
}

fn whitened_correlation(search: &Search, cross: &[Complex64]) -> Vec<f32> {
    let size = search.size;
    let inverse = FftPlanner::new().plan_fft_inverse(size);
    let mut buffer = vec![Complex32::default(); size];
    let mut scratch = vec![Complex32::default(); inverse.get_inplace_scratch_len()];
    for (bin, sum) in search.band.clone().zip(cross) {
        let norm = sum.norm_sqr().sqrt();
        if norm > 0.0 {
            let whitened = narrow(sum / norm);
            buffer[bin] = whitened;
            buffer[size - bin] = whitened.conj();
        }
    }
    inverse.process_with_scratch(&mut buffer, &mut scratch);
    buffer[..search.lags]
        .iter()
        .map(|value| value.re.abs())
        .collect()
}

#[derive(Clone, Copy)]
pub(super) struct Place {
    pub(super) shift: isize,
    pub(super) late: f64,
}

fn refined(correlation: &[f32], at: usize) -> f64 {
    let Some(&[before, peak, after]) = at
        .checked_sub(1)
        .and_then(|start| correlation.get(start..start + 3))
    else {
        return 0.0;
    };
    let curve = f64::from(before) - 2.0 * f64::from(peak) + f64::from(after);
    if curve >= 0.0 {
        return 0.0;
    }
    0.5 * (f64::from(before) - f64::from(after)) / curve
}

pub(super) fn place(sung: &[f32], played: &[[f32; CHANNELS]], sample_rate: u32) -> Option<Place> {
    let search = Search::new(sample_rate)?;
    let correlation = whitened_correlation(&search, &cross_spectrum(&search, sung, played));
    let (peak_at, peak) = correlation
        .iter()
        .copied()
        .enumerate()
        .max_by(|one, other| one.1.total_cmp(&other.1))?;
    let off_peak = refined(&correlation, peak_at);
    let mut sorted = correlation;
    let (_, median, _) = sorted.select_nth_unstable_by(search.lags / 2, f32::total_cmp);
    let clear = peak > PROMINENCE * *median;
    if !clear {
        return None;
    }
    let shift = isize::try_from(search.earlier).ok()? - isize::try_from(peak_at).ok()? - PATH_LATE;
    #[expect(
        clippy::cast_precision_loss,
        reason = "the path's place is a few samples"
    )]
    let late = PATH_LATE as f64 - off_peak;
    Some(Place { shift, late })
}
