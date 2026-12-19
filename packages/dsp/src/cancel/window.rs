use rustfft::num_complex::{Complex32, Complex64};

use super::path::{TAPS, UNKNOWNS, narrow, widen};
use crate::CHANNELS;

pub(super) const LANES: usize = 4;
const WEIGHED: usize = 2;
const SPAN: usize = 32 * LANES;

#[derive(Default)]
pub(super) struct Parts {
    pub(super) re: Vec<f32>,
    pub(super) im: Vec<f32>,
}

impl Parts {
    pub(super) fn zeroed(&mut self, length: usize) {
        self.re.clear();
        self.re.resize(length, 0.0);
        self.im.clear();
        self.im.resize(length, 0.0);
    }

    fn load(&mut self, values: &[Complex32], length: usize) {
        self.zeroed(length);
        let parts = self.re.iter_mut().zip(self.im.iter_mut());
        for ((re, im), value) in parts.zip(values) {
            *re = value.re;
            *im = value.im;
        }
    }
}

type Line<'line> = (&'line [f32], &'line [f32]);

fn line(parts: &Parts, from: usize, length: usize) -> Line<'_> {
    (
        &parts.re[from..from + length],
        &parts.im[from..from + length],
    )
}

fn total(lanes: &[f64; LANES]) -> f64 {
    (lanes[0] + lanes[1]) + (lanes[2] + lanes[3])
}

fn chunk(values: &[f32], at: usize) -> [f32; LANES] {
    values[at..at + LANES].as_chunks::<LANES>().0[0]
}

fn product(first: (&Parts, usize), second: (&Parts, usize), out: &mut Parts) {
    let count = out.re.len();
    let left = line(first.0, first.1, count);
    let right = line(second.0, second.1, count);
    let lefts = left.0.iter().zip(left.1);
    let rights = right.0.iter().zip(right.1);
    let outs = out.re.iter_mut().zip(out.im.iter_mut());
    for ((re, im), ((left_re, left_im), (right_re, right_im))) in outs.zip(lefts.zip(rights)) {
        *re = left_re * right_re + left_im * right_im;
        *im = left_re * right_im - left_im * right_re;
    }
}

