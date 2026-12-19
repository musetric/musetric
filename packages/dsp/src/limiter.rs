pub const LIMIT: f32 = 0.891;
const RELEASE_SECONDS: f64 = 0.05;

pub struct Limiter {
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
    pub fn new(sample_rate: u32) -> Self {
        Self {
            release: release_of(sample_rate),
            gain: 1.0,
        }
    }

    pub const fn reset(&mut self) {
        self.gain = 1.0;
    }

    pub fn process(&mut self, sample: f32) -> f32 {
        let peak = sample.abs();
        let target = if peak > LIMIT { LIMIT / peak } else { 1.0 };
        self.gain = if target < self.gain {
            target
        } else {
            target + (self.gain - target) * self.release
        };
        sample * self.gain
    }
}
