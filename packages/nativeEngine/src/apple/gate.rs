#![expect(
    unsafe_code,
    reason = "the system keeps a handler's data as a pointer, so the data is reached through it and freed by hand"
)]

use std::{
    ffi::c_void,
    sync::atomic::{AtomicU32, Ordering},
    thread,
    time::{Duration, Instant},
};

const CLOSED: u32 = 1 << 31;
const CLOSE_WAIT: Duration = Duration::from_millis(100);
const CLOSE_POLL: Duration = Duration::from_millis(1);

struct Gate<T> {
    calls: AtomicU32,
    data: *mut T,
}

struct Inside<'gate>(&'gate AtomicU32);

impl<'gate> Inside<'gate> {
    fn enter(calls: &'gate AtomicU32) -> Option<Self> {
        let entered = calls.try_update(Ordering::Acquire, Ordering::Relaxed, |before| {
            (before & CLOSED == 0).then_some(before + 1)
        });
        entered.ok().map(|_| Self(calls))
    }
}

impl Drop for Inside<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Release);
    }
}

pub(super) struct Gated<T: 'static> {
    gate: &'static Gate<T>,
}

unsafe impl<T: Send + Sync> Send for Gated<T> {}

impl<T: Send + Sync> Gated<T> {
    pub(super) fn new(data: T) -> Self {
        Self {
            gate: Box::leak(Box::new(Gate {
                calls: AtomicU32::new(0),
                data: Box::into_raw(Box::new(data)),
            })),
        }
    }
}

impl<T> Gated<T> {
    pub(super) fn context(&self) -> *mut c_void {
        (&raw const *self.gate).cast_mut().cast()
    }

    pub(super) unsafe fn enter<R>(context: *mut c_void, call: impl FnOnce(&T) -> R) -> Option<R> {
        let gate = unsafe { &*context.cast_const().cast::<Gate<T>>() };
        let _inside = Inside::enter(&gate.calls)?;
        Some(call(unsafe { &*gate.data }))
    }

    fn close(&self) -> bool {
        self.gate.calls.fetch_or(CLOSED, Ordering::Relaxed);
        let started = Instant::now();
        while self.gate.calls.load(Ordering::Acquire) != CLOSED {
            if started.elapsed() >= CLOSE_WAIT {
                return false;
            }
            thread::sleep(CLOSE_POLL);
        }
        true
    }
}

impl<T> Drop for Gated<T> {
    fn drop(&mut self) {
        if self.close() {
            drop(unsafe { Box::from_raw(self.gate.data) });
        } else {
            log::error!(
                "a call from the system still ran {} ms after its handler was removed, so the handler's data stays in memory",
                CLOSE_WAIT.as_millis()
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        ffi::c_void,
        ptr,
        sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, AtomicU64, Ordering},
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    use super::{CLOSE_POLL, CLOSE_WAIT, Gated};

    const CALLERS: usize = 4;
    const ROUNDS: usize = 500;
    const CALL: Duration = Duration::from_micros(20);
    const PATIENCE: Duration = Duration::from_secs(5);

    #[derive(Clone, Copy)]
    struct Seen {
        freed: &'static AtomicBool,
        calls: &'static AtomicU32,
        longest_nanos: &'static AtomicU64,
    }

    impl Seen {
        fn new() -> Self {
            Self {
                freed: Box::leak(Box::default()),
                calls: Box::leak(Box::default()),
                longest_nanos: Box::leak(Box::default()),
            }
        }

        fn freed(self) -> bool {
            self.freed.load(Ordering::SeqCst)
        }

        fn stay_while(self, inside: impl Fn() -> bool) {
            self.calls.fetch_add(1, Ordering::SeqCst);
            while inside() {
                assert!(!self.freed(), "freed under a call");
            }
        }

        fn note_call(self, lasted: Duration) {
            let nanos = u64::try_from(lasted.as_nanos()).expect("a call of a test is short");
            self.longest_nanos.fetch_max(nanos, Ordering::SeqCst);
        }

        fn longest_call(self) -> Duration {
            Duration::from_nanos(self.longest_nanos.load(Ordering::SeqCst))
        }

        fn wait_call(self) {
            let started = Instant::now();
            while self.calls.load(Ordering::SeqCst) == 0 {
                assert!(started.elapsed() < PATIENCE, "no call comes in");
                thread::yield_now();
            }
        }
    }

    struct Data(Seen);

    impl Drop for Data {
        fn drop(&mut self) {
            self.0.freed.store(true, Ordering::SeqCst);
        }
    }

    struct Caller {
        context: AtomicPtr<c_void>,
        done: AtomicBool,
    }

    impl Caller {
        fn new() -> &'static Self {
            Box::leak(Box::new(Self {
                context: AtomicPtr::new(ptr::null_mut()),
                done: AtomicBool::new(false),
            }))
        }

        fn call(&self, act: impl Fn(Seen)) {
            let context = self.context.load(Ordering::SeqCst);
            if context.is_null() {
                return;
            }
            let began = Instant::now();
            let call = |data: &Data| {
                act(data.0);
                data.0
            };
            if let Some(seen) = unsafe { Gated::enter(context, call) } {
                seen.note_call(began.elapsed());
            }
        }

        fn call_until_done(&self) {
            while !self.done.load(Ordering::SeqCst) {
                let started = Instant::now();
                self.call(|seen| seen.stay_while(|| started.elapsed() < CALL));
            }
        }
    }

    #[test]
    fn frees_the_data_once_no_call_is_inside_and_lets_no_later_one_in() {
        let caller = Caller::new();
        let threads: [JoinHandle<()>; CALLERS] =
            std::array::from_fn(|_| thread::spawn(|| caller.call_until_done()));
        let mut left = Vec::new();
        for _ in 0..ROUNDS {
            let seen = Seen::new();
            let gated = Gated::new(Data(seen));
            caller.context.store(gated.context(), Ordering::SeqCst);
            seen.wait_call();
            drop(gated);
            if !seen.freed() {
                left.push(seen);
            }
        }
        caller.done.store(true, Ordering::SeqCst);
        for thread in threads {
            thread.join().expect("no data is freed under a call");
        }
        for seen in left {
            let longest = seen.longest_call();
            assert!(
                longest + CLOSE_POLL >= CLOSE_WAIT,
                "left in memory after a call of {longest:?}"
            );
        }
    }

    #[test]
    fn leaves_the_data_to_a_call_that_does_not_end() {
        let caller = Caller::new();
        let seen = Seen::new();
        let gated = Gated::new(Data(seen));
        caller.context.store(gated.context(), Ordering::SeqCst);
        let thread = thread::spawn(|| {
            caller.call(|data| data.stay_while(|| !caller.done.load(Ordering::SeqCst)));
        });
        seen.wait_call();
        let closed = Instant::now();
        drop(gated);
        assert!(closed.elapsed() < 10 * CLOSE_WAIT, "waits without an end");
        caller.done.store(true, Ordering::SeqCst);
        thread.join().expect("no data is freed under a call");
        assert!(!seen.freed(), "freed after all");
    }
}
