use std::{f64::consts::TAU, ops::Range, sync::Arc};

use rustfft::{Fft, FftPlanner, num_complex::Complex32};

pub(super) const SIZE: usize = 1024;
pub(super) const HOP: usize = 256;
pub(super) const BINS: usize = SIZE / 2 + 1;
const REACH: usize = SIZE - HOP;
const WINDOW_POWER: f32 = 1.5;

#[expect(
    clippy::cast_precision_loss,
    reason = "window positions are far below the f64 mantissa"
)]
fn hann(index: usize) -> f32 {
    let phase = TAU * index as f64 / SIZE as f64;
    #[expect(
        clippy::cast_possible_truncation,
        reason = "a window value is stored as f32"
    )]
    let value = (0.5 - 0.5 * libm::cos(phase)) as f32;
    value
}

pub(super) const fn frame_count(length: usize) -> usize {
    (length + REACH).div_ceil(HOP)
}

pub(super) const fn frames_over(samples: &Range<usize>) -> Range<usize> {
    samples.start / HOP..frame_count(samples.end)
}

pub(super) struct Frames {
    forward: Arc<dyn Fft<f32>>,
    inverse: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    buffer: Vec<Complex32>,
    scratch: Vec<Complex32>,
}

impl Frames {
    pub(super) fn new() -> Self {
        let mut planner = FftPlanner::new();
        let forward = planner.plan_fft_forward(SIZE);
        let inverse = planner.plan_fft_inverse(SIZE);
        let scratch = forward
            .get_inplace_scratch_len()
            .max(inverse.get_inplace_scratch_len());
        Self {
            forward,
            inverse,
            window: (0..SIZE).map(hann).collect(),
            buffer: vec![Complex32::default(); SIZE],
            scratch: vec![Complex32::default(); scratch],
        }
    }

    pub(super) fn analyze(
        &mut self,
        frame: usize,
        sample: impl Fn(usize) -> f32,
        bins: &mut [Complex32],
    ) {
        let first = frame * HOP;
        for (index, (value, weight)) in self.buffer.iter_mut().zip(&self.window).enumerate() {
            let at = (first + index).checked_sub(REACH);
            *value = Complex32::new(at.map_or(0.0, &sample) * weight, 0.0);
        }
        self.forward
            .process_with_scratch(&mut self.buffer, &mut self.scratch);
        bins.copy_from_slice(&self.buffer[..BINS]);
    }

    pub(super) fn synthesize(
        &mut self,
        frame: usize,
        bins: impl Fn(usize) -> Complex32,
        out: &mut [f32],
    ) {
        for (bin, value) in self.buffer[..BINS].iter_mut().enumerate() {
            *value = bins(bin);
        }
        for bin in BINS..SIZE {
            self.buffer[bin] = self.buffer[SIZE - bin].conj();
        }
        self.inverse
            .process_with_scratch(&mut self.buffer, &mut self.scratch);
        #[expect(
            clippy::cast_precision_loss,
            reason = "the frame size is far below the f32 mantissa"
        )]
        let gain = 1.0 / (SIZE as f32 * WINDOW_POWER);
        let first = frame * HOP;
        for (index, (value, weight)) in self.buffer.iter().zip(&self.window).enumerate() {
            let at = (first + index).checked_sub(REACH);
            if let Some(sample) = at.and_then(|place| out.get_mut(place)) {
                *sample += value.re * weight * gain;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{BINS, Frames, frame_count};
    use rustfft::num_complex::Complex32;

    #[test]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the technical signal is bounded by 0.1"
    )]
    fn reconstructs_complete_and_partial_windows_at_both_edges() {
        for length in [1, 127, 128, 255, 256, 257, 1_023, 1_024, 1_025, 156_283] {
            let mut random = 7_u32;
            let signal: Vec<f32> = (0..length)
                .map(|_| {
                    random ^= random << 13;
                    random ^= random >> 17;
                    random ^= random << 5;
                    (f64::from(random) / f64::from(u32::MAX) * 0.2 - 0.1) as f32
                })
                .collect();
            let mut analysis = Frames::new();
            let mut synthesis = Frames::new();
            let mut bins = vec![Complex32::default(); BINS];
            let mut result = vec![0.0; length];
            for frame in 0..frame_count(length) {
                analysis.analyze(
                    frame,
                    |at| signal.get(at).copied().unwrap_or(0.0),
                    &mut bins,
                );
                synthesis.synthesize(frame, |bin| bins[bin], &mut result);
            }
            for (index, (actual, expected)) in result.iter().zip(&signal).enumerate() {
                assert!(
                    (actual - expected).abs() < 2e-6,
                    "length={length}, index={index}, actual={actual}, expected={expected}"
                );
            }
        }
    }
}
