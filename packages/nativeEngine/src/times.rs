use std::{
    sync::atomic::{AtomicU32, Ordering},
    time::Duration,
};

const STEP_MICROS: u32 = 10;
const STEPS: usize = 5_000;

pub struct CallbackTimes(Box<[AtomicU32]>);

impl Default for CallbackTimes {
    fn default() -> Self {
        Self((0..STEPS).map(|_| AtomicU32::new(0)).collect())
    }
}

impl CallbackTimes {
    pub(crate) fn record(&self, took: Duration) {
        let step = usize::try_from(took.as_micros() / u128::from(STEP_MICROS)).unwrap_or(STEPS);
        self.0[step.min(STEPS - 1)].fetch_add(1, Ordering::Relaxed);
    }

    #[must_use]
    pub fn read(&self) -> Vec<(u32, u32)> {
        self.0
            .iter()
            .zip((0..).step_by(STEP_MICROS as usize))
            .map(|(step, from)| (from, step.load(Ordering::Relaxed)))
            .filter(|(_, callbacks)| *callbacks > 0)
            .collect()
    }
}
