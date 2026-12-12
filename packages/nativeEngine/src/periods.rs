use crate::output::{Position, SAMPLE_RATE};

const START_FRAMES: u32 = 256;
const READINGS: usize = 8;
const LEAD_STEPS: i64 = 4;
const CALM_FRAMES: u32 = SAMPLE_RATE;
const NANOS_PER_SECOND: i128 = 1_000_000_000;
const DURATIONS_PER_SECOND: i128 = 10_000_000;

fn scaled(value: i128, to: i128, from: i128) -> Option<i64> {
    i64::try_from((value * to).checked_div(from)?).ok()
}

pub(crate) fn nanos_of(frames: i64) -> i64 {
    scaled(frames.into(), NANOS_PER_SECOND, SAMPLE_RATE.into()).unwrap_or(i64::MAX)
}

pub(crate) fn frames_in(nanos: i64) -> i64 {
    scaled(nanos.into(), SAMPLE_RATE.into(), NANOS_PER_SECOND).unwrap_or(0)
}

pub(crate) fn frames_of(ticks: u64, ticks_per_second: u64) -> Option<i64> {
    scaled(ticks.into(), SAMPLE_RATE.into(), ticks_per_second.into())
}

pub(crate) fn period_of(duration: i64) -> Option<u32> {
    let rounded = i128::from(duration) * i128::from(SAMPLE_RATE) + DURATIONS_PER_SECOND / 2;
    u32::try_from(rounded / DURATIONS_PER_SECOND).ok()
}

pub(crate) fn kept_frames(period: u32, buffer: u32) -> Option<u32> {
    let held = buffer.checked_div(period)?;
    (held > 0).then(|| START_FRAMES.div_ceil(period).min(held) * period)
}

#[derive(Default)]
pub(crate) struct Gaps {
    readings: usize,
    least_nanos: i64,
    before_nanos: Option<i64>,
}

impl Gaps {
    pub(crate) fn follow(&mut self, position: &Position, period_nanos: i64) -> bool {
        let lag = position.nanos - nanos_of(position.frame);
        self.least_nanos = if self.readings == 0 {
            lag
        } else {
            self.least_nanos.min(lag)
        };
        self.readings += 1;
        if self.readings < READINGS {
            return false;
        }
        self.readings = 0;
        self.before_nanos
            .replace(self.least_nanos)
            .is_some_and(|before| self.least_nanos - before > period_nanos / 2)
    }
}

#[derive(Default)]
pub(crate) struct Lead {
    readings: [i64; READINGS],
    count: usize,
    first: Option<i64>,
    last: i64,
}

impl Lead {
    pub(crate) fn follow(&mut self, frames: i64, period: u32) -> bool {
        self.readings[self.count] = frames;
        self.count += 1;
        if self.count < READINGS {
            return false;
        }
        self.count = 0;
        self.readings.sort_unstable();
        let found = self.readings[READINGS / 2];
        if self.first.is_none() {
            self.first = Some(found);
            self.last = found;
        }
        let has_moved = (found - self.last).abs() > i64::from(period) / LEAD_STEPS;
        if has_moved {
            self.last = found;
        }
        has_moved
    }

    pub(crate) fn excess(&self) -> i64 {
        self.first.map_or(0, |first| self.last - first)
    }
}

#[derive(Default)]
pub(crate) struct Calm {
    broken: bool,
    silent_frames: u32,
}

impl Calm {
    pub(crate) const fn at_opening() -> Self {
        Self {
            broken: true,
            silent_frames: 0,
        }
    }

    pub(crate) const fn hear(&mut self, frames: u32, is_silent: bool) {
        self.silent_frames = if is_silent {
            self.silent_frames.saturating_add(frames)
        } else {
            0
        };
    }

    pub(crate) const fn break_off(&mut self) {
        self.broken = true;
        self.silent_frames = 0;
    }

    pub(crate) const fn heals(&self) -> bool {
        self.broken && self.silent_frames >= CALM_FRAMES
    }
}

#[cfg(test)]
mod tests {
    use super::{Calm, Gaps, Lead, frames_in, frames_of, kept_frames, nanos_of, period_of};
    use crate::output::Position;

    const PERIOD: i64 = 512;
    const WEEK_FRAMES: i64 = 7 * 24 * 3_600 * 48_000;
    const JITTER_NANOS: [i64; 5] = [0, 550_000, -300_000, 200_000, -550_000];

