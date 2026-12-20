#![expect(
    unsafe_code,
    reason = "a thread lowers its own priority only through the system's C interface"
)]

use std::{
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

use musetric_db::BoxedError;
use tokio::sync::oneshot;

static WARNED: AtomicBool = AtomicBool::new(false);

fn warn_once(reason: &str) {
    if !WARNED.swap(true, Ordering::Relaxed) {
        log::warn!("a cleaning thread keeps its priority: {reason}");
    }
}

#[cfg(any(target_os = "linux", target_os = "android"))]
const NICE: libc::c_int = 10;

#[cfg(any(target_os = "linux", target_os = "android"))]
pub(super) fn lower_priority() {
    let thread = unsafe { libc::gettid() };
    let Ok(who) = libc::id_t::try_from(thread) else {
        warn_once("the thread has no id");
        return;
    };
    if unsafe { libc::setpriority(libc::PRIO_PROCESS, who, NICE) } != 0 {
        warn_once(&std::io::Error::last_os_error().to_string());
    }
}

#[cfg(target_vendor = "apple")]
pub(super) fn lower_priority() {
    let code =
        unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_BACKGROUND, 0) };
    if code != 0 {
        warn_once(&std::io::Error::from_raw_os_error(code).to_string());
    }
}

#[cfg(windows)]
pub(super) fn lower_priority() {
    use windows::Win32::System::Threading::{
        GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
    };
    if let Err(error) =
        unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL) }
    {
        warn_once(&error.to_string());
    }
}

pub(crate) async fn below_normal<T: Send + 'static>(
    name: &str,
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, BoxedError> {
    let (sender, receiver) = oneshot::channel();
    thread::Builder::new()
        .name(name.to_owned())
        .spawn(move || {
            lower_priority();
            let _ = sender.send(work());
        })?;
    Ok(receiver.await?)
}

#[cfg(test)]
mod tests {
    use std::thread;

    use super::lower_priority;

    #[cfg(any(target_os = "linux", target_os = "android"))]
    fn lowered() -> bool {
        let thread = unsafe { libc::gettid() };
        let who = libc::id_t::try_from(thread).unwrap_or_default();
        let nice = unsafe { libc::getpriority(libc::PRIO_PROCESS, who) };
        nice >= super::NICE
    }

    #[cfg(target_vendor = "apple")]
    fn lowered() -> bool {
        use libc::qos_class_t::{QOS_CLASS_BACKGROUND, QOS_CLASS_UNSPECIFIED};
        let mut class = QOS_CLASS_UNSPECIFIED;
        let mut relative = 0;
        let code = unsafe {
            libc::pthread_get_qos_class_np(libc::pthread_self(), &raw mut class, &raw mut relative)
        };
        code == 0 && class as u32 == QOS_CLASS_BACKGROUND as u32
    }

    #[cfg(windows)]
    fn lowered() -> bool {
        use windows::Win32::System::Threading::{
            GetCurrentThread, GetThreadPriority, THREAD_PRIORITY_BELOW_NORMAL,
        };
        let priority = unsafe { GetThreadPriority(GetCurrentThread()) };
        priority <= THREAD_PRIORITY_BELOW_NORMAL.0
    }

    #[test]
    fn lowers_the_priority_of_the_thread_that_asks_and_no_other() {
        let asked = thread::spawn(|| {
            let before = lowered();
            lower_priority();
            (before, lowered())
        })
        .join();
        assert_eq!(asked.ok(), Some((false, true)));
        let other = thread::spawn(lowered).join();
        assert_eq!(other.ok(), Some(false), "another thread keeps its priority");
    }
}
