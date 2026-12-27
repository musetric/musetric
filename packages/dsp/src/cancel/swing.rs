use std::ops::Range;

use rustfft::num_complex::{Complex32, Complex64};

use super::path::{narrow, widen};

const REACH: usize = 1;
const FREE_FRAMES: f64 = 1.95;
const LEAST_FREE: f64 = 2.0;
const BAND_BINS: usize = 24;
const BANDS: Range<usize> = 4..340;
const QUIET_SHARE: usize = 10;
const ROUNDS: usize = 12;
const WIDEST: f64 = 0.25;
const LEAST_SPREAD: f64 = 1e-8;
const FLOOR: f64 = 1e-24;

#[derive(Clone, Copy)]
enum Swing {
    Level,
    LevelAndPhase,
}

impl Swing {
    fn of(self, product: Complex64) -> Complex64 {
        match self {
            Self::Level => Complex64::new(product.re, 0.0),
            Self::LevelAndPhase => product,
        }
    }

    const fn values(self) -> f64 {
        match self {
            Self::Level => 2.0,
            Self::LevelAndPhase => 1.0,
        }
    }
}

#[derive(Clone, Copy, Default)]
struct Sums {
    along: Complex64,
    echo: f64,
    left: f64,
    free: f64,
}

#[derive(Clone, Copy)]
struct Reading {
    swing: Complex64,
    echo: f64,
    error: f64,
}

struct Spectra<'spectra> {
    heard: &'spectra [Complex32],
    echo: &'spectra mut [Complex32],
    lost: &'spectra [bool],
    length: usize,
}

impl Spectra<'_> {
    fn sums(&self, bins: &Range<usize>, swing: Swing) -> Vec<Sums> {
        let mut sums = vec![Sums::default(); self.length];
        for bin in bins.clone() {
            let line = bin * self.length..(bin + 1) * self.length;
            let frames = self.heard[line.clone()].iter().zip(&self.echo[line]);
            for (sum, (heard, echo)) in sums.iter_mut().zip(frames) {
                let song = widen(*echo);
                let left = widen(*heard) - song;
                let power = song.norm_sqr();
                sum.along += left * song.conj();
                sum.echo += power;
                sum.left += left.norm_sqr();
                sum.free += power * power;
            }
        }
        for (sum, lost) in sums.iter_mut().zip(self.lost) {
            if *lost {
                *sum = Sums::default();
                continue;
            }
            sum.along = swing.of(sum.along);
            sum.free = sum.echo * sum.echo / (sum.free + FLOOR * FLOOR);
        }
        sums
    }

    fn readings(&self, bins: &Range<usize>, swing: Swing) -> Vec<Reading> {
        let sums = self.sums(bins, swing);
        (0..self.length)
            .map(|frame| {
                let near = frame.saturating_sub(REACH)..(frame + REACH + 1).min(self.length);
                let mut total = Sums::default();
                for sum in &sums[near] {
                    total.along += sum.along;
                    total.echo += sum.echo;
                    total.left += sum.left;
                    total.free += sum.free;
                }
                reading(&total, swing)
            })
            .collect()
    }

    fn follow(&mut self, bins: &Range<usize>, scaled: Range<usize>, swing: Swing) {
        let readings = self.readings(bins, swing);
        let Some(spread) = spread(&readings) else {
            return;
        };
        let gains: Vec<Complex64> = readings
            .iter()
            .map(|reading| 1.0 + reading.swing * trust(spread, reading))
            .collect();
        let lines = scaled.start * self.length..scaled.end * self.length;
        for line in self.echo[lines].chunks_mut(self.length) {
            for (value, gain) in line.iter_mut().zip(&gains) {
                *value = narrow(widen(*value) * gain);
            }
        }
    }
}

#[expect(clippy::cast_precision_loss, reason = "a window holds a few frames")]
fn reading(total: &Sums, swing: Swing) -> Reading {
    const FRAMES: f64 = (2 * REACH + 1) as f64;
    let echo = total.echo + FLOOR;
    let free = (total.free / FRAMES * FREE_FRAMES * swing.values()).max(LEAST_FREE);
    let left = (total.left - total.along.norm_sqr() / echo).max(FLOOR);
    Reading {
        swing: total.along / echo,
        echo: total.echo,
        error: left / (echo * free),
    }
}

fn trust(spread: f64, reading: &Reading) -> f64 {
    spread / (spread + reading.error)
}

fn spread(readings: &[Reading]) -> Option<f64> {
    let mut powers: Vec<f64> = readings.iter().map(|reading| reading.echo).collect();
    powers.sort_by(f64::total_cmp);
    let quiet = *powers.get(powers.len() / QUIET_SHARE)?;
    let loud: Vec<&Reading> = readings
        .iter()
        .filter(|reading| reading.echo > quiet)
        .collect();
    let mut errors: Vec<f64> = loud.iter().map(|reading| reading.error).collect();
    errors.sort_by(f64::total_cmp);
    let mut spread = *errors.get(errors.len() / 2)?;
    for _ in 0..ROUNDS {
        let mut over = 0.0;
        let mut weights = 0.0;
        for reading in &loud {
            let weight = trust(spread, reading).powi(2);
            over += weight * (reading.swing.norm_sqr().min(WIDEST) - reading.error);
            weights += weight;
        }
        spread = (over / (weights + FLOOR)).max(LEAST_SPREAD);
    }
    Some(spread)
}

pub(super) fn follow(
    heard: &[Complex32],
    echo: &mut [Complex32],
    lost: &[bool],
    band: &Range<usize>,
) {
    let length = lost.len();
    let bins = heard.len() / length;
    let mut spectra = Spectra {
        heard,
        echo,
        lost,
        length,
    };
    spectra.follow(band, 0..bins, Swing::Level);
    for start in BANDS.step_by(BAND_BINS) {
        let part = start..start + BAND_BINS;
        spectra.follow(&part, part.clone(), Swing::LevelAndPhase);
    }
}
