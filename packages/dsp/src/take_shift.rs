use std::ops::Range;

use crate::band_pass::BandPass;

const STEP_SECONDS: f64 = 0.01;
const LOW_RATE: f64 = 16_000.0;
const BANDS: [(f64, f64); 4] = [
    (150.0, 500.0),
    (500.0, 1_200.0),
    (1_200.0, 2_800.0),
    (2_800.0, 6_000.0),
];
const USUAL_SHARE: f64 = 0.8;
const LOUDNESS: f64 = 30.0;
const SMOOTHING: f64 = 0.5;
const RISE_STEPS: usize = 4;
const SILENT_POWER: f64 = 1e-12;

const WINDOW_STEPS: usize = 400;
const WINDOW_EVERY: usize = 100;
const REACH_STEPS: usize = 50;
const LAG_COUNT: usize = 2 * REACH_STEPS + 1;
const LOUD_SHARE: f64 = 0.95;
const GATE_DB: f64 = 25.0;
const LEAST_SUNG_IN_WINDOW: usize = 140;
const LEAST_SUNG_STEPS: usize = 800;
const LEAST_WINDOWS: usize = 4;
const LEAST_LIKENESS: f64 = 0.2;
const NEAR_STEPS: usize = 5;
const NEAR_SHARE: f64 = 0.65;
const HALVES_STEPS: usize = 4;

type Curve = [f64; LAG_COUNT];

#[derive(Clone, Copy, Debug)]
pub struct Stretch {
    pub start_frame: f64,
    pub frame_count: f64,
    pub tempo: f64,
    pub sample_rate: f64,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the steps and windows of a take are far below the f64 mantissa"
)]
const fn to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a negative value is clamped to 0 and a take has fewer steps than usize"
)]
const fn to_count(value: f64) -> usize {
    value.max(0.0) as usize
}

fn quantile(values: &[f64], share: f64) -> f64 {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let index = to_count(share * to_f64(sorted.len().saturating_sub(1)));
    sorted.get(index).copied().unwrap_or(0.0)
}

fn band_passes(sample_rate: f64) -> [BandPass; BANDS.len()] {
    BANDS.map(|(low, high)| {
        let middle = (low * high).sqrt();
        BandPass::new(middle, middle / (high - low), sample_rate)
    })
}

fn add_rises(rises: &mut [f64], powers: &[f64]) {
    let usual = quantile(powers, USUAL_SHARE).max(SILENT_POWER);
    let mut level = 0.0;
    let smooth: Vec<f64> = powers
        .iter()
        .map(|power| {
            level += SMOOTHING * (libm::log2(1.0 + LOUDNESS * power / usual) - level);
            level
        })
        .collect();
    for (rise, near) in rises
        .iter_mut()
        .skip(RISE_STEPS / 2)
        .zip(smooth.windows(RISE_STEPS + 1))
    {
        *rise += (near[RISE_STEPS] - near[0]).max(0.0);
    }
}

struct Steps {
    rises: Vec<f64>,
    sung: Vec<bool>,
}

pub struct Ear {
    start_frame: f64,
    step_frames: f64,
    pace: f64,
    every: usize,
    low_rate: f64,
    passes: [BandPass; BANDS.len()],
    powers: [Vec<f64>; BANDS.len()],
    heard: Vec<f64>,
    next_frame: Option<f64>,
    sum: f64,
    taken: usize,
}

impl Ear {
    fn new(stretch: Stretch, pace: f64) -> Self {
        let step_frames = stretch.sample_rate * STEP_SECONDS * stretch.tempo;
        let count = to_count((stretch.frame_count / step_frames).ceil());
        let every = to_count((stretch.sample_rate / LOW_RATE).round()).max(1);
        let low_rate = stretch.sample_rate / to_f64(every);
        Self {
            start_frame: stretch.start_frame,
            step_frames,
            pace,
            every,
            low_rate,
            passes: band_passes(low_rate),
            powers: BANDS.map(|_| vec![0.0; count]),
            heard: vec![0.0; count],
            next_frame: None,
            sum: 0.0,
            taken: 0,
        }
    }

    pub fn hear(&mut self, song_frame: f64, samples: impl IntoIterator<Item = f64>) {
        let goes_on = self
            .next_frame
            .is_some_and(|next| (next - song_frame).abs() <= self.pace);
        if !goes_on {
            self.passes = band_passes(self.low_rate);
            self.sum = 0.0;
            self.taken = 0;
        }
        let mut frame = song_frame;
        for sample in samples {
            self.sum += sample;
            self.taken += 1;
            if self.taken == self.every {
                self.add(frame);
            }
            frame += self.pace;
        }
        self.next_frame = Some(frame);
    }

