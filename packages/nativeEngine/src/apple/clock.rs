#![expect(unsafe_code, reason = "the host's clock has only a C interface")]

use std::sync::OnceLock;

const NANOS_PER_MS: f64 = 1_000_000.0;

#[repr(C)]
#[derive(Clone, Copy)]
struct Timebase {
    numer: u32,
    denom: u32,
}

unsafe extern "C" {
    safe fn mach_absolute_time() -> u64;
    fn mach_timebase_info(info: *mut Timebase) -> i32;
}

fn timebase() -> Timebase {
    static TIMEBASE: OnceLock<Timebase> = OnceLock::new();
    *TIMEBASE.get_or_init(|| {
        let mut found = Timebase { numer: 1, denom: 1 };
        unsafe { mach_timebase_info(&raw mut found) };
        found
    })
}

#[must_use]
pub fn current_host_time() -> u64 {
    mach_absolute_time()
}

#[must_use]
pub fn host_time_nanos(host_time: u64) -> u64 {
    let base = timebase();
    let (numer, denom) = (u64::from(base.numer), u64::from(base.denom));
    host_time / denom * numer + host_time % denom * numer / denom
}

#[expect(
    clippy::cast_precision_loss,
    reason = "host time in nanoseconds stays below 2^53 for over a hundred days of uptime"
)]
#[must_use]
pub fn host_time_ms(host_time: u64) -> f64 {
    host_time_nanos(host_time) as f64 / NANOS_PER_MS
}

pub(super) fn now_nanos() -> i64 {
    host_time_nanos(current_host_time()).cast_signed()
}
