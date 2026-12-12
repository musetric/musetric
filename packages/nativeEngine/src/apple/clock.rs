#![expect(unsafe_code, reason = "the host's clock has only a C interface")]

use std::sync::OnceLock;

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

pub(super) fn host_time_nanos(host_time: u64) -> u64 {
    let base = timebase();
    let (numer, denom) = (u64::from(base.numer), u64::from(base.denom));
    host_time / denom * numer + host_time % denom * numer / denom
}

pub(super) fn now_nanos() -> i64 {
    host_time_nanos(mach_absolute_time()).cast_signed()
}
