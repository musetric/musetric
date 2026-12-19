use rustfft::num_complex::{Complex32, Complex64};

use crate::CHANNELS;

pub(super) const TAPS: usize = 16;
const UNKNOWNS: usize = TAPS * CHANNELS;
const VOICE_OVER_ECHO: f64 = 0.03;
const RIDGE: f64 = 1e-6;
const FLOOR: f64 = 1e-24;

pub(super) struct Bin<'spectra> {
    pub(super) heard: &'spectra [Complex32],
    pub(super) played: [&'spectra [Complex32]; CHANNELS],
    pub(super) voice: &'spectra [f32],
    pub(super) modulation: &'spectra [Complex32],
}

impl Bin<'_> {
    fn row(&self, frame: usize, row: &mut [Complex64; UNKNOWNS]) {
        let scale = widen(self.modulation[frame]);
        for (channel, played) in self.played.iter().enumerate() {
            let newest = frame + TAPS - 1;
            let taps = &mut row[channel * TAPS..(channel + 1) * TAPS];
            for (tap, value) in taps.iter_mut().enumerate() {
                let sample = played[newest - tap];
                *value = widen(sample) * scale;
            }
        }
    }
}

pub(super) struct Found<'found> {
    pub(super) echo: &'found mut [Complex32],
    pub(super) weights: &'found mut [f32],
}

pub(super) struct Path {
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

fn dot(row: &[Complex64; UNKNOWNS], taps: &[Complex64]) -> Complex64 {
    row.iter().zip(taps).map(|(value, tap)| value * tap).sum()
}

impl Path {
    pub(super) fn new() -> Self {
        Self {
            gram: vec![Complex64::default(); UNKNOWNS * UNKNOWNS],
            taps: vec![Complex64::default(); UNKNOWNS],
        }
    }

    pub(super) fn echo(&mut self, bin: &Bin<'_>, found: &mut Found<'_>, reweigh: bool) {
        let mut row = [Complex64::default(); UNKNOWNS];
        if !self.fit(bin, found.weights, &mut row) {
            found.echo.fill(Complex32::default());
            return;
        }
        let frames = bin.heard.iter().zip(found.echo.iter_mut());
        for (frame, ((heard, value), weight)) in frames.zip(found.weights.iter_mut()).enumerate() {
            bin.row(frame, &mut row);
            let echo = dot(&row, &self.taps);
            *value = narrow(echo);
            if reweigh {
                let left = (widen(*heard) - echo).norm_sqr();
                let expected = VOICE_OVER_ECHO * echo.norm_sqr() + FLOOR;
                *weight = narrow_weight(1.0 / (1.0 + left / expected));
            }
        }
    }

    fn fit(&mut self, bin: &Bin<'_>, weights: &[f32], row: &mut [Complex64; UNKNOWNS]) -> bool {
        self.gram.fill(Complex64::default());
        self.taps.fill(Complex64::default());
        let frames = bin.heard.iter().zip(weights).zip(bin.voice);
        for (frame, ((heard, own), voice)) in frames.enumerate() {
            let weight = f64::from(*own) * f64::from(*voice);
            bin.row(frame, row);
            self.add(row, widen(*heard), weight);
        }
        self.mirror();
        solve(&mut self.gram, &mut self.taps)
    }

    fn add(&mut self, row: &[Complex64; UNKNOWNS], heard: Complex64, weight: f64) {
        let target = heard * weight;
        for (index, value) in row.iter().enumerate() {
            let left = value.conj() * weight;
            self.taps[index] += value.conj() * target;
            let line = &mut self.gram[index * UNKNOWNS + index..(index + 1) * UNKNOWNS];
            for (cell, right) in line.iter_mut().zip(&row[index..]) {
                *cell += left * right;
            }
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the count of unknowns is far below the f64 mantissa"
    )]
    fn mirror(&mut self) {
        let mut trace = 0.0;
        for index in 0..UNKNOWNS {
            trace += self.gram[index * UNKNOWNS + index].re;
            for other in index + 1..UNKNOWNS {
                self.gram[other * UNKNOWNS + index] = self.gram[index * UNKNOWNS + other].conj();
            }
        }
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
