use std::{
    num::NonZeroI32,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError, TryLockError,
        atomic::{AtomicI32, AtomicU32, Ordering},
    },
    thread::{self, Thread},
};

use crate::Callback;

pub const SAMPLE_RATE: u32 = 48_000;
pub const CHANNELS: u32 = 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Granted {
    pub path: String,
    pub device_id: String,
    pub burst_frames: i32,
    pub buffer_frames: i32,
    pub capacity_frames: i32,
}

impl Granted {
    #[must_use]
    pub fn wider_buffer(&self) -> Option<i32> {
        let wider = self.buffer_frames + self.burst_frames;
        (wider <= self.capacity_frames).then_some(wider)
    }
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

    fn try_callback(&self) -> Option<MutexGuard<'_, Callback>> {
        match self.callback.try_lock() {
            Ok(callback) => Some(callback),
            Err(TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    pub fn render(&self, output: &mut [f32]) {
        let filled = panic::catch_unwind(AssertUnwindSafe(|| {
            self.try_callback().map(|mut callback| {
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

    pub(crate) fn code(&self) -> Option<NonZeroI32> {
        NonZeroI32::new(self.code.load(Ordering::Acquire))
    }

    pub fn report(&self, code: NonZeroI32) {
        self.code.store(code.get(), Ordering::Release);
        self.control.unpark();
    }
}

pub trait Output: Sized {
    type Attempt: Copy + 'static;

    const ATTEMPTS: &'static [Self::Attempt];

    fn clock_nanos() -> i64;

    fn open(attempt: Self::Attempt, audio: AudioThread, failure: Failure) -> Result<Self, String>;

    fn describe_failure(code: NonZeroI32) -> String;

    fn granted(&self) -> &Granted;

    fn position(&self) -> Option<Position>;

    fn underruns(&self) -> i32;

    fn widen(&mut self) -> Result<(), String>;
}
