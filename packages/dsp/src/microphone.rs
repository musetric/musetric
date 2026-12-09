use std::f64::consts::PI;

const SAMPLE_RATE: f64 = 48_000.0;
const GAIN: f32 = 17.8;
const DETECTOR_CUTOFF_HZ: f64 = 100.0;
const LIMIT: f32 = 0.891;
const LIMIT_RELEASE_SECONDS: f64 = 0.05;
const SHELF_Q: f64 = 0.707;

const COMPRESSOR: Dynamics = Dynamics {
    threshold_db: -23.0,
    ratio: 1.3,
    attack_seconds: 0.05,
    release_seconds: 1.0,
};

const LEVELER: Dynamics = Dynamics {
    threshold_db: -14.0,
    ratio: 3.0,
    attack_seconds: 0.005,
    release_seconds: 0.15,
};

#[derive(Clone, Copy)]
enum Shape {
    Peak,
    HighShelf,
}

#[derive(Clone, Copy)]
struct Band {
    shape: Shape,
    frequency: f64,
    gain_db: f64,
    q: f64,
}

const fn peak(frequency: f64, gain_db: f64, q: f64) -> Band {
    Band {
        shape: Shape::Peak,
        frequency,
        gain_db,
        q,
    }
}

const fn high_shelf(frequency: f64, gain_db: f64) -> Band {
    Band {
        shape: Shape::HighShelf,
        frequency,
        gain_db,
        q: SHELF_Q,
    }
}

const GALAXY_S24_ULTRA: &[Band] = &[
    high_shelf(7491.0, -6.7),
    peak(9473.0, -14.2, 2.64),
    peak(5966.0, -3.2, 3.0),
];

const ONEPLUS_9RT: &[Band] = &[peak(6557.0, -13.7, 2.09), peak(8116.0, -7.9, 3.0)];

const ANY_PHONE: &[Band] = &[
    high_shelf(4480.0, -6.7),
    peak(9030.0, -6.5, 2.5),
    peak(6561.0, -6.8, 2.18),
];

const CURVES: [(&str, &[Band]); 2] = [("SM-S928", GALAXY_S24_ULTRA), ("MT2111", ONEPLUS_9RT)];

fn curve_of(model: &str) -> &'static [Band] {
    CURVES
        .iter()
        .find(|(prefix, _)| model.starts_with(prefix))
        .map_or(ANY_PHONE, |(_, bands)| bands)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the coefficients are found in f64 and applied in f32"
)]
const fn to_f32(value: f64) -> f32 {
    value as f32
}

fn smoothing(seconds: f64) -> f32 {
    to_f32(libm::exp(-1.0 / (seconds * SAMPLE_RATE)))
}

struct Biquad {
    b0: f32,
    b1: f32,
    b2: f32,
    a1: f32,
    a2: f32,
    first: f32,
    second: f32,
}

impl Biquad {
    fn new([b0, b1, b2]: [f64; 3], [a0, a1, a2]: [f64; 3]) -> Self {
        Self {
            b0: to_f32(b0 / a0),
            b1: to_f32(b1 / a0),
            b2: to_f32(b2 / a0),
            a1: to_f32(a1 / a0),
            a2: to_f32(a2 / a0),
            first: 0.0,
            second: 0.0,
        }
    }

