use super::STEM_COUNT;
use crate::{mix::amplify, volume_turns::VolumeTurns};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gain {
    pub from: f32,
    pub to: f32,
}

impl Gain {
    #[must_use]
    pub const fn steady(gain: f32) -> Self {
        Self {
            from: gain,
            to: gain,
        }
    }

    #[must_use]
    pub const fn moves(self) -> bool {
        self.from.to_bits() != self.to.to_bits()
    }

    pub fn apply(self, samples: &mut [f32]) {
        let Self { from, to } = self;
        if !self.moves() {
            amplify(samples, to);
            return;
        }
        #[expect(
            clippy::cast_precision_loss,
            reason = "a quantum is far below the f32 mantissa"
        )]
        let step = 1.0 / samples.len() as f32;
        let mut left = 1.0;
        for sample in samples {
            *sample *= (from - to).mul_add(left, to);
            left -= step;
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct StemGains {
    pub(super) from: [f32; STEM_COUNT],
    pub(super) to: [f32; STEM_COUNT],
}

impl StemGains {
    pub(super) fn moves(&self) -> bool {
        self.from.map(f32::to_bits) != self.to.map(f32::to_bits)
    }
}

pub(super) struct Volumes {
    stems: [VolumeTurns; STEM_COUNT],
    recording: VolumeTurns,
    passed: u64,
}

impl Volumes {
    pub(super) const fn new() -> Self {
        Self {
            stems: [const { VolumeTurns::new() }; STEM_COUNT],
            recording: VolumeTurns::new(),
            passed: 0,
        }
    }

    pub(super) fn set_stems(&mut self, volumes: [f32; STEM_COUNT]) {
        for (stem, volume) in self.stems.iter_mut().zip(volumes) {
            stem.set(volume);
        }
    }

    pub(super) fn turn_stems(&mut self, volumes: [f32; STEM_COUNT]) {
        for (stem, volume) in self.stems.iter_mut().zip(volumes) {
            stem.turn_from(self.passed, volume);
        }
    }

    pub(super) const fn set_recording(&mut self, volume: f32) {
        self.recording.set(volume);
    }

    pub(super) fn turn_recording(&mut self, volume: f32) {
        self.recording.turn_from(self.passed, volume);
    }

    pub(super) fn settle(&mut self) {
        for turns in self.stems.iter_mut().chain([&mut self.recording]) {
            turns.set(turns.last());
        }
    }

    pub(super) fn chosen(&self) -> StemGains {
        let last = self.stems.each_ref().map(VolumeTurns::last);
        StemGains {
            from: last,
            to: last,
        }
    }

    pub(super) fn pass(&mut self, frames: usize) -> (StemGains, Gain) {
        let from = self.passed;
        let to = from + frames as u64;
        self.passed = to;
        let stems = self.stems.each_mut().map(|turns| turns.pass(from, to));
        let gains = StemGains {
            from: stems.map(|(start, _)| start),
            to: stems.map(|(_, end)| end),
        };
        let (start, end) = self.recording.pass(from, to);
        (
            gains,
            Gain {
                from: start,
                to: end,
            },
        )
    }
}
