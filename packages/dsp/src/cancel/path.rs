use rustfft::num_complex::{Complex32, Complex64};

use super::window::{LANES, Parts, Window};
use crate::CHANNELS;

pub(super) const TAPS: usize = 16;
pub(super) const UNKNOWNS: usize = TAPS * CHANNELS;
const VOICE_OVER_ECHO: f64 = 0.03;
const RIDGE: f64 = 1e-6;
const FLOOR: f64 = 1e-24;

pub(super) struct Bin<'spectra> {
    pub(super) heard: &'spectra [Complex32],
    pub(super) played: [&'spectra [Complex32]; CHANNELS],
    pub(super) voice: &'spectra [f32],
    pub(super) modulation: &'spectra [Complex32],
}

pub(super) struct Found<'found> {
    pub(super) echo: &'found mut [Complex32],
    pub(super) weights: &'found mut [f32],
}

pub(super) struct Path {
    window: Window,
    weights: Vec<f64>,
    target: Parts,
    filtered: Parts,
    gram: Vec<Complex64>,
    taps: Vec<Complex64>,
}

fn widen(value: Complex32) -> Complex64 {
    Complex64::new(f64::from(value.re), f64::from(value.im))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the echo is stored as f32 like the spectra it comes from"
)]
fn narrow(value: Complex64) -> Complex32 {
    Complex32::new(value.re as f32, value.im as f32)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a weight lies between 0 and 1"
)]
fn narrow_weight(value: f64) -> f32 {
    value as f32
}

impl Path {
    pub(super) fn new() -> Self {
        Self {
            window: Window::new(),
            weights: Vec::new(),
            target: Parts::default(),
            filtered: Parts::default(),
            gram: vec![Complex64::default(); UNKNOWNS * UNKNOWNS],
            taps: vec![Complex64::default(); UNKNOWNS],
        }
    }

    pub(super) fn echo(&mut self, bin: &Bin<'_>, found: &mut Found<'_>, reweigh: bool) {
        if !self.fit(bin, found.weights) {
            found.echo.fill(Complex32::default());
            return;
        }
        self.window.filter(&self.taps, &mut self.filtered);
        let filtered = self.filtered.re.iter().zip(&self.filtered.im);
        let frames = bin
            .heard
            .iter()
            .zip(bin.modulation)
            .zip(found.echo.iter_mut().zip(found.weights.iter_mut()));
        for (((heard, scale), (value, weight)), (re, im)) in frames.zip(filtered) {
            let echo = widen(*scale) * Complex64::new(*re, *im);
            *value = narrow(echo);
            if reweigh {
                let left = (widen(*heard) - echo).norm_sqr();
                let expected = VOICE_OVER_ECHO * echo.norm_sqr() + FLOOR;
                *weight = narrow_weight(1.0 / (1.0 + left / expected));
            }
        }
    }

    fn fit(&mut self, bin: &Bin<'_>, weights: &[f32]) -> bool {
        let frames = bin.heard.len().next_multiple_of(LANES);
        self.window.load(bin.played, frames);
        self.weights.clear();
        self.weights.resize(frames, 0.0);
        self.target.zeroed(frames);
        let targets = self.target.re.iter_mut().zip(self.target.im.iter_mut());
        let sums = self.weights.iter_mut().zip(targets);
        let inputs = bin
            .heard
            .iter()
            .zip(bin.modulation)
            .zip(weights.iter().zip(bin.voice));
        for ((sum, (target_re, target_im)), ((heard, scale), (own, voice))) in sums.zip(inputs) {
            let weight = f64::from(*own) * f64::from(*voice);
            let modulation = widen(*scale);
            *sum = weight * modulation.norm_sqr();
            let target = modulation.conj() * (widen(*heard) * weight);
            *target_re = target.re;
            *target_im = target.im;
        }
        self.window.covariance(&self.weights, &mut self.gram);
        self.window.correlation(&self.target, &mut self.taps);
        self.ridge();
        solve(&mut self.gram, &mut self.taps)
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the count of unknowns is far below the f64 mantissa"
    )]
    fn ridge(&mut self) {
        let trace: f64 = (0..UNKNOWNS)
            .map(|index| self.gram[index * UNKNOWNS + index].re)
            .sum();
        let ridge = RIDGE * trace / UNKNOWNS as f64 + FLOOR;
        for index in 0..UNKNOWNS {
            self.gram[index * UNKNOWNS + index] += ridge;
        }
    }
}

fn solve(gram: &mut [Complex64], taps: &mut [Complex64]) -> bool {
    for column in 0..UNKNOWNS {
        let row = &gram[column * UNKNOWNS..column * UNKNOWNS + column];
        let rest =
            gram[column * UNKNOWNS + column].re - row.iter().map(Complex64::norm_sqr).sum::<f64>();
        if rest <= 0.0 || !rest.is_finite() {
            return false;
        }
        let diagonal = rest.sqrt();
        gram[column * UNKNOWNS + column] = Complex64::new(diagonal, 0.0);
        for below in column + 1..UNKNOWNS {
            let mut value = gram[below * UNKNOWNS + column];
            for inner in 0..column {
                value -= gram[below * UNKNOWNS + inner] * gram[column * UNKNOWNS + inner].conj();
            }
            gram[below * UNKNOWNS + column] = value / diagonal;
        }
    }
    for index in 0..UNKNOWNS {
        let mut value = taps[index];
        for inner in 0..index {
            value -= gram[index * UNKNOWNS + inner] * taps[inner];
        }
        taps[index] = value / gram[index * UNKNOWNS + index].re;
    }
    for index in (0..UNKNOWNS).rev() {
        let mut value = taps[index];
        for inner in index + 1..UNKNOWNS {
            value -= gram[inner * UNKNOWNS + index].conj() * taps[inner];
        }
        taps[index] = value / gram[index * UNKNOWNS + index].re;
    }
    true
}
