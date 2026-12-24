use std::f64::consts::PI;

use super::{
    analysis::{Peak, Verdict, verdict},
    frames::{to_f64, to_index, to_sample},
    schedule::{CLICK_COUNT, CLICK_FREQUENCY, longest_window},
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
const EVENTS_RESERVE: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    Level {
        click_index: Option<usize>,
        level: f64,
        quiet: Option<f64>,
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
    Failed,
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
    value: Option<f64>,
}

impl Quiet {
    fn new(sample_rate: f64) -> Self {
        Self {
            warm_up: js_round(QUIET_WARM_UP_SECONDS * sample_rate),
            step: 1.0 / (QUIET_TIME_SECONDS * sample_rate),
            frames: 0.0,
            value: None,
        }
    }

    fn add(&mut self, level: f64) {
        let Some(value) = &mut self.value else {
            if level > 0.0 {
                self.frames = 1.0;
                self.value = Some(level);
            }
            return;
        };
        if self.frames < self.warm_up {
            self.frames += 1.0;
            *value += (level - *value) / self.frames;
            return;
        }
        if level < *value * QUIET_GATE_RATIO {
            *value += (level - *value) * self.step;
        }
    }
}

fn mean_level(levels: &[f32]) -> f64 {
    let sum: f64 = levels.iter().map(|level| f64::from(*level)).sum();
    if levels.is_empty() {
        0.0
    } else {
        sum / to_f64(levels.len())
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

impl Window {
    fn new(capacity: usize) -> Self {
        Self {
            click_frame: 0.0,
            levels: Vec::with_capacity(capacity),
            level_sum: 0.0,
            peak_offset: 0,
            peak_value: 0.0,
            block_peak_value: 0.0,
            judged_peak_offset: None,
            heard: false,
        }
    }

    fn reset(&mut self, click_frame: f64, length: usize) {
        self.click_frame = click_frame;
        self.levels.clear();
        self.levels.resize(length, 0.0);
        self.level_sum = 0.0;
        self.peak_offset = 0;
        self.peak_value = 0.0;
        self.block_peak_value = 0.0;
        self.judged_peak_offset = None;
        self.heard = false;
    }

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
        let rising = Peak {
            click_frame: self.click_frame,
            onset_frame: self.click_frame + to_f64(onset),
            peak_value: self.peak_value,
            noise_value: lead,
        };
        if verdict(&rising) == Verdict::Missed {
            return None;
        }
        let length = to_f64(self.levels.len());
        Some(Peak {
            noise_value: (self.level_sum + lead * (length - filled)) / length,
            ..rising
        })
    }
}

enum Step {
    Next,
    Finish,
    Fail,
}

pub struct Detector {
    sample_rate: f64,
    click_frames: [f64; CLICK_COUNT],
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
    collecting: bool,
    events: Vec<Event>,
    peaks: Vec<Peak>,
}

impl Detector {
    #[must_use]
    pub fn new(sample_rate: f64) -> Self {
        let capacity = longest_window(sample_rate);
        Self {
            sample_rate,
            click_frames: [0.0; CLICK_COUNT],
            end_frame: 0.0,
            windows: (0..CLICK_COUNT).map(|_| Window::new(capacity)).collect(),
            band_pass: BandPass::new(CLICK_FREQUENCY, sample_rate),
            quiet: Quiet::new(sample_rate),
            level_period: js_round(LEVEL_PERIOD_SECONDS * sample_rate),
            fade_limit: js_round(FADE_LIMIT_SECONDS * sample_rate),
            click_index: 0,
            closed_count: 0,
            level_frames: 0.0,
            level_peak: 0.0,
            collecting: false,
            events: Vec::with_capacity(EVENTS_RESERVE),
            peaks: Vec::with_capacity(CLICK_COUNT),
        }
    }

    pub fn start(&mut self, click_frames: [f64; CLICK_COUNT], end_frame: f64) {
        self.click_frames = click_frames;
        self.end_frame = end_frame;
        for (index, window) in self.windows.iter_mut().enumerate() {
            let click_frame = click_frames[index];
            let search_end = click_frames.get(index + 1).copied().unwrap_or(end_frame);
            window.reset(click_frame, to_index((search_end - click_frame).max(0.0)));
        }
        self.band_pass = BandPass::new(CLICK_FREQUENCY, self.sample_rate);
        self.quiet = Quiet::new(self.sample_rate);
        self.click_index = 0;
        self.closed_count = 0;
        self.level_frames = 0.0;
        self.level_peak = 0.0;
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
        let Some(samples) = input else {
            if frame >= self.end_frame {
                self.finish();
            }
            return;
        };
        let mut at = frame;
        for sample in samples {
            match self.take(at, *sample) {
                Step::Next => at += 1.0,
                Step::Finish => {
                    self.finish();
                    return;
                }
                Step::Fail => {
                    self.collecting = false;
                    self.events.push(Event::Failed);
                    return;
                }
            }
        }
        let last_frame = frame + to_f64(samples.len()) - 1.0;
        if let Some(click_frame) = self
            .windows
            .get(self.click_index)
            .map(|click| click.click_frame)
            && last_frame >= click_frame
        {
            self.listen(last_frame - click_frame + 1.0);
        }
        if frame + to_f64(samples.len()) >= self.end_frame {
            self.finish();
        }
    }

    fn search_end(&self, index: usize) -> f64 {
        self.click_frames
            .get(index + 1)
            .copied()
            .unwrap_or(self.end_frame)
    }

    fn close_up_to(&mut self, count: usize) {
        while self.closed_count < count {
            self.events.push(Event::Closed {
                click_index: self.closed_count,
                peak: self.windows[self.closed_count].peak(),
            });
            self.closed_count += 1;
        }
    }

    fn finish(&mut self) {
        self.collecting = false;
        self.close_up_to(self.windows.len());
        self.peaks.clear();
        self.peaks.extend(self.windows.iter().map(Window::peak));
        self.events.push(Event::Done);
    }

    fn advance_click_index(&mut self, frame: f64) {
        while self.click_index < self.click_frames.len() {
            if frame < self.search_end(self.click_index) {
                return;
            }
            self.click_index += 1;
            self.close_up_to(self.click_index);
        }
    }

    fn send_level(&mut self, frame: f64, value: f64) {
        self.level_peak = self.level_peak.max(value);
        self.level_frames += 1.0;
        if self.level_frames < self.level_period {
            return;
        }
        let started = self
            .windows
            .first()
            .is_some_and(|window| frame >= window.click_frame);
        self.events.push(Event::Level {
            click_index: started.then_some(self.click_index),
            level: self.level_peak,
            quiet: self.quiet.value,
        });
        self.level_frames = 0.0;
        self.level_peak = 0.0;
    }

    fn take(&mut self, frame: f64, sample: f32) -> Step {
        if !sample.is_finite() {
            return Step::Fail;
        }
        let value = self.band_pass.filter(f64::from(sample)).abs();
        self.quiet.add(value);
        self.send_level(frame, value);
        self.advance_click_index(frame);
        let end_frame = self.end_frame;
        let Some(click) = self.windows.get_mut(self.click_index) else {
            return Step::Finish;
        };
        if frame < click.click_frame {
            return Step::Next;
        }
        if frame >= end_frame {
            return Step::Finish;
        }
        let offset = to_index(frame - click.click_frame);
        if let Some(level) = click.levels.get_mut(offset) {
            *level = to_sample(value);
        }
        click.level_sum += value;
        click.block_peak_value = click.block_peak_value.max(value);
        if value > click.peak_value {
            click.peak_offset = offset;
            click.peak_value = value;
        }
        Step::Next
    }

    fn listen(&mut self, filled: f64) {
        let fade_limit = self.fade_limit;
        let click_index = self.click_index;
        let Some(click) = self.windows.get_mut(click_index) else {
            return;
        };
        let block_peak_value = click.block_peak_value;
        click.block_peak_value = 0.0;
        if click.heard || click.judged_peak_offset == Some(click.peak_offset) {
            return;
        }
        let faded = block_peak_value <= click.peak_value * FADED_RATIO
            || filled - to_f64(click.peak_offset) >= fade_limit;
        if !faded {
            return;
        }
        click.judged_peak_offset = Some(click.peak_offset);
        let Some(peak) = click.heard_peak(filled) else {
            return;
        };
        if verdict(&peak) == Verdict::Missed {
            return;
        }
        click.heard = true;
        self.events.push(Event::Heard { click_index, peak });
    }
}
