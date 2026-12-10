#![expect(
    unsafe_code,
    reason = "the name of the system's notice is its variable, and the lid's changes come through the C interface of IOKit; this module holds those calls"
)]

use std::{
    ffi::{CStr, c_char, c_void},
    ptr::NonNull,
    sync::{Arc, Weak},
};

use objc2_app_kit::{NSWorkspace, NSWorkspaceWillSleepNotification};
use objc2_core_foundation::{
    CFBoolean, CFRetained, CFRunLoop, CFRunLoopSource, CFString, CFType, kCFRunLoopCommonModes,
};

use super::{gate::Gated, observer::Observer};
use crate::{input::Microphone, remote::Remote};

const ROOT_DOMAIN: &CStr = c"IOPMrootDomain";
const GENERAL_INTEREST: &CStr = c"IOGeneralInterest";
const SLEEP_DISABLED: &str = "SleepDisabled";
const MAIN_PORT: u32 = 0;
const KERN_SUCCESS: i32 = 0;
const SYS_IOKIT: u32 = 0x38 << 26;
const SUB_IOKIT_POWER_MANAGEMENT: u32 = 13 << 14;
const CLAMSHELL_STATE_CHANGE: u32 = SYS_IOKIT | SUB_IOKIT_POWER_MANAGEMENT | 0x100;
const CLAMSHELL_STATE_BIT: usize = 1 << 0;
const CLAMSHELL_SLEEP_BIT: usize = 1 << 1;
const SLEEPS: &str = "the Mac goes to sleep";
const LID_CLOSED: &str = "the lid of the Mac was closed";

type InterestCallback = unsafe extern "C-unwind" fn(*mut c_void, u32, u32, *mut c_void);

#[link(name = "IOKit", kind = "framework")]
unsafe extern "C-unwind" {
    fn IOServiceMatching(name: *const c_char) -> *mut c_void;
    fn IOServiceGetMatchingService(main_port: u32, matching: *mut c_void) -> u32;
    fn IONotificationPortCreate(main_port: u32) -> *mut c_void;
    fn IONotificationPortGetRunLoopSource(port: *mut c_void) -> Option<NonNull<CFRunLoopSource>>;
    fn IONotificationPortDestroy(port: *mut c_void);
    fn IOServiceAddInterestNotification(
        port: *mut c_void,
        service: u32,
        interest: *const c_char,
        callback: InterestCallback,
        context: *mut c_void,
        notification: *mut u32,
    ) -> i32;
    fn IORegistryEntryCreateCFProperty(
        entry: u32,
        key: &CFString,
        allocator: *const c_void,
        options: u32,
    ) -> Option<NonNull<CFType>>;
    fn IOObjectRelease(object: u32) -> i32;
}

fn sleep_disabled(root: u32) -> bool {
    let key = CFString::from_static_str(SLEEP_DISABLED);
    unsafe { IORegistryEntryCreateCFProperty(root, &key, std::ptr::null(), 0) }
        .map(|found| unsafe { CFRetained::from_raw(found) })
        .is_some_and(|found| {
            found
                .downcast_ref::<CFBoolean>()
                .is_some_and(CFBoolean::value)
        })
}

#[derive(Clone)]
struct Taker {
    remote: Remote,
    microphone: Weak<Microphone>,
}

impl Taker {
    fn take(&self, reason: &str) {
        self.remote.pause_for_the_system();
        let microphone = self.microphone.upgrade().filter(|open| open.is_open());
        if let Some(open) = &microphone {
            open.lose(reason);
        }
        let closes = if microphone.is_some() {
            ", and the microphone closes"
        } else {
            ""
        };
        log::warn!("{reason}: the engine pauses for the system{closes}");
    }

    fn hear_the_lid(&self, root: u32, message: u32, state: usize) {
        if message != CLAMSHELL_STATE_CHANGE || state & CLAMSHELL_STATE_BIT == 0 {
            return;
        }
        if state & CLAMSHELL_SLEEP_BIT == 0 || sleep_disabled(root) {
            log::info!(
                "the lid of the Mac was closed while the Mac stays awake, the song plays on"
            );
            return;
        }
        self.take(LID_CLOSED);
    }
}

unsafe extern "C-unwind" fn changed(
    context: *mut c_void,
    root: u32,
    message: u32,
    state: *mut c_void,
) {
    unsafe {
        Gated::<Taker>::enter(context, |taker| {
            taker.hear_the_lid(root, message, state.addr());
        });
    };
}

struct Lid {
    port: NonNull<c_void>,
    notification: u32,
    _taker: Gated<Taker>,
}

unsafe impl Send for Lid {}

impl Lid {
    fn watch(taker: Taker) -> Result<Self, String> {
        let port = NonNull::new(unsafe { IONotificationPortCreate(MAIN_PORT) })
            .ok_or("IOKit gives no notification port")?;
        let gated = Gated::new(taker);
        let mut notification = 0;
        let root = unsafe {
            IOServiceGetMatchingService(MAIN_PORT, IOServiceMatching(ROOT_DOMAIN.as_ptr()))
        };
        let added = if root == 0 {
            Err("IOKit has no IOPMrootDomain".to_owned())
        } else {
            let code = unsafe {
                IOServiceAddInterestNotification(
                    port.as_ptr(),
                    root,
                    GENERAL_INTEREST.as_ptr(),
                    changed,
                    gated.context(),
                    &raw mut notification,
                )
            };
            unsafe { IOObjectRelease(root) };
            (code == KERN_SUCCESS)
                .then_some(())
                .ok_or_else(|| format!("IOKit refused the interest with {code:#x}"))
        };
        if let Err(reason) = added {
            unsafe { IONotificationPortDestroy(port.as_ptr()) };
            return Err(reason);
        }
        let lid = Self {
            port,
            notification,
            _taker: gated,
        };
        let main = CFRunLoop::main().ok_or("there is no main run loop")?;
        let source = lid
            .source()
            .ok_or("the notification port has no run loop source")?;
        main.add_source(Some(source), unsafe { kCFRunLoopCommonModes });
        Ok(lid)
    }

    fn source(&self) -> Option<&CFRunLoopSource> {
        unsafe {
            IONotificationPortGetRunLoopSource(self.port.as_ptr()).map(|source| source.as_ref())
        }
    }
}

impl Drop for Lid {
    fn drop(&mut self) {
        if let (Some(main), Some(source)) = (CFRunLoop::main(), self.source()) {
            main.remove_source(Some(source), unsafe { kCFRunLoopCommonModes });
        }
        unsafe { IOObjectRelease(self.notification) };
        unsafe { IONotificationPortDestroy(self.port.as_ptr()) };
    }
}

pub struct Sleep {
    _sleep: Observer,
    _lid: Option<Lid>,
}

impl Sleep {
    #[must_use]
    pub fn follow(remote: &Remote, microphone: &Arc<Microphone>) -> Self {
        let taker = Taker {
            remote: remote.clone(),
            microphone: Arc::downgrade(microphone),
        };
        let sleeping = taker.clone();
        let sleep = Observer::listen_on(
            &NSWorkspace::sharedWorkspace().notificationCenter(),
            Some(unsafe { NSWorkspaceWillSleepNotification }),
            move |_| sleeping.take(SLEEPS),
        );
        let lid = Lid::watch(taker)
            .inspect_err(|reason| {
                log::warn!("the engine does not hear the lid of the Mac: {reason}");
            })
            .ok();
        Self {
            _sleep: sleep,
            _lid: lid,
        }
    }
}
