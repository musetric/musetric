use super::{purity::is_click, schedule::CLICK_COUNT};

const CLEAR_CLICK_RATIO: f64 = 10.0;
const FAINT_CLICK_RATIO: f64 = 7.0;
const NOISY_ROOM_LEVEL: f64 = 0.01;
const CLICK_SPREAD_SECONDS: f64 = 0.01;
const MINIMUM_CLICK_COUNT: usize = 3;
const SILENCE_LEVEL: f64 = 1e-6;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Peak {
    pub click_frame: f64,
    pub onset_frame: f64,
    pub peak_value: f64,
    pub noise_value: f64,
    pub tone: f64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Verdict {
    Clear,
    Faint,
    Stray,
    Missed,
}

impl Verdict {
    pub const NAMES: [&'static str; 4] = ["clear", "faint", "stray", "missed"];

    #[must_use]
    pub const fn code(self) -> usize {
        match self {
            Self::Clear => 0,
            Self::Faint => 1,
            Self::Stray => 2,
            Self::Missed => 3,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Outcome {
    Measured {
        frame_counts: Vec<f64>,
        latency: f64,
    },
    Quiet,
    Unsteady,
    Noisy,
    Silent,
}

impl Outcome {
    pub const NAMES: [&'static str; 5] = ["measured", "quiet", "unsteady", "noisy", "silent"];

    #[must_use]
    pub const fn code(&self) -> usize {
        match self {
            Self::Measured { .. } => 0,
            Self::Quiet => 1,
            Self::Unsteady => 2,
            Self::Noisy => 3,
            Self::Silent => 4,
        }
    }
}

fn stands_above(peak: &Peak, ratio: f64) -> bool {
    peak.peak_value > SILENCE_LEVEL && peak.peak_value >= peak.noise_value * ratio
}

fn delay(peak: &Peak) -> f64 {
    (peak.onset_frame - peak.click_frame).max(0.0)
}

fn click_frame_counts(peaks: &[Peak], ratio: f64) -> Vec<f64> {
    peaks
        .iter()
        .filter(|peak| stands_above(peak, ratio) && is_click(peak.tone))
        .map(delay)
        .collect()
}

fn sound_frame_counts(peaks: &[Peak]) -> Vec<f64> {
    peaks
        .iter()
        .filter(|peak| stands_above(peak, CLEAR_CLICK_RATIO))
        .map(delay)
        .collect()
}

#[must_use]
pub fn median(values: &[f64]) -> Option<f64> {
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    sorted.get(sorted.len() / 2).copied()
}

fn agrees(frame_count: f64, median_frame_count: f64, sample_rate: f64) -> bool {
    (frame_count - median_frame_count).abs() <= CLICK_SPREAD_SECONDS * sample_rate
}

fn agreeing(frame_counts: &[f64], sample_rate: f64) -> Vec<f64> {
    if frame_counts.len() < MINIMUM_CLICK_COUNT {
        return Vec::new();
    }
    let Some(middle) = median(frame_counts) else {
        return Vec::new();
    };
    frame_counts
        .iter()
        .copied()
        .filter(|frame_count| agrees(*frame_count, middle, sample_rate))
        .collect()
}

fn loudness(peak: &Peak) -> Verdict {
    if stands_above(peak, CLEAR_CLICK_RATIO) {
        return Verdict::Clear;
    }
    if stands_above(peak, FAINT_CLICK_RATIO) {
        Verdict::Faint
    } else {
        Verdict::Missed
    }
}

#[must_use]
pub fn verdict(peak: &Peak) -> Verdict {
    if is_click(peak.tone) {
        loudness(peak)
    } else {
        Verdict::Missed
    }
}

fn every_sound_agrees(peaks: &[Peak], sample_rate: f64) -> bool {
    agreeing(&sound_frame_counts(peaks), sample_rate).len() == CLICK_COUNT
}

fn is_click_heard(peaks: &[Peak]) -> bool {
    peaks.iter().any(|peak| verdict(peak) != Verdict::Missed)
}

#[must_use]
pub fn verdicts(peaks: &[Peak], sample_rate: f64) -> Vec<Verdict> {
    if every_sound_agrees(peaks, sample_rate) {
        return peaks.iter().map(loudness).collect();
    }
    let judged: Vec<Verdict> = peaks.iter().map(verdict).collect();
    let clear = click_frame_counts(peaks, CLEAR_CLICK_RATIO);
    if clear.len() < MINIMUM_CLICK_COUNT {
        return judged;
    }
    let Some(middle) = median(&clear) else {
        return judged;
    };
    judged
        .iter()
        .zip(peaks)
        .map(|(found, peak)| {
            if *found == Verdict::Clear && !agrees(delay(peak), middle, sample_rate) {
                Verdict::Stray
            } else {
                *found
            }
        })
        .collect()
}

#[must_use]
pub fn outcome(peaks: &[Peak], sample_rate: f64) -> Outcome {
    let sounds = sound_frame_counts(peaks);
    let clear = if every_sound_agrees(peaks, sample_rate) {
        sounds.clone()
    } else {
        click_frame_counts(peaks, CLEAR_CLICK_RATIO)
    };
    let measured = agreeing(&clear, sample_rate);
    if measured.len() >= MINIMUM_CLICK_COUNT
        && let Some(latency) = median(&measured)
    {
        return Outcome::Measured {
            frame_counts: measured,
            latency,
        };
    }
    let faint = agreeing(&click_frame_counts(peaks, FAINT_CLICK_RATIO), sample_rate);
    if faint.len() >= MINIMUM_CLICK_COUNT {
        return Outcome::Quiet;
    }
    if sounds.len() >= MINIMUM_CLICK_COUNT && is_click_heard(peaks) {
        return Outcome::Unsteady;
    }
    let noise: Vec<f64> = peaks.iter().map(|peak| peak.noise_value).collect();
    match median(&noise) {
        Some(level) if level >= NOISY_ROOM_LEVEL => Outcome::Noisy,
        _ => Outcome::Silent,
    }
}
