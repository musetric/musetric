use std::collections::VecDeque;

use crate::output::Busy;

#[derive(Default)]
pub(crate) struct Unheard {
    stretches: VecDeque<[f64; 2]>,
    followed: f64,
    heard: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Placed {
    pub(crate) frame: f64,
    pub(crate) told: Option<f64>,
    pub(crate) stood: Option<f64>,
}

impl Unheard {
    #[expect(
        clippy::float_cmp,
        reason = "the output counts whole frames exactly within the f64 mantissa"
    )]
    pub(crate) fn follow(&mut self, busy: Busy) {
        let fresh = busy.frames - self.followed;
        if fresh > 0.0 {
            self.followed = busy.frames;
            let start = busy.end - fresh;
            if let Some(last) = self.stretches.back_mut()
                && last[1] == start
            {
                last[1] = busy.end;
            } else {
                self.stretches.push_back([start, busy.end]);
            }
        }
    }

    pub(crate) fn place(&self, frame: f64, stand: Option<f64>) -> Placed {
        let next = self.stretches.iter().find(|[_, end]| *end > frame);
        let silence = next.map(|[start, _]| *start);
        let silent = silence.map(|start| self.played_by(start));
        let reached = silence.filter(|start| *start <= frame).and(silent);
        let stood = stand.map(|heard| self.played_by(heard));
        Placed {
            frame: self.played_by(frame),
            told: earliest(stood, silent),
            stood: earliest(stood, reached),
        }
    }

    pub(crate) fn forget_until(&mut self, frame: f64) {
        while let Some([start, end]) = self.stretches.front().copied()
            && end <= frame
        {
            self.heard += end - start;
            self.stretches.pop_front();
        }
    }

    fn played_by(&self, frame: f64) -> f64 {
        let stretches = self.stretches.iter();
        let silent = stretches.map(|[start, end]| (frame - start).clamp(0.0, end - start));
        frame - self.heard - silent.sum::<f64>()
    }
}

fn earliest(one: Option<f64>, other: Option<f64>) -> Option<f64> {
    [one, other].into_iter().flatten().reduce(f64::min)
}

#[cfg(test)]
mod tests {
    use super::{Placed, Unheard};
    use crate::output::Busy;

    fn silent_from_96_to_288() -> Unheard {
        let mut unheard = Unheard::default();
        unheard.follow(Busy {
            frames: 192.0,
            end: 288.0,
        });
        unheard
    }

    fn placed(frame: f64, told: Option<f64>, stood: Option<f64>) -> Placed {
        Placed { frame, told, stood }
    }

    #[test]
    fn counts_a_silence_off_the_place_heard_only_as_it_sounds() {
        let unheard = silent_from_96_to_288();
        let found = [0.0, 96.0, 192.0, 288.0, 384.0].map(|frame| unheard.place(frame, None));
        let silent = Some(96.0);
        let expected = [
            placed(0.0, silent, None),
            placed(96.0, silent, silent),
            placed(96.0, silent, silent),
            placed(96.0, None, None),
            placed(192.0, None, None),
        ];
        assert_eq!(found, expected);
    }

    #[test]
    fn tells_the_stand_of_the_output_before_a_silence_and_after_one() {
        let unheard = silent_from_96_to_288();
        let stood = Some(48.0);
        assert_eq!(unheard.place(80.0, Some(48.0)), placed(80.0, stood, stood));
        assert_eq!(
            unheard.place(320.0, Some(300.0)),
            placed(128.0, Some(108.0), Some(108.0))
        );
    }

    #[test]
    fn keeps_what_it_forgot_of_a_silence_once_heard() {
        let mut unheard = silent_from_96_to_288();
        unheard.forget_until(384.0);
        assert_eq!(unheard.place(384.0, None), placed(192.0, None, None));
        unheard.follow(Busy {
            frames: 288.0,
            end: 480.0,
        });
        let silent = Some(192.0);
        assert_eq!(unheard.place(384.0, None), placed(192.0, silent, silent));
        assert_eq!(unheard.place(480.0, None), placed(192.0, None, None));
    }
}
