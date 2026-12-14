use std::{error::Error, fmt};

use rustfft::{FftPlannerScalar, num_complex::Complex32};

pub const PROBE_FRAMES: usize = 36_000;
pub const LONG_PROBE_FRAMES: usize = 2 * PROBE_FRAMES;
pub const MOST_DELAY_FRAMES: usize = 14_400;
const PROBE_RMS: f32 = 0.031_622_78;
const SEED: u32 = 0x2545_F491;
const SEGMENT_FRAMES: usize = 4_096;
const HOP_FRAMES: usize = SEGMENT_FRAMES / 4;
const OVERLAP_COST: f32 = 2.0;
const LOWEST_HZ: f32 = 80.0;
const HIGHEST_HZ: f32 = 12_000.0;
const PROBE_LOWEST_HZ: f32 = 70.0;
const PROBE_HIGHEST_HZ: f32 = 13_000.0;
const BOUND_SPREAD: f32 = 1.5;
const SURE_SPREAD: f32 = 3.0;
const SEEN_SPREAD: f32 = 5.0;
const LEAST_VARIANCE: f32 = 1e-12;
const MARGIN: f32 = 0.5;
const SPARE: f32 = 1.6;
const LOUDEST: f32 = 4.0;
const MOST_OVER: f32 = 6.0;
const MOST_OVER_ALONE: f32 = 2.0 * MOST_OVER;
const NEARLY: f32 = 1.3;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Verdict {
    Safe,
    Loop,
    Unsure,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Coupling {
    pub gain: f32,
    pub sure: f32,
    pub bound: f32,
    pub frequency: f32,
    pub delay_frames: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Turn {
    Quiet,
    Louder,
    Again,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Probe {
    turn: Turn,
    loudness: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Heard {
    pub alone: Coupling,
    pub gathered: Coupling,
}

#[derive(Clone, Copy, Debug)]
pub struct Echo<'a> {
    pub played: &'a [f32],
    pub heard: &'a [f32],
    pub sample_rate: u32,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Evidence {
    bins: Vec<Weighed>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Weighed {
    gains: f32,
    weight: f32,
}

impl Weighed {
    fn of(gain: f32, variance: f32) -> Self {
        let weight = 1.0 / variance.max(LEAST_VARIANCE);
        Self {
            gains: gain * weight,
            weight,
        }
    }

    fn add(&mut self, other: Self) {
        self.gains += other.gains;
        self.weight += other.weight;
    }

    fn bound(self) -> f32 {
        if self.weight > 0.0 {
            self.gains / self.weight + BOUND_SPREAD / libm::sqrtf(self.weight)
        } else {
            0.0
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CouplingError {
    Short { played: usize, heard: usize },
    Rate(u32),
}

impl fmt::Display for CouplingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Short { played, heard } => write!(
                formatter,
                "a probe of {played} frames heard in {heard} frames is too short to measure, it needs {SEGMENT_FRAMES} frames heard at least as long"
            ),
            Self::Rate(rate) => write!(formatter, "a rate of {rate} Hz cannot be measured"),
        }
    }
}

impl Error for CouplingError {}

#[must_use]
pub fn decibels(gain: f32) -> f32 {
    20.0 * libm::log10f(gain.max(f32::MIN_POSITIVE))
}

impl Coupling {
    #[must_use]
    pub fn most_reach(&self) -> f32 {
        MARGIN / self.bound
    }

    #[must_use]
    pub fn verdict(&self, reach: f32) -> Verdict {
        if reach <= self.most_reach() {
            Verdict::Safe
        } else if self.sure * reach > MARGIN {
            Verdict::Loop
        } else {
            Verdict::Unsure
        }
    }

    fn over(&self, reach: f32) -> f32 {
        reach / self.most_reach()
    }
}

impl Probe {
    pub const FIRST: Self = Self {
        turn: Turn::Quiet,
        loudness: 1.0,
    };

    #[must_use]
    pub fn sound(&self, sample_rate: u32) -> Vec<f32> {
        let frames = match self.turn {
            Turn::Quiet => PROBE_FRAMES,
            Turn::Louder | Turn::Again => LONG_PROBE_FRAMES,
        };
        let mut samples = probe(sample_rate, frames);
        for sample in &mut samples {
            *sample *= self.loudness;
        }
        samples
    }

    #[must_use]
    pub fn next(&self, heard: &Heard, reach: f32) -> Option<Self> {
        let over = heard.gathered.over(reach);
        let unsure = heard.gathered.verdict(reach) == Verdict::Unsure;
        match self.turn {
            Turn::Quiet if unsure && over <= MOST_OVER => Some(Self {
                turn: Turn::Louder,
                loudness: (heard.alone.over(reach) * SPARE).min(LOUDEST),
            }),
            Turn::Louder if unsure && over <= NEARLY => Some(Self {
                turn: Turn::Again,
                loudness: self.loudness,
            }),
            Turn::Quiet | Turn::Louder | Turn::Again => None,
        }
    }
}

#[must_use]
pub fn probe(sample_rate: u32, frames: usize) -> Vec<f32> {
    let mut noise = white_noise(frames);
    let mut planner = FftPlannerScalar::new();
    planner.plan_fft_forward(frames).process(&mut noise);
    let resolution = rate_of(sample_rate) / to_f32(frames);
    for (bin, value) in noise.iter_mut().enumerate() {
        let frequency = to_f32(bin.min(frames - bin)) * resolution;
        *value *= if (PROBE_LOWEST_HZ..=PROBE_HIGHEST_HZ).contains(&frequency) {
            libm::sqrtf(PROBE_LOWEST_HZ / frequency)
        } else {
            0.0
        };
    }
    planner.plan_fft_inverse(frames).process(&mut noise);
    let power = noise.iter().map(|value| value.re * value.re).sum::<f32>() / to_f32(frames);
    let scale = PROBE_RMS / libm::sqrtf(power.max(f32::MIN_POSITIVE));
    noise.iter().map(|value| value.re * scale).collect()
}

fn white_noise(frames: usize) -> Vec<Complex32> {
    let mut state = SEED;
    (0..frames)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            let unit = f32::from(u16::try_from(state >> 16).unwrap_or(0)) / 32_768.0 - 1.0;
            Complex32::new(unit, 0.0)
        })
        .collect()
}

impl Evidence {
    pub fn hear(&mut self, echo: &Echo<'_>, reach: f32) -> Result<Heard, CouplingError> {
        let (alone, bins) = measure(echo)?;
        if alone.over(reach) > MOST_OVER_ALONE {
            return Ok(Heard {
                alone,
                gathered: alone,
            });
        }
        if self.bins.len() == bins.len() {
            for (bin, found) in self.bins.iter_mut().zip(bins) {
                bin.add(found);
            }
        } else {
            self.bins = bins;
        }
        let resolution = rate_of(echo.sample_rate) / to_f32(SEGMENT_FRAMES);
        let mut gathered = Coupling {
            bound: 0.0,
            ..alone
        };
        for (bin, weighed) in self.bins.iter().enumerate() {
            let bound = weighed.bound();
            if bound > gathered.bound {
                gathered.bound = bound;
                gathered.frequency = to_f32(bin) * resolution;
            }
        }
        if gathered.bound < alone.sure {
            gathered = alone;
        }
        Ok(Heard { alone, gathered })
    }
}

pub fn coupling(
    played: &[f32],
    heard: &[f32],
    sample_rate: u32,
) -> Result<Coupling, CouplingError> {
    let echo = Echo {
        played,
        heard,
        sample_rate,
    };
    measure(&echo).map(|(found, _)| found)
}

fn measure(echo: &Echo<'_>) -> Result<(Coupling, Vec<Weighed>), CouplingError> {
    let Echo {
        played,
        heard,
        sample_rate,
    } = *echo;
    if played.len() < SEGMENT_FRAMES || heard.len() < played.len() {
        return Err(CouplingError::Short {
            played: played.len(),
            heard: heard.len(),
        });
    }
    if sample_rate == 0 {
        return Err(CouplingError::Rate(sample_rate));
    }
    let most_lag = heard.len() - played.len();
    let mut planner = FftPlannerScalar::new();
    let delay_frames = delay_of(&mut planner, played, heard, most_lag);
    let spectra = Spectra::of(&mut planner, played, &heard[delay_frames..]);
    Ok(spectra.coupling(sample_rate, delay_frames))
}

fn delay_of(
    planner: &mut FftPlannerScalar<f32>,
    played: &[f32],
    heard: &[f32],
    most_lag: usize,
) -> usize {
    let size = (played.len() + heard.len()).next_power_of_two();
    let forward = planner.plan_fft_forward(size);
    let inverse = planner.plan_fft_inverse(size);
    let mut sent = padded(played, size);
    let mut crossed = padded(heard, size);
    forward.process(&mut sent);
    forward.process(&mut crossed);
    for (caught, sent_bin) in crossed.iter_mut().zip(&sent) {
        *caught *= sent_bin.conj();
    }
    inverse.process(&mut crossed);
    crossed[..=most_lag]
        .iter()
        .enumerate()
        .max_by(|first, second| first.1.re.abs().total_cmp(&second.1.re.abs()))
        .map_or(0, |(lag, _)| lag)
}

fn padded(samples: &[f32], size: usize) -> Vec<Complex32> {
    let mut buffer = vec![Complex32::default(); size];
    for (slot, sample) in buffer.iter_mut().zip(samples) {
        slot.re = *sample;
    }
    buffer
}

struct Spectra {
    played: Vec<f32>,
    heard: Vec<f32>,
    crossed: Vec<Complex32>,
    segments: usize,
}

impl Spectra {
    fn of(planner: &mut FftPlannerScalar<f32>, played: &[f32], heard: &[f32]) -> Self {
        let forward = planner.plan_fft_forward(SEGMENT_FRAMES);
        let window = hann();
        let bins = SEGMENT_FRAMES / 2 + 1;
        let mut spectra = Self {
            played: vec![0.0; bins],
            heard: vec![0.0; bins],
            crossed: vec![Complex32::default(); bins],
            segments: 0,
        };
        let mut sent = vec![Complex32::default(); SEGMENT_FRAMES];
        let mut caught = vec![Complex32::default(); SEGMENT_FRAMES];
        let span = played.len().min(heard.len());
        let mut start = 0;
        while start + SEGMENT_FRAMES <= span {
            windowed(&mut sent, &played[start..], &window);
            windowed(&mut caught, &heard[start..], &window);
            forward.process(&mut sent);
            forward.process(&mut caught);
            spectra.add(&sent, &caught);
            start += HOP_FRAMES;
        }
        spectra
    }

    fn add(&mut self, sent: &[Complex32], caught: &[Complex32]) {
        let bins = self.played.len();
        for (bin, (played, heard)) in sent.iter().zip(caught).take(bins).enumerate() {
            self.played[bin] += played.norm_sqr();
            self.heard[bin] += heard.norm_sqr();
            self.crossed[bin] += heard * played.conj();
        }
        self.segments += 1;
    }

    fn coupling(&self, sample_rate: u32, delay_frames: usize) -> (Coupling, Vec<Weighed>) {
        let resolution = rate_of(sample_rate) / to_f32(SEGMENT_FRAMES);
        let lowest = bin_of(LOWEST_HZ / resolution).max(1);
        let highest = bin_of(HIGHEST_HZ / resolution).min(self.played.len() - 1);
        let freedom = ((to_f32(self.segments) - 1.0) / OVERLAP_COST).max(1.0);
        let mut found = Coupling {
            gain: 0.0,
            sure: 0.0,
            bound: 0.0,
            frequency: 0.0,
            delay_frames,
        };
        let mut bins = vec![Weighed::default(); self.played.len()];
        for bin in lowest..=highest {
            let played = self.played[bin];
            if played <= 0.0 {
                continue;
            }
            let crossed = self.crossed[bin];
            let gain = libm::sqrtf(crossed.norm_sqr()) / played;
            let residual = (self.heard[bin] - crossed.norm_sqr() / played).max(0.0);
            let variance = residual / (played * freedom);
            let deviation = libm::sqrtf(variance);
            let bound = gain + BOUND_SPREAD * deviation;
            bins[bin] = Weighed::of(gain, variance);
            found.gain = found.gain.max(gain);
            if gain > SEEN_SPREAD * deviation {
                found.sure = found.sure.max(gain - SURE_SPREAD * deviation);
            }
            if bound > found.bound {
                found.bound = bound;
                found.frequency = to_f32(bin) * resolution;
            }
        }
        (found, bins)
    }
}

fn windowed(buffer: &mut [Complex32], samples: &[f32], window: &[f32]) {
    for ((slot, sample), weight) in buffer.iter_mut().zip(samples).zip(window) {
        *slot = Complex32::new(sample * weight, 0.0);
    }
}

fn hann() -> Vec<f32> {
    let length = to_f32(SEGMENT_FRAMES);
    (0..SEGMENT_FRAMES)
        .map(|index| {
            let phase = std::f32::consts::TAU * to_f32(index) / length;
            0.5 - 0.5 * libm::cosf(phase)
        })
        .collect()
}

#[expect(
    clippy::cast_precision_loss,
    reason = "frames and bins of a probe are far below 2^24"
)]
const fn to_f32(value: usize) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a sample rate is far below 2^24"
)]
const fn rate_of(rate: u32) -> f32 {
    rate as f32
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a bin is a small positive number"
)]
fn bin_of(bins: f32) -> usize {
    libm::roundf(bins.max(0.0)) as usize
}
