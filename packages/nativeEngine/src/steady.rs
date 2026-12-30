use std::collections::VecDeque;

use crate::output::{Position, frames_to_f64, nanos_to_frames};

const READINGS: usize = 100;
const LONG_BURST_FRAMES: f64 = 960.0;
const CALM_NANOS: i64 = 100_000_000;
const LONGEST_CLIMB_NANOS: i64 = 500_000_000;

#[derive(Default)]
pub(crate) struct Steady {
    readings: VecDeque<f64>,
    last: Option<(i64, i64)>,
    began: Option<i64>,
    calm_since: i64,
}

impl Steady {
    pub(crate) fn follow(&mut self, position: &Position, burst: f64) -> f64 {
        let told = (position.frame, position.nanos);
        let sounds = nanos_to_frames(position.nanos);
        if self.last != Some(told) {
            self.last = Some(told);
            let reading = frames_to_f64(position.frame) - sounds;
            if self
                .mean()
                .is_none_or(|mean| (reading - mean).abs() > burst)
            {
                self.readings.clear();
                self.calm_since = position.written_nanos;
            }
            if self.readings.len() == READINGS {
                self.readings.pop_front();
            }
            self.readings.push_back(reading);
            self.began.get_or_insert(position.written_nanos);
        }
        self.mean()
            .map_or(frames_to_f64(position.frame), |mean| mean + sounds)
    }

    pub(crate) const fn calm(&self, now: i64) -> bool {
        self.began.is_some() && now - self.calm_since >= CALM_NANOS
    }

    pub(crate) fn climbs(&self, now: i64, burst: f64) -> bool {
        burst >= LONG_BURST_FRAMES
            && !self.calm(now)
            && self
                .began
                .is_some_and(|began| now - began < LONGEST_CLIMB_NANOS)
    }

    fn mean(&self) -> Option<f64> {
        let count = u32::try_from(self.readings.len())
            .ok()
            .filter(|count| *count > 0)?;
        Some(self.readings.iter().sum::<f64>() / f64::from(count))
    }
}

#[cfg(test)]
mod tests {
    use super::Steady;
    use crate::output::{Position, nanos_to_frames};

    const PERIOD: i64 = 20_000_000;

    fn told(step: i64, late_ms: i64) -> Position {
        let nanos = step * PERIOD;
        Position {
            frame: step * 960 - late_ms * 48,
            nanos,
            written: 0,
            written_nanos: nanos,
        }
    }

    fn late_ms(steady: &mut Steady, position: &Position) -> f64 {
        (nanos_to_frames(position.nanos) - steady.follow(position, 960.0)) / 48.0
    }

    #[test]
    fn keeps_the_place_even_while_bluetooth_tells_it_in_steps() {
        let mut steady = Steady::default();
        let mut shown = Vec::new();
        for step in 0..300 {
            let jitter = [0, 7, 3, 1, 8, 5][usize::try_from(step % 6).unwrap_or(0)];
            shown.push(late_ms(&mut steady, &told(step, 250 + jitter)));
        }
        let widest = shown[100..]
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f64::max);
        assert!(widest < 0.2, "the place stepped by {widest} ms");

        let moved = late_ms(&mut steady, &told(300, 314));
        assert!(
            (moved - 314.0).abs() < 0.01,
            "a true move came as {moved} ms"
        );
    }

    #[test]
    fn waits_until_the_delay_of_a_new_output_stops_growing() {
        let mut steady = Steady::default();
        let climbs = [37, 96, 146, 205, 245, 245, 245, 245, 245, 245, 245].map({
            let mut step = 0;
            move |late| {
                let position = told(step, late);
                step += 1;
                steady.follow(&position, 960.0);
                steady.climbs(position.written_nanos, 960.0)
            }
        });
        let first = climbs.iter().position(|still| !still);
        assert_eq!(first, Some(9));
    }
}
