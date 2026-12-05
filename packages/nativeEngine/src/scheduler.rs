#![expect(
    unsafe_code,
    reason = "the scheduler has only a C interface; this module holds its calls behind safe wrappers"
)]

use std::{ffi::c_int, fs, mem};

use ndk_sys as sys;

use crate::cores::{Core, CoreSet, Place, Scheduler};

const CORES: &str = "/sys/devices/system/cpu";

unsafe extern "C" {
    fn sched_setaffinity(thread: sys::pid_t, size: usize, cores: *const CoreSet) -> c_int;
    fn sched_getcpu() -> c_int;
}

pub(crate) struct Kernel;

impl Scheduler for Kernel {
    fn bind(&self, thread: i32, cores: &CoreSet) -> bool {
        unsafe { sched_setaffinity(thread, mem::size_of::<CoreSet>(), cores) == 0 }
    }
}

pub(crate) fn note(place: &Place) {
    place.note(unsafe { sys::gettid() }, unsafe { sched_getcpu() });
}

fn number(name: &str) -> Option<usize> {
    name.strip_prefix("cpu")?.parse().ok()
}

fn core(number: usize) -> Option<Core> {
    let path = format!("{CORES}/cpu{number}/cpu_capacity");
    let capacity = fs::read_to_string(path).ok()?.trim().parse().ok()?;
    Some(Core { number, capacity })
}

pub(crate) fn cores() -> Option<Vec<Core>> {
    fs::read_dir(CORES)
        .ok()?
        .filter_map(|entry| number(entry.ok()?.file_name().to_str()?))
        .map(core)
        .collect()
}
