use std::f64::consts::TAU;

use crate::BoxedError;

const SAMPLE_RATE: f64 = 48_000.0;
const WAYS: usize = 8;
const SPREADS: usize = 3;
const EVEN: f32 = 0.353_553_39;
const RISE: f32 = 1.0 / 480.0;
const FALL: f32 = 1.0 / 12_000.0;
const QUIETEST: f32 = 1e-20;

pub type Ears = [f32; 2];

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Kind {
    #[default]
    Room,
    Plate,
    Hall,
}

impl Kind {
    pub const ALL: [Self; 3] = [Self::Room, Self::Plate, Self::Hall];

    #[must_use]
    pub const fn loudest_wet(self) -> f32 {
        match self {
            Self::Room => 2.0,
            Self::Plate | Self::Hall => 3.0,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Level(f32);

impl Level {
    const fn value(self) -> f32 {
        self.0
    }

    pub fn new(value: f32) -> Result<Self, BoxedError> {
        if (0.0..=1.0).contains(&value) {
            Ok(Self(value))
        } else {
            Err(format!("a level of {value} is outside 0 to 1").into())
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Choice {
    pub kind: Kind,
    pub level: Level,
}

struct Spread {
    delays: [usize; WAYS],
    flips: [f32; WAYS],
}

struct Character {
    high_pass: f64,
    low_pass: f64,
    predelay: usize,
    low_seconds: f64,
    high_seconds: f64,
    high_from: f64,
    swing: f32,
    swing_hertz: f64,
    early: f32,
    level: f32,
    spreads: [Spread; SPREADS],
    lines: [usize; WAYS],
}

const ROOM: Character = Character {
    high_pass: 200.0,
    low_pass: 9_000.0,
    predelay: 192,
    low_seconds: 0.5,
    high_seconds: 0.28,
    high_from: 6_000.0,
    swing: 6.0,
    swing_hertz: 0.7,
    early: 0.5936,
    level: 0.81,
    spreads: [
        Spread {
            delays: [313, 199, 97, 59, 241, 29, 137, 293],
            flips: [-1.0, 1.0, 1.0, -1.0, -1.0, -1.0, -1.0, 1.0],
        },
        Spread {
            delays: [563, 419, 211, 487, 149, 17, 307, 331],
            flips: [1.0, 1.0, 1.0, 1.0, -1.0, 1.0, -1.0, 1.0],
        },
        Spread {
            delays: [877, 1_069, 587, 167, 41, 769, 373, 503],
            flips: [-1.0, 1.0, -1.0, -1.0, -1.0, -1.0, -1.0, -1.0],
        },
    ],
    lines: [733, 1_049, 1_327, 1_789, 2_267, 2_731, 3_943, 5_167],
};

const PLATE: Character = Character {
    high_pass: 250.0,
    low_pass: 10_000.0,
    predelay: 960,
    low_seconds: 1.2,
    high_seconds: 0.6,
    high_from: 6_000.0,
    swing: 5.0,
    swing_hertz: 0.6,
    early: 0.4595,
    level: 0.645,
    spreads: [
        Spread {
            delays: [17, 149, 211, 103, 223, 67, 157, 53],
            flips: [-1.0, -1.0, 1.0, -1.0, -1.0, -1.0, 1.0, 1.0],
        },
        Spread {
            delays: [421, 11, 257, 199, 317, 337, 137, 67],
            flips: [1.0, -1.0, 1.0, -1.0, 1.0, -1.0, -1.0, 1.0],
        },
        Spread {
            delays: [683, 761, 541, 191, 367, 239, 89, 431],
            flips: [1.0, 1.0, -1.0, 1.0, -1.0, 1.0, 1.0, 1.0],
        },
    ],
    lines: [751, 1_009, 1_481, 1_973, 2_999, 3_581, 4_817, 6_869],
};

const HALL: Character = Character {
    high_pass: 250.0,
    low_pass: 6_500.0,
    predelay: 1_680,
    low_seconds: 1.8,
    high_seconds: 0.8,
    high_from: 5_000.0,
    swing: 5.0,
    swing_hertz: 0.45,
    early: 0.5917,
    level: 0.67,
    spreads: [
        Spread {
            delays: [563, 443, 137, 269, 191, 67, 347, 491],
            flips: [-1.0, 1.0, 1.0, -1.0, -1.0, 1.0, -1.0, -1.0],
        },
        Spread {
            delays: [1_129, 613, 127, 929, 463, 257, 1_319, 751],
            flips: [-1.0, 1.0, 1.0, -1.0, 1.0, 1.0, -1.0, -1.0],
        },
        Spread {
            delays: [479, 1_531, 1_061, 61, 1_777, 719, 1_361, 2_203],
            flips: [1.0, 1.0, -1.0, 1.0, -1.0, 1.0, -1.0, -1.0],
        },
    ],
    lines: [1_523, 1_801, 2_203, 2_999, 3_433, 4_441, 5_087, 6_481],
};

#[derive(Clone, Debug)]
struct Delay {
    samples: Vec<f32>,
    at: usize,
}

impl Delay {
    fn new(longest: usize) -> Self {
        Self {
            samples: vec![0.0; (longest + 4).next_power_of_two()],
            at: 0,
        }
    }

    fn push(&mut self, sample: f32) {
        let mask = self.samples.len() - 1;
        self.samples[self.at & mask] = settle(sample);
        self.at = self.at.wrapping_add(1);
    }

    fn read(&self, back: usize) -> f32 {
        let mask = self.samples.len() - 1;
        self.samples[self.at.wrapping_sub(back) & mask]
    }

    fn read_between(&self, back: f32) -> f32 {
        let whole = libm::floorf(back);
        let near = self.read(to_usize(whole));
        let far = self.read(to_usize(whole) + 1);
        near + (back - whole) * (far - near)
    }
}

#[derive(Clone, Debug)]
struct Biquad {
    input: [f32; 3],
    output: [f32; 2],
    held: [f32; 2],
}

impl Biquad {
    fn new(corner: f64, high: bool) -> Self {
        let turn = TAU * corner / SAMPLE_RATE;
        let cos = libm::cos(turn);
        let alpha = libm::sin(turn) / std::f64::consts::SQRT_2;
        let scale = 1.0 + alpha;
        let side = if high { 1.0 + cos } else { 1.0 - cos } / 2.0 / scale;
        let middle = if high { -2.0 * side } else { 2.0 * side };
        Self {
            input: [side, middle, side].map(to_f32),
            output: [-2.0 * cos / scale, (1.0 - alpha) / scale].map(to_f32),
            held: [0.0; 2],
        }
    }

    fn pass(&mut self, sample: f32) -> f32 {
        let passed = self.input[0] * sample + self.held[0];
        self.held = [
            settle(self.input[1] * sample - self.output[0] * passed + self.held[1]),
            settle(self.input[2] * sample - self.output[1] * passed),
        ];
        passed
    }
}

#[derive(Clone, Debug)]
struct Wave {
    turn: [f64; 2],
    now: [f64; 2],
}

impl Wave {
    fn new(hertz: f64, phase: f64) -> Self {
        let angle = TAU * hertz / SAMPLE_RATE;
        Self {
            turn: [libm::cos(angle), libm::sin(angle)],
            now: [libm::cos(phase), libm::sin(phase)],
        }
    }

    fn next(&mut self) -> f32 {
        let [cos, sin] = self.now;
        self.now = [
            cos * self.turn[0] - sin * self.turn[1],
            sin * self.turn[0] + cos * self.turn[1],
        ];
        to_f32(self.now[1])
    }
}

#[derive(Clone, Debug)]
struct Line {
    delay: Delay,
    length: f32,
    gain: f32,
    pole: f32,
    damped: f32,
    wave: Wave,
}

impl Line {
    fn new(character: &Character, index: usize) -> Self {
        let length = character.lines[index];
        let order = index_f64(index);
        let fall =
            |seconds: f64| libm::pow(10.0, -3.0 * index_f64(length) / (seconds * SAMPLE_RATE));
        let gain = fall(character.low_seconds);
        let ratio = (fall(character.high_seconds) / gain) * (fall(character.high_seconds) / gain);
        let cos = libm::cos(TAU * character.high_from / SAMPLE_RATE);
        let edge = ratio - 1.0;
        let middle = 2.0 - 2.0 * ratio * cos;
        let pole = (middle - libm::sqrt(middle * middle - 4.0 * edge * edge)) / (-2.0 * edge);
        Self {
            delay: Delay::new(length + to_usize(character.swing) + 2),
            length: to_f32(index_f64(length)),
            gain: to_f32(gain),
            pole: to_f32(pole),
            damped: 0.0,
            wave: Wave::new(
                character.swing_hertz * (1.0 + 0.11 * order),
                order * TAU / 8.0,
            ),
        }
    }

    fn leave(&mut self, swing: f32) -> f32 {
        let back = self.length + swing * self.wave.next();
        let moved = self.delay.read_between(back);
        self.damped = settle(moved * (1.0 - self.pole) + self.damped * self.pole);
        self.damped * self.gain
    }
}

struct Space {
    character: &'static Character,
    high_pass: Biquad,
    low_pass: Biquad,
    before: Delay,
    spreads: [[Delay; WAYS]; SPREADS],
    lines: [Line; WAYS],
}

impl Space {
    fn new(character: &'static Character) -> Self {
        Self {
            character,
            high_pass: Biquad::new(character.high_pass, true),
            low_pass: Biquad::new(character.low_pass, false),
            before: Delay::new(character.predelay + 1),
            spreads: std::array::from_fn(|step| {
                character.spreads[step]
                    .delays
                    .map(|length| Delay::new(length + 1))
            }),
            lines: std::array::from_fn(|index| Line::new(character, index)),
        }
    }

    fn wet(&mut self, input: f32) -> Ears {
        let character = self.character;
        self.before
            .push(self.low_pass.pass(self.high_pass.pass(input)));
        let mut spread = [self.before.read(character.predelay) * EVEN; WAYS];
        for (held, step) in self.spreads.iter_mut().zip(&character.spreads) {
            for (index, delay) in held.iter_mut().enumerate() {
                delay.push(spread[index]);
                spread[index] = step.flips[index] * delay.read(step.delays[index] + 1);
            }
            hadamard(&mut spread);
        }
        let mut mixed = self
            .lines
            .each_mut()
            .map(|line| line.leave(character.swing));
        let ears = [0, 1].map(|ear| {
            let late = mixed[ear] - mixed[ear + 2] + mixed[ear + 4] - mixed[ear + 6];
            let early = spread[ear] - spread[ear + 2] + spread[ear + 4] - spread[ear + 6];
            character.level * (character.early * early + late)
        });
        hadamard(&mut mixed);
        for (index, line) in self.lines.iter_mut().enumerate() {
            line.delay.push(mixed[index] + spread[index]);
        }
        ears
    }

    fn clear(&mut self) {
        self.high_pass.held = [0.0; 2];
        self.low_pass.held = [0.0; 2];
        self.before.samples.fill(0.0);
        for delay in self.spreads.iter_mut().flatten() {
            delay.samples.fill(0.0);
        }
        for line in &mut self.lines {
            line.delay.samples.fill(0.0);
            line.damped = 0.0;
        }
    }
}

struct Slot {
    kind: Kind,
    space: Space,
    share: f32,
}

impl Slot {
    fn add(&mut self, dry: &[f32], wet: &mut [Ears], chosen: bool) {
        if !chosen && self.share <= 0.0 {
            return;
        }
        for (sample, ears) in dry.iter().zip(wet) {
            self.share = if chosen {
                (self.share + RISE).min(1.0)
            } else {
                (self.share - FALL).max(0.0)
            };
            let input = if sample.is_finite() { *sample } else { 0.0 };
            let found = self.space.wet(input * self.share);
            for (ear, sound) in ears.iter_mut().zip(found) {
                *ear += self.share * sound;
            }
        }
        if self.share <= 0.0 {
            self.space.clear();
        }
    }
}

pub struct Reverb {
    slots: [Slot; 3],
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
            slots: Kind::ALL.map(|kind| Slot {
                kind,
                space: Space::new(match kind {
                    Kind::Room => &ROOM,
                    Kind::Plate => &PLATE,
                    Kind::Hall => &HALL,
                }),
                share: 0.0,
            }),
            level: 0.0,
        }
    }

    pub fn process(&mut self, dry: &[f32], wet: &mut [Ears], choice: Choice) {
        if dry.is_empty() {
            return;
        }
        wet.fill([0.0; 2]);
        for slot in &mut self.slots {
            slot.add(dry, wet, slot.kind == choice.kind);
        }
        let target = choice.level.value();
        let step = (target - self.level) / to_f32(index_f64(wet.len()));
        let mut gain = self.level;
        for ears in wet {
            gain += step;
            *ears = ears.map(|ear| if gain > 0.0 { ear * gain } else { 0.0 });
        }
        self.level = target;
    }
}

fn hadamard(ways: &mut [f32; WAYS]) {
    for size in [1, 2, 4] {
        for index in (0..WAYS).filter(|index| index & size == 0) {
            let (near, far) = (ways[index], ways[index + size]);
            ways[index] = near + far;
            ways[index + size] = near - far;
        }
    }
    for way in ways {
        *way *= EVEN;
    }
}

fn settle(sample: f32) -> f32 {
    if sample.abs() < QUIETEST { 0.0 } else { sample }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a gain fits a single float"
)]
const fn to_f32(value: f64) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a delay and a call are far below 2^52 samples"
)]
const fn index_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a delay is a few thousand samples and never negative"
)]
const fn to_usize(value: f32) -> usize {
    value as usize
}
