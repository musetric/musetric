use std::f64::consts::PI;

use super::{
    analysis::{Peak, Verdict, verdict},
    schedule::CLICK_FREQUENCY,
};
use crate::render::js_round;

const ONSET_RATIO: f64 = 0.5;
const BAND_QUALITY: f64 = 3.0;
const LEVEL_PERIOD_SECONDS: f64 = 0.01;
const QUIET_WARM_UP_SECONDS: f64 = 0.02;
const QUIET_TIME_SECONDS: f64 = 0.3;
const QUIET_GATE_RATIO: f64 = 4.0;
const FADED_RATIO: f64 = 0.25;
const FADE_LIMIT_SECONDS: f64 = 0.1;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    Level {
        click_index: Option<usize>,
        level: f64,
        quiet: f64,
    },
    Heard {
        click_index: usize,
        peak: Peak,
    },
    Closed {
        click_index: usize,
        peak: Peak,
    },
    Done,
}

struct BandPass {
    b0: f64,
    a1: f64,
    a2: f64,
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

impl BandPass {
    fn new(frequency: f64, sample_rate: f64) -> Self {
        let w0 = (2.0 * PI * frequency) / sample_rate;
        let alpha = libm::sin(w0) / (2.0 * BAND_QUALITY);
        let a0 = 1.0 + alpha;
        Self {
            b0: alpha / a0,
            a1: (-2.0 * libm::cos(w0)) / a0,
            a2: (1.0 - alpha) / a0,
            x1: 0.0,
            x2: 0.0,
            y1: 0.0,
            y2: 0.0,
        }
    }

    fn filter(&mut self, x: f64) -> f64 {
        let y = self.b0 * (x - self.x2) - self.a1 * self.y1 - self.a2 * self.y2;
        self.x2 = self.x1;
        self.x1 = x;
        self.y2 = self.y1;
        self.y1 = y;
        y
    }
}

struct Quiet {
    warm_up: f64,
    step: f64,
    frames: f64,
    value: f64,
}

impl Quiet {
    fn new(sample_rate: f64) -> Self {
        Self {
            warm_up: js_round(QUIET_WARM_UP_SECONDS * sample_rate),
            step: 1.0 / (QUIET_TIME_SECONDS * sample_rate),
            frames: 0.0,
            value: 0.0,
        }
    }

    fn add(&mut self, level: f64) {
        if self.frames < self.warm_up {
            self.frames += 1.0;
            self.value += (level - self.value) / self.frames;
            return;
        }
        if level < self.value * QUIET_GATE_RATIO {
            self.value += (level - self.value) * self.step;
        }
    }
}

struct Window {
    click_frame: f64,
    levels: Vec<f32>,
    level_sum: f64,
    peak_offset: usize,
    peak_value: f64,
    block_peak_value: f64,
    judged_peak_offset: Option<usize>,
    heard: bool,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the levels of a click's window are far below the f64 mantissa"
)]
const fn to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an offset into a click's window is a whole number from 0 up to its length"
)]
const fn to_offset(value: f64) -> usize {
    value as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a level of a click's window is kept as an f32, as the worklet kept it"
)]
const fn to_sample(value: f64) -> f32 {
    value as f32
}

fn mean_level(levels: &[f32]) -> f64 {
    let sum: f64 = levels.iter().map(|level| f64::from(*level)).sum();
    if levels.is_empty() {
        0.0
    } else {
        sum / to_f64(levels.len())
    }
}

impl Window {
    fn onset_offset(&self) -> usize {
        let threshold = self.peak_value * ONSET_RATIO;
        self.levels[..self.peak_offset]
            .iter()
            .position(|level| f64::from(*level) >= threshold)
            .unwrap_or(self.peak_offset)
    }

    fn peak(&self) -> Peak {
        Peak {
            click_frame: self.click_frame,
            onset_frame: self.click_frame + to_f64(self.onset_offset()),
            peak_value: self.peak_value,
            noise_value: mean_level(&self.levels),
        }
    }

