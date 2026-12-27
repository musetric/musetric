use rustfft::num_complex::{Complex32, Complex64};

use super::window::{LANES, Parts, Window};
use crate::CHANNELS;

pub(super) const TAPS: usize = 16;
pub(super) const UNKNOWNS: usize = TAPS * CHANNELS;
pub(super) const EQUATIONS: usize = UNKNOWNS * UNKNOWNS + UNKNOWNS;
const NEAR_FRAMES: usize = 2;
const LEAST_LEFT: f32 = 0.01;
const DRIFT: f64 = 0.01;
pub(super) const RIDGE: f64 = 1e-6;
const FLOOR: f64 = 1e-24;
const LEFT_FLOOR: f32 = 1e-14;

#[derive(Clone, Copy)]
pub(super) enum Hint<'hint> {
    Unused,
    Weighed(&'hint [Complex64]),
    Followed(&'hint [Complex64]),
}

pub(super) struct Bin<'spectra> {
    pub(super) heard: &'spectra [Complex32],
    pub(super) played: [&'spectra [Complex32]; CHANNELS],
    pub(super) modulation: &'spectra [Complex32],
    pub(super) lost: &'spectra [bool],
    pub(super) hint: Hint<'spectra>,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Apart {
    pub(super) hint: f64,
    pub(super) echo: f64,
}

pub(super) struct Found<'found> {
    pub(super) echo: &'found mut [Complex32],
    pub(super) weights: &'found mut [f32],
    pub(super) apart: &'found mut Apart,
    pub(super) equations: &'found mut [Complex64],
}

pub(super) struct Path {
    window: Window,
    weights: Vec<f32>,
    lefts: Vec<f32>,
    sorted: Vec<f32>,
    target: Parts,
    filtered: Parts,
    gram: Vec<Complex64>,
    taps: Vec<Complex64>,
}

pub(super) fn widen(value: Complex32) -> Complex64 {
    Complex64::new(f64::from(value.re), f64::from(value.im))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the echo, the taps and the sums of a fit run in f32 like the spectra they come from"
)]
pub(super) fn narrow(value: Complex64) -> Complex32 {
    Complex32::new(value.re as f32, value.im as f32)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a weight is stored as f32 like the spectra it weighs"
)]
fn narrow_weight(value: f64) -> f32 {
    value as f32
}

impl Path {
    pub(super) fn new() -> Self {
        Self {
            window: Window::new(),
            weights: Vec::new(),
            lefts: Vec::new(),
            sorted: Vec::new(),
            target: Parts::default(),
            filtered: Parts::default(),
            gram: vec![Complex64::default(); UNKNOWNS * UNKNOWNS],
            taps: vec![Complex64::default(); UNKNOWNS],
        }
    }

    pub(super) fn echo(&mut self, bin: &Bin<'_>, found: &mut Found<'_>, reweigh: bool) {
        if self.fit(bin, found, reweigh) {
            self.subtracted(bin, found);
            if reweigh {
                self.weigh(bin.lost, found.weights);
            }
        } else {
            found.echo.fill(Complex32::default());
        }
        if let Hint::Weighed(hint) = bin.hint {
            self.weigh_hint(bin, hint, found);
        }
    }

    fn subtracted(&mut self, bin: &Bin<'_>, found: &mut Found<'_>) {
        self.window.filter(&self.taps, &mut self.filtered);
        self.lefts.clear();
        let filtered = self.filtered.re.iter().zip(&self.filtered.im);
        let frames = bin
            .heard
            .iter()
            .zip(bin.modulation)
            .zip(found.echo.iter_mut());
        for (((heard, scale), value), (re, im)) in frames.zip(filtered) {
            let echo = widen(*scale) * widen(Complex32::new(*re, *im));
            *value = narrow(echo);
            self.lefts.push((heard - *value).norm_sqr());
        }
    }

    fn weigh(&mut self, lost: &[bool], weights: &mut [f32]) {
        let kept = self.lefts.iter().zip(lost).filter(|(_, gone)| !**gone);
        self.sorted.clear();
        self.sorted.extend(kept.map(|(left, _)| *left));
        let middle = self.sorted.len() / 2;
        if middle == 0 {
            return;
        }
        let (_, median, _) = self.sorted.select_nth_unstable_by(middle, f32::total_cmp);
        let least = LEAST_LEFT * *median + LEFT_FLOOR;
        for (frame, (weight, gone)) in weights.iter_mut().zip(lost).enumerate() {
            *weight = if *gone {
                0.0
            } else {
                1.0 / (near(&self.lefts, frame) + least)
            };
        }
    }

    fn weigh_hint(&mut self, bin: &Bin<'_>, hint: &[Complex64], found: &mut Found<'_>) {
        self.window.filter(hint, &mut self.filtered);
        let hinted = self.filtered.re.iter().zip(&self.filtered.im);
        let frames = bin.modulation.iter().zip(found.echo.iter());
        for ((scale, echo), (re, im)) in frames.zip(hinted) {
            let fitted = widen(*echo);
            let given = widen(*scale) * widen(Complex32::new(*re, *im));
            found.apart.hint += (given - fitted).norm_sqr();
            found.apart.echo += fitted.norm_sqr();
        }
    }

    fn fit(&mut self, bin: &Bin<'_>, found: &mut Found<'_>, reweigh: bool) -> bool {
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
            .zip(found.weights.iter());
        for ((sum, (target_re, target_im)), ((heard, scale), own)) in sums.zip(inputs) {
            let weight = f64::from(*own);
            let modulation = widen(*scale);
            *sum = narrow_weight(weight * modulation.norm_sqr());
            let target = narrow(modulation.conj() * (widen(*heard) * weight));
            *target_re = target.re;
            *target_im = target.im;
        }
        self.window.covariance(&self.weights, &mut self.gram);
        self.window.correlation(&self.target, &mut self.taps);
        if !reweigh {
            let (gram, taps) = found.equations.split_at_mut(UNKNOWNS * UNKNOWNS);
            add(gram, &self.gram);
            add(taps, &self.taps);
        }
        self.ridge();
        if let Hint::Followed(hint) = bin.hint {
            self.follow(hint);
        }
        solve(&mut self.gram, &mut self.taps)
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the count of unknowns is far below the f64 mantissa"
    )]
    fn follow(&mut self, hint: &[Complex64]) {
        let power: f64 = hint.iter().map(Complex64::norm_sqr).sum();
        if power <= FLOOR {
            return;
        }
        let pull = UNKNOWNS as f64 / (DRIFT * power);
        for (index, tap) in hint.iter().enumerate() {
            self.gram[index * UNKNOWNS + index] += pull;
            self.taps[index] += tap * pull;
        }
    }

    pub(super) fn solved(&mut self, equations: &[Complex64]) -> Option<&[Complex64]> {
        let (gram, taps) = equations.split_at(UNKNOWNS * UNKNOWNS);
        self.gram.copy_from_slice(gram);
        self.taps.copy_from_slice(taps);
        self.ridge();
        solve(&mut self.gram, &mut self.taps).then_some(&self.taps)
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

#[expect(clippy::cast_precision_loss, reason = "only a few frames lie near one")]
fn near(lefts: &[f32], frame: usize) -> f32 {
    let around = frame.saturating_sub(NEAR_FRAMES)..(frame + NEAR_FRAMES + 1).min(lefts.len());
    let near = &lefts[around];
    near.iter().sum::<f32>() / near.len() as f32
}

fn add(sums: &mut [Complex64], values: &[Complex64]) {
    for (sum, value) in sums.iter_mut().zip(values) {
        *sum += value;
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
