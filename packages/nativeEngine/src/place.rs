use std::collections::VecDeque;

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
}

impl Places {
    pub(crate) fn new(needed: usize) -> Self {
        Self {
            needed,
            from: None,
            starts: VecDeque::with_capacity(SETTLED + 1),
            trusted: f64::NEG_INFINITY,
            doubt: None,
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
            self.move_to(agreed);
        }
        self.trust(frame, start);
        let from = self.from?;
        Some(Place {
            from,
            start: median(&self.starts),
        })
    }

    fn is_off(&self, start: f64) -> bool {
        self.from.is_some() && (start - median(&self.starts)).abs() > DOUBT_FRAMES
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
