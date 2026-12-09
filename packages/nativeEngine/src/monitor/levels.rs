use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};

use super::FULL_SCALE;

const FIXED_SQUARES: f64 = 4_294_967_296.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Loudness {
    pub peak: f32,
    pub squares: f64,
    pub frames: u64,
}

impl Loudness {
    #[must_use]
    #[expect(
        clippy::cast_precision_loss,
        reason = "a measure reads seconds of frames, far below the f64 mantissa"
    )]
    pub fn rms(&self) -> f64 {
        if self.frames == 0 {
            return 0.0;
        }
        (self.squares / self.frames as f64).sqrt()
    }

    fn join(&mut self, other: Self) {
        self.peak = self.peak.max(other.peak);
        self.squares += other.squares;
        self.frames += other.frames;
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VoiceLevels {
    pub input: Loudness,
    pub mixed: Loudness,
    pub lowest_ceiling: f32,
    pub limited_frames: u64,
    pub cut_frames: u64,
}

impl Default for VoiceLevels {
    fn default() -> Self {
        Self {
            input: Loudness::default(),
            mixed: Loudness::default(),
            lowest_ceiling: FULL_SCALE,
            limited_frames: 0,
            cut_frames: 0,
        }
    }
}

impl VoiceLevels {
    pub fn join(&mut self, other: Self) {
        self.input.join(other.input);
        self.mixed.join(other.mixed);
        self.lowest_ceiling = self.lowest_ceiling.min(other.lowest_ceiling);
        self.limited_frames += other.limited_frames;
        self.cut_frames += other.cut_frames;
    }
}

#[derive(Clone, Copy, Default)]
pub(super) struct Heard {
    peak: f32,
    squares: f64,
    frames: usize,
    lowest_ceiling: Option<f32>,
    limited: usize,
    cuts: usize,
}

impl Heard {
    pub(super) fn hear(&mut self, sample: f32) {
        self.peak = self.peak.max(sample.abs());
        self.squares += f64::from(sample) * f64::from(sample);
        self.frames += 1;
    }

    pub(super) fn limit(&mut self, ceiling: f32, cut: bool) {
        self.lowest_ceiling = Some(self.lowest_ceiling.map_or(ceiling, |low| low.min(ceiling)));
        self.limited += usize::from(ceiling < FULL_SCALE);
        self.cuts += usize::from(cut);
    }
}

#[derive(Default)]
struct Meter {
    peak: AtomicU32,
    squares: AtomicU64,
    frames: AtomicU64,
}

impl Meter {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the squares of one call, at most 65536 frames of 16, fit u64 in fixed point"
    )]
    fn add(&self, heard: &Heard) {
        self.peak.fetch_max(heard.peak.to_bits(), Ordering::Relaxed);
        let fixed = (heard.squares * FIXED_SQUARES).round() as u64;
        self.squares.fetch_add(fixed, Ordering::Relaxed);
        self.frames
            .fetch_add(heard.frames as u64, Ordering::Relaxed);
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the squares of a measure are read every few seconds, far below the f64 mantissa"
    )]
    fn take(&self) -> Loudness {
        Loudness {
            peak: f32::from_bits(self.peak.swap(0, Ordering::Relaxed)),
            squares: self.squares.swap(0, Ordering::Relaxed) as f64 / FIXED_SQUARES,
            frames: self.frames.swap(0, Ordering::Relaxed),
        }
    }
}

pub(super) struct Meters {
    input: Meter,
    mixed: Meter,
    lowest_ceiling: AtomicU32,
    limited_frames: AtomicU64,
    cut_frames: AtomicU64,
}

impl Default for Meters {
    fn default() -> Self {
        Self {
            input: Meter::default(),
            mixed: Meter::default(),
            lowest_ceiling: AtomicU32::new(FULL_SCALE.to_bits()),
            limited_frames: AtomicU64::new(0),
            cut_frames: AtomicU64::new(0),
        }
    }
}

impl Meters {
    pub(super) fn hear_input(&self, heard: &Heard) {
        self.input.add(heard);
    }

    pub(super) fn hear_mixed(&self, heard: &Heard) {
        self.mixed.add(heard);
        self.limited_frames
            .fetch_add(heard.limited as u64, Ordering::Relaxed);
        self.cut_frames
            .fetch_add(heard.cuts as u64, Ordering::Relaxed);
        if let Some(ceiling) = heard.lowest_ceiling {
            self.lowest_ceiling
                .fetch_min(ceiling.to_bits(), Ordering::Relaxed);
        }
    }

    pub(super) fn take(&self) -> VoiceLevels {
        VoiceLevels {
            input: self.input.take(),
            mixed: self.mixed.take(),
            lowest_ceiling: f32::from_bits(
                self.lowest_ceiling
                    .swap(FULL_SCALE.to_bits(), Ordering::Relaxed),
            ),
            limited_frames: self.limited_frames.swap(0, Ordering::Relaxed),
            cut_frames: self.cut_frames.swap(0, Ordering::Relaxed),
        }
    }
}
