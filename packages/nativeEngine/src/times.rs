use std::{
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};

const STEP_MICROS: u32 = 10;
const STEPS: usize = 5_000;

pub struct CallbackTimes {
    steps: Box<[AtomicU32]>,
    longest: AtomicU32,
}

impl Default for CallbackTimes {
    fn default() -> Self {
        Self {
            steps: (0..STEPS).map(|_| AtomicU32::new(0)).collect(),
            longest: AtomicU32::new(0),
        }
    }
}

impl CallbackTimes {
    pub(crate) fn record(&self, took: Duration) {
        let micros = u32::try_from(took.as_micros()).unwrap_or(u32::MAX);
        self.longest.fetch_max(micros, Ordering::Relaxed);
        let step = usize::try_from(micros / STEP_MICROS).unwrap_or(STEPS);
        self.steps[step.min(STEPS - 1)].fetch_add(1, Ordering::Relaxed);
    }

    #[must_use]
    pub fn take_longest(&self) -> u32 {
        self.longest.swap(0, Ordering::Relaxed)
    }

    #[must_use]
    pub fn read(&self) -> Vec<(u32, u32)> {
        self.steps
            .iter()
            .zip((0..).step_by(STEP_MICROS as usize))
            .map(|(step, from)| (from, step.load(Ordering::Relaxed)))
            .filter(|(_, callbacks)| *callbacks > 0)
            .collect()
    }
}