    fn of(band: &Band) -> Self {
        let amplitude = libm::pow(10.0, band.gain_db / 40.0);
        let omega = 2.0 * PI * band.frequency / SAMPLE_RATE;
        let sine = libm::sin(omega);
        let cosine = libm::cos(omega);
        match band.shape {
            Shape::Peak => {
                let alpha = sine / (2.0 * band.q);
                Self::new(
                    [
                        1.0 + alpha * amplitude,
                        -2.0 * cosine,
                        1.0 - alpha * amplitude,
                    ],
                    [
                        1.0 + alpha / amplitude,
                        -2.0 * cosine,
                        1.0 - alpha / amplitude,
                    ],
                )
            }
            Shape::HighShelf => {
                let slope = 2.0 * amplitude.sqrt() * sine / (2.0 * band.q);
                let above = amplitude + 1.0;
                let below = amplitude - 1.0;
                Self::new(
                    [
                        amplitude * (above + below * cosine + slope),
                        -2.0 * amplitude * (below + above * cosine),
                        amplitude * (above + below * cosine - slope),
                    ],
                    [
                        above - below * cosine + slope,
                        2.0 * (below - above * cosine),
                        above - below * cosine - slope,
                    ],
                )
            }
        }
    }

    fn process(&mut self, sample: f32) -> f32 {
        let output = self.b0 * sample + self.first;
        self.first = self.b1 * sample - self.a1 * output + self.second;
        self.second = self.b2 * sample - self.a2 * output;
        output
    }
}

struct Dynamics {
    threshold_db: f64,
    ratio: f64,
    attack_seconds: f64,
    release_seconds: f64,
}

struct Compressor {
    threshold: f32,
    exponent: f64,
    attack: f32,
    release: f32,
    high_pass: f32,
    input: f32,
    detector: f32,
    power: f32,
}

impl Compressor {
    fn new(dynamics: &Dynamics) -> Self {
        let exponent = to_f32((1.0 - 1.0 / dynamics.ratio) / 2.0);
        Self {
            threshold: to_f32(libm::pow(10.0, dynamics.threshold_db / 10.0)),
            exponent: f64::from(exponent),
            attack: smoothing(dynamics.attack_seconds),
            release: smoothing(dynamics.release_seconds),
            high_pass: to_f32(1.0 / (1.0 + 2.0 * PI * DETECTOR_CUTOFF_HZ / SAMPLE_RATE)),
            input: 0.0,
            detector: 0.0,
            power: 0.0,
        }
    }

    fn process(&mut self, sample: f32) -> f32 {
        self.detector = self.high_pass * (self.detector + sample - self.input);
        self.input = sample;
        let level = self.detector * self.detector;
        let smoothing = if level > self.power {
            self.attack
        } else {
            self.release
        };
        self.power = level + (self.power - level) * smoothing;
        if self.power > self.threshold {
            let excess = f64::from(self.threshold / self.power);
            sample * to_f32(libm::pow(excess, self.exponent))
        } else {
            sample
        }
    }
}

struct Limiter {
    release: f32,
    gain: f32,
}

impl Limiter {
    fn new() -> Self {
        Self {
            release: smoothing(LIMIT_RELEASE_SECONDS),
            gain: 1.0,
        }
    }

    fn process(&mut self, sample: f32) -> f32 {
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

pub struct MicrophoneCurve {
    bands: Vec<Biquad>,
}

impl MicrophoneCurve {
    #[must_use]
    pub fn new(model: &str) -> Self {
        Self {
            bands: curve_of(model).iter().map(Biquad::of).collect(),
        }
    }

    pub fn process(&mut self, sample: f32) -> f32 {
        self.bands
            .iter_mut()
            .fold(sample, |value, biquad| biquad.process(value))
    }
}

pub struct AndroidBuiltInMicrophone {
    curve: MicrophoneCurve,
    compressor: Compressor,
    leveler: Compressor,
    limiter: Limiter,
}

impl AndroidBuiltInMicrophone {
    #[must_use]
    pub fn new(model: &str) -> Self {
        Self {
            curve: MicrophoneCurve::new(model),
            compressor: Compressor::new(&COMPRESSOR),
            leveler: Compressor::new(&LEVELER),
            limiter: Limiter::new(),
        }
    }

    pub fn process(&mut self, samples: &mut [f32]) {
        for sample in samples {
            let compressed = self.compressor.process(self.curve.process(*sample) * GAIN);
            *sample = self.limiter.process(self.leveler.process(compressed));
        }
    }
}