    fn heard_peak(&self, filled: f64) -> Option<Peak> {
        let onset = self.onset_offset();
        if onset == 0 {
            return None;
        }
        let lead = mean_level(&self.levels[..onset]);
        let onset_frame = self.click_frame + to_f64(onset);
        let rising = Peak {
            click_frame: self.click_frame,
            onset_frame,
            peak_value: self.peak_value,
            noise_value: lead,
        };
        if verdict(&rising) == Verdict::Missed {
            return None;
        }
        let length = to_f64(self.levels.len());
        let rest = length - filled;
        Some(Peak {
            noise_value: (self.level_sum + lead * rest) / length,
            ..rising
        })
    }
}

pub struct Start<'frames> {
    pub click_frames: &'frames [f64],
    pub end_frame: f64,
    pub sample_rate: f64,
}

struct Run {
    click_frames: Vec<f64>,
    end_frame: f64,
    windows: Vec<Window>,
    band_pass: BandPass,
    quiet: Quiet,
    level_period: f64,
    fade_limit: f64,
    click_index: usize,
    closed_count: usize,
    level_frames: f64,
    level_peak: f64,
}

impl Run {
    fn search_end(&self, index: usize) -> f64 {
        self.click_frames
            .get(index + 1)
            .copied()
            .unwrap_or(self.end_frame)
    }
}

pub struct Detector {
    run: Option<Run>,
    collecting: bool,
    events: Vec<Event>,
    peaks: Vec<Peak>,
}

impl Default for Detector {
    fn default() -> Self {
        Self::new()
    }
}

impl Detector {
    #[must_use]
    pub const fn new() -> Self {
        Self {
            run: None,
            collecting: false,
            events: Vec::new(),
            peaks: Vec::new(),
        }
    }

    pub fn start(&mut self, start: &Start<'_>) {
        let click_frames = start.click_frames.to_vec();
        let end_frame = start.end_frame;
        let windows = click_frames
            .iter()
            .enumerate()
            .map(|(index, click_frame)| {
                let search_end = click_frames.get(index + 1).copied().unwrap_or(end_frame);
                Window {
                    click_frame: *click_frame,
                    levels: vec![0.0; to_offset((search_end - click_frame).max(0.0))],
                    level_sum: 0.0,
                    peak_offset: 0,
                    peak_value: 0.0,
                    block_peak_value: 0.0,
                    judged_peak_offset: None,
                    heard: false,
                }
            })
            .collect();
        self.run = Some(Run {
            click_frames,
            end_frame,
            windows,
            band_pass: BandPass::new(CLICK_FREQUENCY, start.sample_rate),
            quiet: Quiet::new(start.sample_rate),
            level_period: js_round(LEVEL_PERIOD_SECONDS * start.sample_rate),
            fade_limit: js_round(FADE_LIMIT_SECONDS * start.sample_rate),
            click_index: 0,
            closed_count: 0,
            level_frames: 0.0,
            level_peak: 0.0,
        });
        self.collecting = true;
    }

    pub fn drain_events(&mut self, mut post: impl FnMut(&Event, &[Peak])) {
        for event in &self.events {
            post(event, &self.peaks);
        }
        self.events.clear();
    }

    pub fn process(&mut self, frame: f64, input: Option<&[f32]>) {
        if !self.collecting {
            return;
        }
        let Some(run) = self.run.as_mut() else {
            return;
        };
        let Some(samples) = input else {
            if frame >= run.end_frame {
                self.finish();
            }
            return;
        };
        self.process_input(frame, samples);
    }

    fn finish(&mut self) {
        self.collecting = false;
        self.peaks.clear();
        if let Some(run) = self.run.as_mut() {
            let count = run.windows.len();
            run.close_up_to(count, &mut self.events);
            self.peaks.extend(run.windows.iter().map(Window::peak));
        }
        self.events.push(Event::Done);
    }
}

mod input;
