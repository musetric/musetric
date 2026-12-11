use crate::BoxedError;

const SAMPLE_RATE: f32 = 48_000.0;
const LINES: [usize; 4] = [1_123, 1_361, 1_597, 1_873];
const DIFFUSERS: [usize; 2] = [245, 371];
const DIFFUSION: f32 = 0.5;
const RING_SECONDS: f32 = 0.45;
const DAMPING: f32 = 0.25;
const WET: f32 = 0.28;
pub const LOUDEST_WET: f32 = 2.0;
const QUIETEST: f32 = 1e-20;

#[derive(Clone, Debug)]
struct Delay {
    samples: Vec<f32>,
    at: usize,
}

impl Delay {
    fn new(length: usize) -> Self {
        Self {
            samples: vec![0.0; length],
            at: 0,
        }
    }

    fn oldest(&self) -> f32 {
        self.samples[self.at]
    }

    fn push(&mut self, sample: f32) {
        self.samples[self.at] = settle(sample);
        self.at = (self.at + 1) % self.samples.len();
    }
}

#[derive(Clone, Debug)]
struct Diffuser {
    delay: Delay,
}

impl Diffuser {
    fn pass(&mut self, input: f32) -> f32 {
        let delayed = self.delay.oldest();
        let fed = input + DIFFUSION * delayed;
        self.delay.push(fed);
        delayed - DIFFUSION * fed
    }
}

#[derive(Clone, Debug)]
struct Line {
    delay: Delay,
    gain: f32,
    damped: f32,
}

impl Line {
    fn new(length: usize) -> Self {
        Self {
            delay: Delay::new(length),
            gain: libm::powf(10.0, -3.0 * to_f32(length) / (RING_SECONDS * SAMPLE_RATE)),
            damped: 0.0,
        }
    }

    fn leave(&mut self) -> f32 {
        self.damped = settle(self.delay.oldest() * (1.0 - DAMPING) + self.damped * DAMPING);
        self.damped * self.gain
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Level(f32);

impl Level {
    pub fn new(value: f32) -> Result<Self, BoxedError> {
        if (0.0..=1.0).contains(&value) {
            Ok(Self(value))
        } else {
            Err(format!("a level of {value} is outside 0 to 1").into())
        }
    }
}

#[derive(Clone, Debug)]
pub struct Reverb {
    diffusers: [Diffuser; 2],
    lines: [Line; 4],
    level: f32,
}

impl Default for Reverb {
    fn default() -> Self {
        Self::new()
    }
}

impl Reverb {
    #[must_use]
    pub fn new() -> Self {
        Self {
            diffusers: DIFFUSERS.map(|length| Diffuser {
                delay: Delay::new(length),
            }),
            lines: LINES.map(Line::new),
            level: 0.0,
        }
    }

    pub fn process(&mut self, samples: &mut [f32], level: Level) {
        if samples.is_empty() {
            return;
        }
        let Level(target) = level;
        let step = (target - self.level) / to_f32(samples.len());
        let mut gain = self.level;
        for sample in samples.iter_mut() {
            let dry = if sample.is_finite() { *sample } else { 0.0 };
            let wet = self.tick(dry);
            gain += step;
            if gain > 0.0 {
                *sample += gain * WET * wet;
            }
        }
        self.level = target;
    }

    fn tick(&mut self, input: f32) -> f32 {
        let diffused = self
            .diffusers
            .iter_mut()
            .fold(input, |sample, diffuser| diffuser.pass(sample));
        let left = self.lines.each_mut().map(Line::leave);
        let sum: f32 = left.iter().sum();
        let mix = sum * 0.5;
        for (line, out) in self.lines.iter_mut().zip(left) {
            line.delay.push(diffused + out - mix);
        }
        sum
    }
}

fn settle(sample: f32) -> f32 {
    if sample.abs() < QUIETEST { 0.0 } else { sample }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a delay and a call are far below 2^24 samples"
)]
const fn to_f32(value: usize) -> f32 {
    value as f32
}
