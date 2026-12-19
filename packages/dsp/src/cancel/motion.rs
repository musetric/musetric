use std::{f64::consts::TAU, ops::Range};

use rustfft::num_complex::{Complex32, Complex64};

use super::spectrum::SIZE;

const GAIN_REACH: usize = 1;
const LATE_REACH: usize = 188;
const GAIN_PRIOR: f64 = 1.0;
const FLOOR: f64 = 1e-24;

pub(super) struct Motion {
    gain: Vec<f64>,
    late: Vec<f64>,
}

#[derive(Clone, Copy, Default)]
struct Sums {
    echo: f64,
    along: f64,
    turned: f64,
    across: f64,
}

impl Sums {
    fn add(&mut self, other: &Self) {
        self.echo += other.echo;
        self.along += other.along;
        self.turned += other.turned;
        self.across += other.across;
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "bins are far below the f64 mantissa"
)]
fn turn(bin: usize) -> f64 {
    TAU * bin as f64 / SIZE as f64
}

fn window(sums: &[Sums], frame: usize, reach: usize) -> Sums {
    let near = frame.saturating_sub(reach)..(frame + reach + 1).min(sums.len());
    let mut total = Sums::default();
    for sum in &sums[near] {
        total.add(sum);
    }
    total
}

pub(super) struct Fit<'spectra> {
    pub(super) heard: &'spectra [Complex32],
    pub(super) echo: &'spectra [Complex32],
    pub(super) weights: &'spectra [f32],
    pub(super) voice: &'spectra [f32],
}

impl Motion {
    pub(super) fn new(length: usize) -> Self {
        Self {
            gain: vec![1.0; length],
            late: vec![0.0; length],
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the modulation is stored as f32 like the spectra it scales"
    )]
    pub(super) fn modulate(&self, modulation: &mut [Complex32]) {
        let length = self.gain.len();
        let steps: Vec<Complex64> = self
            .late
            .iter()
            .map(|late| {
                let phase = -turn(1) * late;
                Complex64::new(libm::cos(phase), libm::sin(phase))
            })
            .collect();
        let mut values: Vec<Complex64> = self
            .gain
            .iter()
            .map(|gain| Complex64::new(*gain, 0.0))
            .collect();
        for line in modulation.chunks_mut(length) {
            for (cell, (value, step)) in line.iter_mut().zip(values.iter_mut().zip(&steps)) {
                *cell = Complex32::new(value.re as f32, value.im as f32);
                *value *= step;
            }
        }
    }

    pub(super) fn follow(&mut self, fit: &Fit<'_>, band: &Range<usize>) {
        let length = self.gain.len();
        let mut sums = vec![Sums::default(); length];
        for bin in band.clone() {
            let line = bin * length..(bin + 1) * length;
            let step = turn(bin);
            let frames = fit.heard[line.clone()]
                .iter()
                .zip(&fit.echo[line.clone()])
                .zip(&fit.weights[line])
                .zip(fit.voice);
            for (sum, (((heard, echo), own), voice)) in sums.iter_mut().zip(frames) {
                let sure = f64::from(*voice) * f64::from(*voice);
                let weight = f64::from(*own) * sure * sure;
                let product = echo.conj() * heard;
                let power = f64::from(echo.norm_sqr()) * weight;
                sum.echo += power;
                sum.along += f64::from(product.re) * weight;
                sum.turned += step * step * power;
                sum.across -= step * f64::from(product.im) * weight;
            }
        }
        #[expect(
            clippy::cast_precision_loss,
            reason = "frame counts are far below the f64 mantissa"
        )]
        let prior =
            GAIN_PRIOR * sums.iter().map(|sum| sum.echo).sum::<f64>() / length.max(1) as f64;
        for (frame, (gain, late)) in self.gain.iter_mut().zip(&mut self.late).enumerate() {
            let near = window(&sums, frame, GAIN_REACH);
            let far = window(&sums, frame, LATE_REACH);
            if far.turned > FLOOR && far.along > FLOOR {
                *late += far.across / far.turned * far.echo / far.along;
            }
            if near.echo + prior > FLOOR {
                *gain *= (near.along + prior) / (near.echo + prior);
            }
        }
    }
}
