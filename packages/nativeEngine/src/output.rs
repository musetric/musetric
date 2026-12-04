use std::{
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError, TryLockError,
        atomic::{AtomicI32, AtomicU32, Ordering},
    },
    thread::{self, Thread},
};

use crate::Callback;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Granted {
    pub path: String,
    pub device_id: String,
    pub burst_frames: i32,
    pub buffer_frames: i32,
    pub capacity_frames: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Position {
    pub frame: i64,
    pub nanos: i64,
    pub written: i64,
    pub written_nanos: i64,
}

#[derive(Clone)]
pub struct AudioThread {
    callback: Arc<Mutex<Callback>>,
    allocations: Arc<AtomicU32>,
}

impl AudioThread {
    pub(crate) fn new(callback: Callback) -> Self {
        Self {
            callback: Arc::new(Mutex::new(callback)),
            allocations: Arc::default(),
        }
    }

    pub(crate) fn allocations(&self) -> u32 {
        self.allocations.load(Ordering::Relaxed)
    }

    pub(crate) fn delivered(&self) -> f64 {
        self.callback
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .delivered()
    }

    fn free(&self) -> Option<MutexGuard<'_, Callback>> {
        match self.callback.try_lock() {
            Ok(callback) => Some(callback),
            Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    pub fn render(&self, output: &mut [f32]) {
        let filled = panic::catch_unwind(AssertUnwindSafe(|| {
            self.free().map(|mut callback| {
                #[cfg(feature = "measure")]
                self.fill_counted(&mut callback, output);
                #[cfg(not(feature = "measure"))]
                callback.fill(output);
            })
        }));
        if !matches!(filled, Ok(Some(()))) {
            output.fill(0.0);
        }
    }

    #[cfg(feature = "measure")]
    fn fill_counted(&self, callback: &mut Callback, output: &mut [f32]) {
        let before = assert_no_alloc::violation_count();
        assert_no_alloc::assert_no_alloc(|| callback.fill(output));
        let counted = assert_no_alloc::violation_count() - before;
        self.allocations.fetch_add(counted, Ordering::Relaxed);
    }
}

#[derive(Clone)]
pub struct Failure {
    code: Arc<AtomicI32>,
    control: Thread,
}

impl Failure {
    pub(crate) fn of_this_thread() -> Self {
        Self {
            code: Arc::default(),
            control: thread::current(),
        }
    }

    pub(crate) fn code(&self) -> Option<i32> {
        let code = self.code.load(Ordering::Acquire);
        (code != 0).then_some(code)
    }

    pub fn report(&self, code: i32) {
        self.code.store(code, Ordering::Release);
        self.control.unpark();
    }
}

pub trait Output: Sized {
    type Attempt: Copy + 'static;

    const ATTEMPTS: &'static [Self::Attempt];

    fn open(attempt: Self::Attempt, audio: AudioThread, failure: Failure) -> Result<Self, String>;

    fn describe_failure(code: i32) -> String;

    fn granted(&self) -> &Granted;

    fn position(&self) -> Option<Position>;

    fn underruns(&self) -> i32;

    fn widen(&mut self) -> Result<(), String>;
}