    fn add(&mut self, song_frame: f64) {
        let value = self.sum / to_f64(self.every);
        self.sum = 0.0;
        self.taken = 0;
        let step = ((song_frame - self.start_frame) / self.step_frames).floor();
        let index = (step >= 0.0).then(|| to_count(step));
        for (pass, powers) in self.passes.iter_mut().zip(&mut self.powers) {
            let filtered = pass.filter(value);
            if let Some(power) = index.and_then(|place| powers.get_mut(place)) {
                *power += filtered * filtered;
            }
        }
        if let Some(count) = index.and_then(|place| self.heard.get_mut(place)) {
            *count += 1.0;
        }
    }

    fn steps(&self) -> Steps {
        let mut rises = vec![0.0; self.heard.len()];
        let mut whole = vec![0.0; self.heard.len()];
        for powers in &self.powers {
            let mean: Vec<f64> = powers
                .iter()
                .zip(&self.heard)
                .map(|(power, count)| power / count.max(1.0))
                .collect();
            add_rises(&mut rises, &mean);
            for (sum, power) in whole.iter_mut().zip(&mean) {
                *sum += power;
            }
        }
        let loud: Vec<f64> = whole
            .iter()
            .map(|power| 10.0 * libm::log10(power + SILENT_POWER))
            .collect();
        let gate = quantile(&loud, LOUD_SHARE) - GATE_DB;
        Steps {
            rises,
            sung: loud.iter().map(|level| *level > gate).collect(),
        }
    }
}

fn compare(singer: &[f64], voice: &[f64], window: &Range<usize>) -> Curve {
    let one = &singer[window.clone()];
    let count = to_f64(one.len());
    let one_sum: f64 = one.iter().sum();
    let one_power: f64 = one.iter().map(|value| value * value).sum();
    let mut curve = [0.0; LAG_COUNT];
    for (lag, likeness) in curve.iter_mut().enumerate() {
        let mut sum = 0.0;
        let mut power = 0.0;
        let mut common = 0.0;
        for (step, value) in window.clone().zip(one) {
            let other = (step + lag)
                .checked_sub(REACH_STEPS)
                .and_then(|index| voice.get(index))
                .copied()
                .unwrap_or(0.0);
            sum += other;
            power += other * other;
            common += value * other;
        }
        let spread = (one_power - one_sum * one_sum / count) * (power - sum * sum / count);
        if spread > 0.0 {
            *likeness = (common - one_sum * sum / count) / spread.sqrt();
        }
    }
    curve
}

fn mean_of(curves: &[Curve]) -> Curve {
    let mut mean = [0.0; LAG_COUNT];
    for curve in curves {
        for (sum, value) in mean.iter_mut().zip(curve) {
            *sum += value / to_f64(curves.len());
        }
    }
    mean
}

fn top_of(curve: &Curve) -> usize {
    let mut top = 0;
    for (lag, likeness) in curve.iter().enumerate() {
        if *likeness > curve[top] {
            top = lag;
        }
    }
    top
}

fn steady_lag(curves: &[Curve]) -> Option<usize> {
    let whole = mean_of(curves);
    let top = top_of(&whole);
    let near = curves
        .iter()
        .filter(|curve| top_of(curve).abs_diff(top) <= NEAR_STEPS)
        .count();
    let (first, second) = curves.split_at(curves.len() / 2);
    let apart = top_of(&mean_of(first)).abs_diff(top_of(&mean_of(second)));
    let steady = whole[top] >= LEAST_LIKENESS
        && to_f64(near) >= to_f64(curves.len()) * NEAR_SHARE
        && apart <= HALVES_STEPS;
    steady.then_some(top)
}

pub struct TakeShift {
    pub singer: Ear,
    pub voice: Ear,
}

impl TakeShift {
    #[must_use]
    pub fn new(stretch: Stretch) -> Self {
        Self {
            singer: Ear::new(stretch, 1.0),
            voice: Ear::new(stretch, stretch.tempo),
        }
    }

    #[must_use]
    pub fn late_seconds(&self) -> Option<f64> {
        let singer = self.singer.steps();
        let voice = self.voice.steps();
        let together: Vec<bool> = singer
            .sung
            .iter()
            .zip(&voice.sung)
            .map(|(one, other)| *one && *other)
            .collect();
        let sung = |steps: &[bool]| steps.iter().filter(|step| **step).count();
        let curves: Vec<Curve> = (0..)
            .step_by(WINDOW_EVERY)
            .map(|from| from..from + WINDOW_STEPS)
            .take_while(|window| window.end <= together.len())
            .filter(|window| sung(&together[window.clone()]) >= LEAST_SUNG_IN_WINDOW)
            .map(|window| compare(&singer.rises, &voice.rises, &window))
            .collect();
        if sung(&together) < LEAST_SUNG_STEPS || curves.len() < LEAST_WINDOWS {
            return None;
        }
        steady_lag(&curves).map(|lag| (to_f64(lag) - to_f64(REACH_STEPS)) * STEP_SECONDS)
    }
}
