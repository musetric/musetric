use crate::render::CHANNELS;

pub const LIMIT: f32 = 0.891;
pub const OUTPUT_LIMIT: f32 = 0.966;
const RELEASE_SECONDS: f64 = 0.05;
const RELEASED_GAIN: f32 = 0.9999;

pub struct Limiter {
    limit: f32,
    release: f32,
    gain: f32,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a smoothing factor between 0 and 1 is applied in f32"
)]
fn release_of(sample_rate: u32) -> f32 {
    libm::exp(-1.0 / (RELEASE_SECONDS * f64::from(sample_rate))) as f32
}

impl Limiter {
    #[must_use]
    pub fn new(sample_rate: u32, limit: f32) -> Self {
        Self {
            limit,
            release: release_of(sample_rate),
            gain: 1.0,
        }
    }

    pub const fn reset(&mut self) {
        self.gain = 1.0;
    }

    pub fn process(&mut self, sample: f32) -> f32 {
        sample * self.follow(sample.abs())
    }

    fn follow(&mut self, peak: f32) -> f32 {
        let target = if peak > self.limit {
            self.limit / peak
        } else {
            1.0
        };
        self.gain = if target < self.gain {
            target
        } else {
            target + (self.gain - target) * self.release
        };
        self.gain
    }
}

pub struct OutputLimiter {
    limiter: Limiter,
    enabled: bool,
}

impl OutputLimiter {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        Self {
            limiter: Limiter::new(sample_rate, OUTPUT_LIMIT),
            enabled: false,
        }
    }

    pub const fn enable(&mut self, enabled: bool) {
        self.enabled = enabled;
    }

    pub fn apply(&mut self, output: &mut [f32]) {
        if !self.enabled && self.limiter.gain >= RELEASED_GAIN {
            self.limiter.reset();
            return;
        }
        let (first, second) = output.split_at_mut(output.len() / CHANNELS);
        for (left, right) in first.iter_mut().zip(second) {
            let peak = if self.enabled {
                left.abs().max(right.abs())
            } else {
                0.0
            };
            let gain = self.limiter.follow(peak);
            *left *= gain;
            *right *= gain;
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::{OUTPUT_LIMIT, OutputLimiter};

    const FRAMES: usize = 128;
    const LEFT: f32 = 1.4;
    const RIGHT: f32 = -0.7;

    fn quantum() -> Vec<f32> {
        let mut output = vec![LEFT; FRAMES];
        output.resize(2 * FRAMES, RIGHT);
        output
    }

    #[test]
    fn leaves_the_song_bit_for_bit_until_a_track_is_raised() {
        let mut output = quantum();
        OutputLimiter::new(48_000).apply(&mut output);
        assert_eq!(output, quantum());
    }

    #[test]
    fn holds_both_channels_of_a_raised_track_down_together() {
        let mut limiter = OutputLimiter::new(48_000);
        limiter.enable(true);
        let mut output = quantum();
        limiter.apply(&mut output);
        let (first, second) = output.split_at(FRAMES);
        for (left, right) in first.iter().zip(second) {
            assert!((left - OUTPUT_LIMIT).abs() < 1e-6, "{left}");
            assert!(
                (right - OUTPUT_LIMIT * RIGHT / LEFT).abs() < 1e-6,
                "{right}"
            );
        }
    }

    #[test]
    fn gives_the_song_back_bit_for_bit_after_the_track_comes_down() {
        let mut limiter = OutputLimiter::new(48_000);
        limiter.enable(true);
        limiter.apply(&mut quantum());
        limiter.enable(false);
        let mut releasing = quantum();
        limiter.apply(&mut releasing);
        let first = releasing[0];
        assert!((first - OUTPUT_LIMIT).abs() < 1e-3, "{first}");
        for _ in 0..200 {
            limiter.apply(&mut quantum());
        }
        let mut released = quantum();
        limiter.apply(&mut released);
        assert_eq!(released, quantum());
    }
}
