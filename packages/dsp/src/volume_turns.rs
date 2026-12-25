const TURNS: usize = 16;
const RAMP_FRAMES: u64 = 192;

#[derive(Clone, Copy)]
struct Turn {
    at: u64,
    gain: f32,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a ramp is 192 frames, far below 2^24"
)]
fn ramp(from: f32, to: f32, into: u64) -> f32 {
    if into >= RAMP_FRAMES {
        return to;
    }
    from + (to - from) * (into as f32 / RAMP_FRAMES as f32)
}

pub(crate) struct VolumeTurns {
    before: f32,
    turns: [Turn; TURNS],
    count: usize,
}

impl VolumeTurns {
    pub(crate) const fn new() -> Self {
        Self {
            before: 1.0,
            turns: [Turn { at: 0, gain: 1.0 }; TURNS],
            count: 0,
        }
    }

    pub(crate) const fn set(&mut self, gain: f32) {
        self.before = gain;
        self.count = 0;
    }

    pub(crate) fn last(&self) -> f32 {
        self.turns[..self.count]
            .last()
            .map_or(self.before, |turn| turn.gain)
    }

    pub(crate) fn turn_from(&mut self, at: u64, gain: f32) {
        if self.last().to_bits() != gain.to_bits() {
            self.turn(at, gain);
        }
    }

    pub(crate) fn pass(&mut self, from: u64, to: u64) -> (f32, f32) {
        let passed = (self.gain(from), self.gain(to));
        if self.turns[..self.count]
            .last()
            .is_some_and(|turn| to >= turn.at + RAMP_FRAMES)
        {
            self.set(self.last());
        }
        passed
    }

    pub(crate) fn turn(&mut self, at: u64, gain: f32) {
        while self.count > 0 && self.turns[self.count - 1].at >= at {
            self.count -= 1;
        }
        if self.count == TURNS {
            self.before = self.turns[0].gain;
            self.turns.copy_within(1.., 0);
            self.count -= 1;
        }
        self.turns[self.count] = Turn { at, gain };
        self.count += 1;
    }

    pub(crate) fn gain(&self, frame: u64) -> f32 {
        let mut from = self.before;
        let mut since: Option<Turn> = None;
        for turn in &self.turns[..self.count] {
            if frame < turn.at {
                break;
            }
            if let Some(last) = since {
                from = ramp(from, last.gain, turn.at - last.at);
            }
            since = Some(*turn);
        }
        since.map_or(from, |last| ramp(from, last.gain, frame - last.at))
    }
}

#[cfg(test)]
mod tests {
    use super::{RAMP_FRAMES, TURNS, VolumeTurns};

    #[test]
    fn holds_each_turn_from_its_frame_after_a_short_ramp() {
        let mut volume = VolumeTurns::new();
        volume.turn(1_000, 0.5);

        assert!((volume.gain(999) - 1.0).abs() < f32::EPSILON);
        assert!((volume.gain(1_000 + RAMP_FRAMES / 2) - 0.75).abs() < 1e-6);
        assert!((volume.gain(1_000 + RAMP_FRAMES) - 0.5).abs() < f32::EPSILON);
        assert!((volume.gain(100_000) - 0.5).abs() < f32::EPSILON);
    }

    #[test]
    fn starts_a_turn_from_where_the_last_ramp_had_come() {
        let mut volume = VolumeTurns::new();
        volume.turn(1_000, 0.0);
        volume.turn(1_000 + RAMP_FRAMES / 2, 1.0);

        assert!((volume.gain(1_000 + RAMP_FRAMES / 2) - 0.5).abs() < 1e-6);
        assert!((volume.gain(1_000 + RAMP_FRAMES * 3 / 2) - 1.0).abs() < f32::EPSILON);
    }

    #[test]
    fn mutes_without_losing_the_turns_around_it() {
        let mut volume = VolumeTurns::new();
        volume.turn(1_000, 0.0);
        volume.turn(5_000, 0.25);

        assert!(volume.gain(3_000).abs() < f32::EPSILON);
        assert!((volume.gain(6_000) - 0.25).abs() < f32::EPSILON);
    }

    #[test]
    fn lets_a_later_word_about_the_same_frames_win() {
        let mut volume = VolumeTurns::new();
        volume.turn(5_000, 0.25);
        volume.turn(4_000, 0.5);

        assert!((volume.gain(10_000) - 0.5).abs() < f32::EPSILON);
    }

    #[test]
    fn folds_the_oldest_turn_into_the_start_once_the_turns_are_full() {
        let mut volume = VolumeTurns::new();
        let frames = 1_000..;
        for (index, at) in frames.step_by(1_000).take(TURNS + 1).enumerate() {
            volume.turn(at, 0.1 * f32::from(u8::try_from(index + 1).unwrap_or(0)));
        }

        assert!((volume.gain(0) - 0.1).abs() < 1e-6);
        assert!((volume.gain(1_000_000) - 1.7).abs() < 1e-5);
    }
}