    fn gaps_of(from: i64, lost_frames: i64) -> usize {
        let mut gaps = Gaps::default();
        (0..200)
            .zip(JITTER_NANOS.into_iter().cycle())
            .filter(|(turn, jitter)| {
                let frame = from + turn * PERIOD;
                let late = if *turn < 100 {
                    0
                } else {
                    nanos_of(lost_frames)
                };
                let position = Position {
                    frame,
                    nanos: nanos_of(frame) + late + jitter,
                    written: frame,
                    written_nanos: 0,
                };
                gaps.follow(&position, nanos_of(PERIOD))
            })
            .count()
    }

    #[test]
    fn a_stream_open_for_a_week_is_counted_as_a_new_one() {
        for from in [0, WEEK_FRAMES] {
            assert_eq!(gaps_of(from, 0), 0, "a gap nobody heard from {from}");
            assert_eq!(gaps_of(from, PERIOD), 1, "a lost period from {from}");
        }
        assert_eq!(nanos_of(WEEK_FRAMES), 604_800_000_000_000);
    }

    const LEAD: i64 = 1_000;

    fn corrections_of(leads: impl IntoIterator<Item = i64>) -> Vec<i64> {
        let mut lead = Lead::default();
        leads
            .into_iter()
            .zip(JITTER_NANOS.into_iter().cycle())
            .map(|(frames, jitter)| {
                lead.follow(frames + frames_in(jitter), 512);
                lead.excess()
            })
            .collect()
    }

    fn steady(frames: i64, turns: usize) -> impl Iterator<Item = i64> {
        std::iter::repeat_n(frames, turns)
    }

    #[test]
    fn a_lead_that_the_clock_changed_is_taken_back_within_two_groups() {
        for step in [-LEAD, -PERIOD, PERIOD, 8_192] {
            let found = corrections_of(steady(LEAD, 40).chain(steady(LEAD + step, 40)));
            assert!(
                found[..40].iter().all(|frames| *frames == 0),
                "a steady clock was corrected before a step of {step}"
            );
            for frames in &found[56..] {
                assert!(
                    (frames - step).abs() <= 48,
                    "{frames} frames for a step of {step}"
                );
            }
        }
    }

    #[test]
    fn a_lead_that_comes_back_needs_no_correction() {
        let found = corrections_of(
            steady(LEAD, 40)
                .chain(steady(0, 40))
                .chain(steady(LEAD, 40)),
        );
        assert!(found[96..].iter().all(|frames| frames.abs() <= 48));
    }

    #[test]
    fn a_turn_that_wakes_late_moves_no_lead() {
        let late = (0..200).map(|turn| if turn % 5 == 0 { LEAD - PERIOD } else { LEAD });
        assert!(corrections_of(late).iter().all(|frames| *frames == 0));
    }

    #[test]
    fn a_broken_clock_heals_after_a_second_of_silence() {
        let mut opened = Calm::at_opening();
        opened.hear(48_000, true);
        assert!(opened.heals(), "a stream that opened a second ago");
        let mut calm = Calm::default();
        calm.hear(96_000, true);
        assert!(!calm.heals(), "a clock without a gap");
        calm.break_off();
        assert!(!calm.heals(), "right at the gap");
        calm.hear(47_999, true);
        calm.hear(512, false);
        calm.hear(47_999, true);
        assert!(!calm.heals(), "within a second of the sound");
        calm.hear(1, true);
        assert!(calm.heals());
    }

    #[test]
    fn a_position_is_read_in_frames_of_the_engine_at_any_rate_of_the_device() {
        let week_bytes = 7 * 24 * 3_600 * 352_800;
        assert_eq!(frames_of(week_bytes, 352_800), Some(WEEK_FRAMES));
        assert_eq!(frames_of(1, 0), None);
    }

    #[test]
    fn the_period_of_a_device_is_whole_frames() {
        assert_eq!(period_of(106_667), Some(512));
        assert_eq!(period_of(100_000), Some(480));
        assert_eq!(period_of(101_587), Some(488));
    }

    #[test]
    fn whole_periods_are_kept_and_never_more_than_the_buffer() {
        assert_eq!(kept_frames(512, 1_126), Some(512));
        assert_eq!(kept_frames(480, 1_056), Some(480));
        assert_eq!(kept_frames(128, 1_024), Some(256));
        assert_eq!(kept_frames(128, 200), Some(128));
        assert_eq!(kept_frames(512, 500), None);
        assert_eq!(kept_frames(0, 500), None);
    }
}
