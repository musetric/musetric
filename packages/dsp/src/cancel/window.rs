use rustfft::num_complex::{Complex32, Complex64};

use super::path::{TAPS, UNKNOWNS, narrow, widen};
use crate::CHANNELS;

pub(super) const LANES: usize = 4;
const WEIGHED: usize = 2;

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

fn total(lanes: &[f32; LANES]) -> f64 {
    let [first, second, third, fourth] = lanes.map(f64::from);
    (first + second) + (third + fourth)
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

#[inline(never)]
fn lanes(weights: &[f32], parts: &[&[f32]; 2 * WEIGHED]) -> [[f32; LANES]; 2 * WEIGHED] {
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
    use crate::cancel::path::RIDGE;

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

    impl Fit {
        fn new() -> Self {
            let mut noise = Noise(1);
            Self {
                played: std::array::from_fn(|_| noise.spectrum(FRAMES + TAPS)),
                weights: (0..FRAMES)
                    .map(|_| f32::midpoint(noise.next(), 1.0))
                    .collect(),
                target: noise.spectrum(FRAMES),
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

    #[test]
    fn sums_the_covariance_in_f32_closer_to_the_exact_sums_than_the_ridge() {
        let fit = Fit::new();
        let mut gram = vec![Complex64::default(); UNKNOWNS * UNKNOWNS];

        fit.window().covariance(&fit.weights, &mut gram);

        let diagonal: Vec<f64> = (0..UNKNOWNS)
            .map(|index| fit.gram(index, index).re)
            .collect();
        let worst = (0..UNKNOWNS * UNKNOWNS)
            .map(|cell| {
                let (row, column) = (cell / UNKNOWNS, cell % UNKNOWNS);
                let error = libm::sqrt((gram[cell] - fit.gram(row, column)).norm_sqr());
                error / (diagonal[row] * diagonal[column]).sqrt()
            })
            .fold(0.0, f64::max);
        assert!(worst < RIDGE, "a sum is off by {worst:e} of its bound");
    }

    #[test]
    fn sums_the_correlation_in_f32_closer_to_the_exact_sums_than_the_ridge() {
        let fit = Fit::new();
        let mut target = Parts::default();
        target.load(&fit.target, FRAMES);
        let mut taps = vec![Complex64::default(); UNKNOWNS];

        fit.window().correlation(&target, &mut taps);

        let worst = (0..UNKNOWNS)
            .map(|unknown| {
                let (exact, bound) = fit.tap(unknown);
                libm::sqrt((taps[unknown] - exact).norm_sqr()) / bound
            })
            .fold(0.0, f64::max);
        assert!(worst < RIDGE, "a sum is off by {worst:e} of its bound");
    }

    #[test]
    fn weighs_the_power_of_every_lag_in_one_pass() {
        let fit = Fit::new();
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
}
