#![expect(
    unsafe_code,
    reason = "the performance counter and the scheduler of multimedia threads have no safe wrapper; this module holds every call to them"
)]

use windows::{
    Win32::{
        Foundation::HANDLE,
        System::{
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            Threading::{
                AVRT_PRIORITY_CRITICAL, AvRevertMmThreadCharacteristics,
                AvSetMmThreadCharacteristicsW, AvSetMmThreadPriority,
            },
        },
    },
    core::{Error, w},
};

const NANOS_PER_SECOND: i128 = 1_000_000_000;

pub(crate) fn counter_nanos() -> i64 {
    let mut ticks = 0;
    let mut ticks_per_second = 0;
    let read = unsafe {
        QueryPerformanceCounter(&raw mut ticks)
            .and_then(|()| QueryPerformanceFrequency(&raw mut ticks_per_second))
    };
    if read.is_err() || ticks_per_second == 0 {
        return 0;
    }
    i64::try_from(i128::from(ticks) * NANOS_PER_SECOND / i128::from(ticks_per_second)).unwrap_or(0)
}

pub(crate) struct ProAudio(HANDLE);

impl ProAudio {
    pub(crate) fn of_this_thread() -> Result<Self, Error> {
        let mut task = 0;
        let held = unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &raw mut task) }?;
        let raised = Self(held);
        unsafe { AvSetMmThreadPriority(raised.0, AVRT_PRIORITY_CRITICAL) }?;
        Ok(raised)
    }
}

impl Drop for ProAudio {
    fn drop(&mut self) {
        unsafe { AvRevertMmThreadCharacteristics(self.0) }.ok();
    }
}
