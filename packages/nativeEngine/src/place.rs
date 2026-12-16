use std::{collections::VecDeque, mem};

pub(crate) const SETTLED: usize = 15;
pub(crate) const DOUBT_FRAMES: f64 = 72.0;
const AGREEMENT_FRAMES: f64 = 48.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Place {
    pub(crate) from: f64,
    pub(crate) start: f64,
}

pub(crate) struct Places {
    needed: usize,
    from: Option<f64>,
    starts: VecDeque<f64>,
    trusted: f64,
    doubt: Option<Place>,
    new_line: bool,
}

impl Places {
    pub(crate) fn new(needed: usize) -> Self {
        Self {
            needed,
            from: None,
            starts: VecDeque::with_capacity(SETTLED + 1),
            trusted: f64::NEG_INFINITY,
            doubt: None,
            new_line: false,
        }
    }

    pub(crate) fn begin_line(&mut self) {
        self.doubt = None;
        if self.from.is_some() {
            self.new_line = true;
        } else {
            self.starts.clear();
        }
    }

    pub(crate) fn follow(&mut self, frame: f64, start: f64) -> Option<Place> {
        if self.from.is_some() && frame <= self.trusted {
            return None;
        }
        if self.is_off(start) {
            let read = Place { from: frame, start };
            let agreed = self.doubt.replace(read).filter(|doubt| {
                doubt.from < frame && (doubt.start - start).abs() < AGREEMENT_FRAMES
            })?;
            let first = if mem::take(&mut self.new_line) {
                Place { start, ..agreed }
            } else {
                agreed
            };
            self.move_to(first);
        }
        self.trust(frame, start);
        let from = self.from?;
        Some(Place {
            from,
            start: median(&self.starts),
        })
    }

    fn is_off(&self, start: f64) -> bool {
        self.from.is_some()
            && (self.new_line || (start - median(&self.starts)).abs() > DOUBT_FRAMES)
    }

    fn move_to(&mut self, first: Place) {
        self.from = Some(f64::midpoint(self.trusted, first.from));
        self.starts.clear();
        self.starts.push_back(first.start);
    }

    fn trust(&mut self, frame: f64, start: f64) {
        self.doubt = None;
        self.trusted = frame;
        self.starts.push_back(start);
        if self.starts.len() > SETTLED {
            self.starts.pop_front();
        }
        if self.from.is_none() && self.starts.len() == self.needed {
            self.from = Some(f64::NEG_INFINITY);
        }
    }
}

fn median(values: &VecDeque<f64>) -> f64 {
    let mut sorted: Vec<f64> = values.iter().copied().collect();
    sorted.sort_by(f64::total_cmp);
    sorted[sorted.len() / 2]
}

#[cfg(test)]
mod tests {
    use super::{Place, Places};

    const OLD_START: f64 = 1_000.0;
    const NEW_START: f64 = 1_030.0;
    const READING_FRAMES: f64 = 960.0;

    fn posted_after_a_new_line(first_off: f64) -> Vec<Place> {
        let mut places = Places::new(1);
        for reading in 1..=5 {
            places.follow(f64::from(reading) * READING_FRAMES, OLD_START);
        }
        places.begin_line();
        let first = places.follow(6.0 * READING_FRAMES, NEW_START + first_off);
        let rest = (7..=10)
            .filter_map(|reading| places.follow(f64::from(reading) * READING_FRAMES, NEW_START));
        first.into_iter().chain(rest).collect()
    }

    #[test]
    fn takes_a_new_line_where_its_readings_agree_and_never_where_its_first_one_was_wrong() {
        for first_off in [0.0, 30.0, 50.0, 480.0, -50.0] {
            let posted = posted_after_a_new_line(first_off);
            assert!(!posted.is_empty(), "the new line is taken");
            for place in posted {
                assert!(
                    place.from > 5.0 * READING_FRAMES,
                    "the new line begins after the old one"
                );
                assert!(
                    (place.start - NEW_START).abs() < 1e-9,
                    "a first reading off by {first_off} frames placed the line at {}",
                    place.start
                );
            }
        }
    }
}
