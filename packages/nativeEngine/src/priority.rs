#![expect(
    unsafe_code,
    reason = "a thread raises its own priority only through the system's C interface; this module holds every such call"
)]

use std::sync::atomic::{AtomicBool, Ordering};

static WARNED: AtomicBool = AtomicBool::new(false);

pub(crate) fn raise() {
    let before = probe_qos();
    if std::env::var_os("DIAG_KEEP_PRIORITY").is_some() {
        eprintln!("DIAG qos kept before={before:#x} after={:#x}", probe_qos());
        return;
    }
    let result = raised();
    eprintln!(
        "DIAG qos raised before={before:#x} after={:#x} result={result:?}",
        probe_qos()
    );
    if let Err(reason) = result
        && !WARNED.swap(true, Ordering::Relaxed)
    {
        log::warn!("the microphone's thread keeps its priority: {reason}");
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn probe_qos() -> u32 {
    unsafe extern "C" {
        fn pthread_self() -> usize;
        fn pthread_get_qos_class_np(thread: usize, class: *mut u32, relative: *mut i32) -> i32;
    }
    let mut class = 0;
    let mut relative = 0;
    unsafe { pthread_get_qos_class_np(pthread_self(), &raw mut class, &raw mut relative) };
    class
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn raised() -> Result<(), String> {
    use std::ffi::c_int;

    const QOS_CLASS_USER_INTERACTIVE: u32 = 0x21;

    unsafe extern "C" {
        fn pthread_set_qos_class_self_np(class: u32, relative_priority: c_int) -> c_int;
    }

    match unsafe { pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0) } {
        0 => Ok(()),
        code => Err(std::io::Error::from_raw_os_error(code).to_string()),
    }
}

#[cfg(target_os = "android")]
fn raised() -> Result<(), String> {
    use std::ffi::c_int;

    use ndk_sys as sys;

    const PRIO_PROCESS: c_int = 0;
    const THREAD_PRIORITY_AUDIO: c_int = -16;

    unsafe extern "C" {
        fn setpriority(which: c_int, who: sys::id_t, priority: c_int) -> c_int;
    }

    let thread = unsafe { sys::gettid() };
    let who = sys::id_t::try_from(thread).map_err(|_| "the thread has no id".to_owned())?;
    match unsafe { setpriority(PRIO_PROCESS, who, THREAD_PRIORITY_AUDIO) } {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error().to_string()),
    }
}

#[cfg(target_os = "windows")]
fn raised() -> Result<(), String> {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL,
    };

    unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) }
        .map_err(|error| error.to_string())
}
