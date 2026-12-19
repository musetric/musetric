use rustfft::num_complex::{Complex32, Complex64};

use super::path::{TAPS, UNKNOWNS};
use crate::CHANNELS;

pub(super) const LANES: usize = 4;
const WEIGHED: usize = 2;

#[derive(Default)]
pub(super) struct Parts {
    pub(super) re: Vec<f64>,
    pub(super) im: Vec<f64>,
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
            *re = f64::from(value.re);
            *im = f64::from(value.im);
        }
    }
}

type Line<'line> = (&'line [f64], &'line [f64]);

fn line(parts: &Parts, from: usize, length: usize) -> Line<'_> {
    (
        &parts.re[from..from + length],
        &parts.im[from..from + length],
    )
}

fn total(lanes: &[f64; LANES]) -> f64 {
    (lanes[0] + lanes[1]) + (lanes[2] + lanes[3])
}

fn totals<const COUNT: usize>(
    sums_re: &[[f64; LANES]; COUNT],
    sums_im: &[[f64; LANES]; COUNT],
) -> [Complex64; COUNT] {
    std::array::from_fn(|entry| Complex64::new(total(&sums_re[entry]), total(&sums_im[entry])))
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
fn weigh(weights: &[f64], lines: &[Line<'_>; WEIGHED]) -> [Complex64; WEIGHED] {
    let mut sums_re = [[0.0_f64; LANES]; WEIGHED];
    let mut sums_im = [[0.0_f64; LANES]; WEIGHED];
    for chunk in 0..weights.len() / LANES {
        let at = chunk * LANES;
        let weight = &weights[at..at + LANES];
        for entry in 0..WEIGHED {
            let re = &lines[entry].0[at..at + LANES];
            let im = &lines[entry].1[at..at + LANES];
            for lane in 0..LANES {
                sums_re[entry][lane] += weight[lane] * re[lane];
                sums_im[entry][lane] += weight[lane] * im[lane];
            }
        }
    }
    totals(&sums_re, &sums_im)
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

    pub(super) fn covariance(&mut self, weights: &[f64], gram: &mut [Complex64]) {
        let couples = std::mem::take(&mut self.couples);
        for couple in &couples {
            self.couple(*couple, &weights[..self.frames], gram);
        }
        self.couples = couples;
    }

    fn couple(&mut self, (one, other): Couple, weights: &[f64], gram: &mut [Complex64]) {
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
            for (frame, scale) in scales[..self.frames].iter().enumerate() {
                let lags = frame..frame + TAPS;
                let power: f64 = played.re[lags.clone()]
                    .iter()
                    .zip(&played.im[lags])
                    .map(|(re, im)| re * re + im * im)
                    .sum();
                total += scale * power;
            }
        }
        total
    }

    #[inline(never)]
    pub(super) fn filter(&self, taps: &[Complex64], out: &mut Parts) {
        out.zeroed(self.frames);
        let outs_re = out.re.as_chunks_mut::<LANES>().0;
        let outs_im = out.im.as_chunks_mut::<LANES>().0;
        for (chunk, (out_re, out_im)) in outs_re.iter_mut().zip(outs_im).enumerate() {
            (*out_re, *out_im) = filtered(&self.played, taps, chunk * LANES);
        }
    }
}

#[inline(never)]
fn filtered(
    channels: &[Parts; CHANNELS],
    taps: &[Complex64],
    at: usize,
) -> ([f64; LANES], [f64; LANES]) {
    let mut sum_re = [0.0_f64; LANES];
    let mut sum_im = [0.0_f64; LANES];
    for (channel, played) in channels.iter().enumerate() {
        let span_re = &played.re[at..at + LANES + TAPS - 1];
        let span_im = &played.im[at..at + LANES + TAPS - 1];
        for lag in 0..TAPS {
            let tap = taps[unknown(channel, lag)];
            for lane in 0..LANES {
                let re = span_re[lag + lane];
                let im = span_im[lag + lane];
                sum_re[lane] += re * tap.re - im * tap.im;
                sum_im[lane] += re * tap.im + im * tap.re;
            }
        }
    }
    (sum_re, sum_im)
}