#[inline(never)]
fn weigh(weights: &[f32], lines: &[Line<'_>; WEIGHED]) -> [Complex64; WEIGHED] {
    let parts = std::array::from_fn(|index| {
        let line = lines[index / 2];
        if index % 2 == 0 { line.0 } else { line.1 }
    });
    let sums = lanes(weights, &parts);
    std::array::from_fn(|entry| {
        Complex64::new(total(&sums[2 * entry]), total(&sums[2 * entry + 1]))
    })
}

fn add_lanes(sums: &mut [[f64; LANES]; 2 * WEIGHED], lanes: &[[f32; LANES]; 2 * WEIGHED]) {
    for (sum, lane) in sums.iter_mut().flatten().zip(lanes.iter().flatten()) {
        *sum += f64::from(*lane);
    }
}

#[inline(never)]
fn lanes(weights: &[f32], parts: &[&[f32]; 2 * WEIGHED]) -> [[f64; LANES]; 2 * WEIGHED] {
    let mut sums = [[0.0_f64; LANES]; 2 * WEIGHED];
    for from in (0..weights.len()).step_by(SPAN) {
        let to = (from + SPAN).min(weights.len());
        let spanned = parts.map(|part| &part[from..to]);
        add_lanes(&mut sums, &span_lanes(&weights[from..to], &spanned));
    }
    sums
}

#[inline(never)]
fn span_lanes(weights: &[f32], parts: &[&[f32]; 2 * WEIGHED]) -> [[f32; LANES]; 2 * WEIGHED] {
    let mut sums = [[0.0_f32; LANES]; 2 * WEIGHED];
    for at in (0..weights.len() / LANES).map(|index| index * LANES) {
        let weight = chunk(weights, at);
        for (sum, part) in sums.iter_mut().zip(parts) {
            let values = chunk(part, at);
            for lane in 0..LANES {
                sum[lane] += weight[lane] * values[lane];
            }
        }
    }
    sums
}

pub(super) fn unknown(channel: usize, lag: usize) -> usize {
    channel * TAPS + TAPS - 1 - lag
}

type Couple = (Diagonal, Option<Diagonal>);

#[derive(Clone, Copy)]
struct Diagonal {
    left: (usize, usize),
    right: (usize, usize),
}

impl Diagonal {
    const fn shifts(self) -> usize {
        TAPS - if self.left.1 > self.right.1 {
            self.left.1
        } else {
            self.right.1
        }
    }

    fn cell(self, shift: usize) -> (usize, usize) {
        (
            unknown(self.left.0, self.left.1 + shift),
            unknown(self.right.0, self.right.1 + shift),
        )
    }
}

fn couples(first: usize, second: usize) -> Vec<Couple> {
    let ahead = |lag: usize| Diagonal {
        left: (first, 0),
        right: (second, lag),
    };
    let behind = |lag: usize| Diagonal {
        left: (first, lag),
        right: (second, 0),
    };
    let half = TAPS / 2;
    let mut couples = vec![(ahead(0), None)];
    if first == second {
        couples.push((ahead(half), None));
        couples.extend((1..half).map(|lag| (ahead(lag), Some(ahead(TAPS - lag)))));
    } else {
        couples.push((ahead(half), Some(behind(half))));
        for lag in 1..half {
            couples.push((ahead(lag), Some(behind(TAPS - lag))));
            couples.push((behind(lag), Some(ahead(TAPS - lag))));
        }
    }
    couples
}

#[derive(Clone, Copy, Default)]
struct Entry {
    product: usize,
    shift: usize,
    row: usize,
    column: usize,
}

pub(super) struct Window {
    frames: usize,
    played: [Parts; CHANNELS],
    products: [Parts; 2],
    couples: Vec<Couple>,
}

impl Window {
    pub(super) fn new() -> Self {
        Self {
            frames: 0,
            played: std::array::from_fn(|_| Parts::default()),
            products: std::array::from_fn(|_| Parts::default()),
            couples: (0..CHANNELS)
                .flat_map(|first| (first..CHANNELS).flat_map(move |second| couples(first, second)))
                .collect(),
        }
    }

    pub(super) fn load(&mut self, played: [&[Complex32]; CHANNELS], frames: usize) {
        self.frames = frames;
        for (parts, values) in self.played.iter_mut().zip(played) {
            parts.load(values, frames + 2 * TAPS);
        }
        for product in &mut self.products {
            product.zeroed(frames + TAPS);
        }
    }

    pub(super) fn covariance(&mut self, weights: &[f32], gram: &mut [Complex64]) {
        let couples = std::mem::take(&mut self.couples);
        for couple in &couples {
            self.couple(*couple, &weights[..self.frames], gram);
        }
        self.couples = couples;
    }

    fn couple(&mut self, (one, other): Couple, weights: &[f32], gram: &mut [Complex64]) {
        let mut entries = [Entry::default(); 2 * TAPS];
        let mut count = 0;
        for (index, diagonal) in [Some(one), other].into_iter().flatten().enumerate() {
            let [first, second] = [diagonal.left, diagonal.right]
                .map(|(channel, from)| (&self.played[channel], from));
            product(first, second, &mut self.products[index]);
            for shift in 0..diagonal.shifts() {
                let (row, column) = diagonal.cell(shift);
                entries[count] = Entry {
                    product: index,
                    shift,
                    row,
                    column,
                };
                count += 1;
            }
        }
        for batch in entries[..count].chunks(WEIGHED) {
            let lines = std::array::from_fn(|index| {
                let entry = batch.get(index).unwrap_or(&batch[0]);
                line(&self.products[entry.product], entry.shift, self.frames)
            });
            for (entry, sum) in batch.iter().zip(weigh(weights, &lines)) {
                gram[entry.row * UNKNOWNS + entry.column] = sum;
                gram[entry.column * UNKNOWNS + entry.row] = sum.conj();
            }
        }
    }

    pub(super) fn correlation(&self, target: &Parts, taps: &mut [Complex64]) {
        let frames = self.frames;
        let (want_re, want_im) = line(target, 0, frames);
        let starts = (0..CHANNELS).flat_map(|channel| {
            (0..TAPS)
                .step_by(WEIGHED)
                .map(move |first| (channel, first))
        });
        for (channel, first) in starts {
            let played = &self.played[channel];
            let lines = std::array::from_fn(|offset| line(played, first + offset, frames));
            let sums = weigh(want_re, &lines)
                .into_iter()
                .zip(weigh(want_im, &lines));
            for (offset, (by_re, by_im)) in sums.enumerate() {
                let sum = Complex64::new(by_re.re + by_im.im, by_im.re - by_re.im);
                taps[unknown(channel, first + offset)] = sum;
            }
        }
    }

    pub(super) fn power(&self, scales: &[f64]) -> f64 {
        let mut total = 0.0;
        for played in &self.played {
            let mut covering = 0.0;
            let values = played.re.iter().zip(&played.im);
            for (at, (re, im)) in values.take(self.frames + TAPS - 1).enumerate() {
                covering += scales[..self.frames].get(at).copied().unwrap_or_default();
                let left = at.checked_sub(TAPS).and_then(|left| scales.get(left));
                covering -= left.copied().unwrap_or_default();
                total += covering * widen(Complex32::new(*re, *im)).norm_sqr();
            }
        }
        total
    }

    #[inline(never)]
    pub(super) fn filter(&self, taps: &[Complex64], out: &mut Parts) {
        let narrowed: [Complex32; UNKNOWNS] = std::array::from_fn(|index| narrow(taps[index]));
        out.zeroed(self.frames);
        let outs_re = out.re.as_chunks_mut::<LANES>().0;
        let outs_im = out.im.as_chunks_mut::<LANES>().0;
        for (chunk, (out_re, out_im)) in outs_re.iter_mut().zip(outs_im).enumerate() {
            (*out_re, *out_im) = filtered(&self.played, &narrowed, chunk * LANES);
        }
    }
}

#[inline(never)]
fn filtered(
    channels: &[Parts; CHANNELS],
    taps: &[Complex32],
    at: usize,
) -> ([f32; LANES], [f32; LANES]) {
    let mut sum_re = [0.0_f32; LANES];
    let mut sum_im = [0.0_f32; LANES];
    for (channel, played) in channels.iter().enumerate() {
        for lag in 0..TAPS {
            let tap = taps[unknown(channel, lag)];
            let re = chunk(&played.re, at + lag);
            let im = chunk(&played.im, at + lag);
            for lane in 0..LANES {
                sum_re[lane] += re[lane] * tap.re - im[lane] * tap.im;
                sum_im[lane] += re[lane] * tap.im + im[lane] * tap.re;
            }
        }
    }
    (sum_re, sum_im)
}

#[cfg(test)]
mod tests {
    use rustfft::num_complex::{Complex32, Complex64};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::{CHANNELS, Parts, TAPS, UNKNOWNS, Window};
    use crate::cancel::path::{Path, RIDGE};

    const FRAMES: usize = 1536;

    struct Noise(u64);

    impl Noise {
        fn next(&mut self) -> f32 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            f32::from(u16::try_from(self.0 >> 48).unwrap_or_default()) / 32_768.0 - 1.0
        }

        fn spectrum(&mut self, length: usize) -> Vec<Complex32> {
            (0..length)
                .map(|_| {
                    let level = libm::powf(10.0, 2.0 * self.next());
                    Complex32::new(self.next() * level, self.next() * level)
                })
                .collect()
        }
    }

    struct Fit {
        played: [Vec<Complex32>; CHANNELS],
        weights: Vec<f32>,
        target: Vec<Complex32>,
    }

    fn tone(noise: &mut Noise, step: f32, length: usize) -> Vec<Complex32> {
        let phases = std::iter::successors(Some(0.0_f32), |phase| Some(phase + step));
        phases
            .take(length)
            .map(|phase| {
                let hiss = Complex32::new(noise.next(), noise.next()) * 0.4;
                Complex32::new(40.0 * libm::cosf(phase), 40.0 * libm::sinf(phase)) + hiss
            })
            .collect()
    }

    fn same_tone(hiss: f32) -> Fit {
        let mut noise = Noise(3);
        let played: [Vec<Complex32>; CHANNELS] = std::array::from_fn(|_| {
            let mut quiet = Noise(noise.0);
            noise.next();
            tone(&mut quiet, 0.3, FRAMES + TAPS)
                .into_iter()
                .map(|value| value + Complex32::new(quiet.next(), quiet.next()) * hiss)
                .collect()
        });
        let target = (0..FRAMES)
            .map(|frame| played[0][frame + TAPS - 3] * 0.35 + played[1][frame + TAPS - 6] * 0.25)
            .collect();
        Fit {
            played,
            weights: vec![1.0; FRAMES],
            target,
        }
    }

    fn solved(equations: &[Complex64]) -> Option<Vec<Complex64>> {
        Path::new().solved(equations).map(<[Complex64]>::to_vec)
    }

    fn echo_power(gram: &[Complex64], taps: &[Complex64]) -> f64 {
        (0..UNKNOWNS * UNKNOWNS)
            .map(|cell| (taps[cell / UNKNOWNS].conj() * gram[cell] * taps[cell % UNKNOWNS]).re)
            .sum()
    }

    fn fit_apart(fit: &Fit) -> f64 {
        let mut equations = vec![Complex64::default(); UNKNOWNS * UNKNOWNS + UNKNOWNS];
        let (gram, taps) = equations.split_at_mut(UNKNOWNS * UNKNOWNS);
        let mut target = Parts::default();
        target.load(&fit.target, FRAMES);
        fit.window().covariance(&fit.weights, gram);
        fit.window().correlation(&target, taps);
        let exact: Vec<Complex64> = (0..UNKNOWNS * UNKNOWNS)
            .map(|cell| fit.gram(cell / UNKNOWNS, cell % UNKNOWNS))
            .chain((0..UNKNOWNS).map(|unknown| fit.tap(unknown).0))
            .collect();
        let (Some(found), Some(wanted)) = (solved(&equations), solved(&exact)) else {
            return f64::INFINITY;
        };
        let apart: Vec<Complex64> = found
            .iter()
            .zip(&wanted)
            .map(|(one, other)| one - other)
            .collect();
        let exact_gram = &exact[..UNKNOWNS * UNKNOWNS];
        10.0 * libm::log10(echo_power(exact_gram, &apart) / echo_power(exact_gram, &wanted))
    }

    impl Fit {
        fn noise() -> Self {
            let mut noise = Noise(1);
            let played = std::array::from_fn(|_| noise.spectrum(FRAMES + TAPS));
            let weights = (0..FRAMES)
                .map(|_| f32::midpoint(noise.next(), 1.0))
                .collect();
            Self {
                played,
                weights,
                target: noise.spectrum(FRAMES),
            }
        }

        fn tones() -> Self {
            let mut noise = Noise(2);
            let steps = [0.3, 1.1];
            let played =
                std::array::from_fn(|channel| tone(&mut noise, steps[channel], FRAMES + TAPS));
            let weights = (0..FRAMES)
                .map(|_| f32::midpoint(noise.next(), 1.0))
                .collect();
            Self {
                played,
                weights,
                target: tone(&mut noise, steps[0], FRAMES),
            }
        }

        fn window(&self) -> Window {
            let mut window = Window::new();
            window.load(
                std::array::from_fn(|channel| self.played[channel].as_slice()),
                FRAMES,
            );
            window
        }

        fn line(&self, unknown: usize) -> impl Iterator<Item = Complex64> {
            let lag = TAPS - 1 - unknown % TAPS;
            self.played[unknown / TAPS][lag..lag + FRAMES]
                .iter()
                .map(|value| Complex64::new(f64::from(value.re), f64::from(value.im)))
        }

        fn gram(&self, row: usize, column: usize) -> Complex64 {
            self.line(row)
                .zip(self.line(column))
                .zip(&self.weights)
                .map(|((left, right), weight)| left.conj() * right * f64::from(*weight))
                .sum()
        }

        fn tap(&self, unknown: usize) -> (Complex64, f64) {
            let targets = self
                .target
                .iter()
                .map(|value| Complex64::new(f64::from(value.re), f64::from(value.im)));
            let sum = self
                .line(unknown)
                .zip(targets)
                .map(|(left, right)| left.conj() * right)
                .sum();
            let played: f64 = self.line(unknown).map(|value| value.norm_sqr()).sum();
            let wanted: f64 = self
                .target
                .iter()
                .map(|value| f64::from(value.norm_sqr()))
                .sum();
            (sum, (played * wanted).sqrt())
        }
    }

    fn covariance_off(fit: &Fit) -> f64 {
        let mut gram = vec![Complex64::default(); UNKNOWNS * UNKNOWNS];
        fit.window().covariance(&fit.weights, &mut gram);
        let diagonal: Vec<f64> = (0..UNKNOWNS)
            .map(|index| fit.gram(index, index).re)
            .collect();
        (0..UNKNOWNS * UNKNOWNS)
            .map(|cell| {
                let (row, column) = (cell / UNKNOWNS, cell % UNKNOWNS);
                let error = libm::sqrt((gram[cell] - fit.gram(row, column)).norm_sqr());
                error / (diagonal[row] * diagonal[column]).sqrt()
            })
            .fold(0.0, f64::max)
    }

    fn correlation_off(fit: &Fit) -> f64 {
        let mut target = Parts::default();
        target.load(&fit.target, FRAMES);
        let mut taps = vec![Complex64::default(); UNKNOWNS];
        fit.window().correlation(&target, &mut taps);
        (0..UNKNOWNS)
            .map(|unknown| {
                let (exact, bound) = fit.tap(unknown);
                libm::sqrt((taps[unknown] - exact).norm_sqr()) / bound
            })
            .fold(0.0, f64::max)
    }

    #[test]
    fn sums_the_covariance_in_f32_within_a_tenth_of_the_ridge() {
        for (fit, played) in [(Fit::noise(), "noise"), (Fit::tones(), "steady tones")] {
            let worst = covariance_off(&fit);
            assert!(
                worst < RIDGE / 10.0,
                "a sum of {played} is off by {worst:e} of its bound"
            );
        }
    }

    #[test]
    fn sums_the_correlation_in_f32_within_a_tenth_of_the_ridge() {
        for (fit, played) in [(Fit::noise(), "noise"), (Fit::tones(), "steady tones")] {
            let worst = correlation_off(&fit);
            assert!(
                worst < RIDGE / 10.0,
                "a sum of {played} is off by {worst:e} of its bound"
            );
        }
    }

    #[test]
    fn weighs_the_power_of_every_lag_in_one_pass() {
        let fit = Fit::noise();
        let scales: Vec<f64> = fit
            .weights
            .iter()
            .map(|weight| f64::from(*weight))
            .collect();

        let power = fit.window().power(&scales);

        let exact: f64 = (0..UNKNOWNS)
            .map(|unknown| {
                fit.line(unknown)
                    .zip(&scales)
                    .map(|(value, scale)| value.norm_sqr() * scale)
                    .sum::<f64>()
            })
            .sum();
        let off = (power - exact).abs() / exact;
        assert!(off < 1e-12, "the power is off by {off:e}");
    }

    #[test]
    fn fits_two_channels_that_play_the_same_tone_as_the_exact_sums_do() {
        for hiss in [0.4, 0.04, 0.004] {
            let apart = fit_apart(&same_tone(hiss));
            assert!(apart < -80.0, "the echo of the fit is {apart:.1} dB apart");
        }
    }
}
