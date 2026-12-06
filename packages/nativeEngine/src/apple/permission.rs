#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module holds the permission to record behind safe wrappers"
)]

use std::sync::mpsc;

use block2::RcBlock;
#[cfg(target_os = "ios")]
use objc2::MainThreadMarker;
use objc2::runtime::Bool;
use objc2_avf_audio::{AVAudioApplication, AVAudioApplicationRecordPermission};
#[cfg(target_os = "ios")]
use objc2_foundation::{NSDictionary, NSURL};
#[cfg(target_os = "ios")]
use objc2_ui_kit::{UIApplication, UIApplicationOpenSettingsURLString};

pub enum Permission {
    Granted,
    Denied,
    Undetermined,
}

#[must_use]
pub fn record_permission() -> Permission {
    let permission = unsafe { AVAudioApplication::sharedInstance().recordPermission() };
    if permission == AVAudioApplicationRecordPermission::Granted {
        Permission::Granted
    } else if permission == AVAudioApplicationRecordPermission::Denied {
        Permission::Denied
    } else {
        Permission::Undetermined
    }
}

pub fn request_record_permission(answer: impl Fn(bool) + 'static) {
    let block = RcBlock::new(move |granted: Bool| answer(granted.as_bool()));
    unsafe { AVAudioApplication::requestRecordPermissionWithCompletionHandler(&block) };
}

#[must_use]
pub fn ask_record_permission() -> bool {
    match record_permission() {
        Permission::Granted => true,
        Permission::Denied => false,
        Permission::Undetermined => {
            let (answer, answered) = mpsc::channel();
            request_record_permission(move |granted| {
                answer.send(granted).ok();
            });
            answered.recv().unwrap_or(false)
        }
    }
}

#[cfg(target_os = "ios")]
#[must_use]
pub fn open_settings() -> bool {
    let Some(main) = MainThreadMarker::new() else {
        return false;
    };
    let Some(url) = NSURL::URLWithString(unsafe { UIApplicationOpenSettingsURLString }) else {
        return false;
    };
    unsafe {
        UIApplication::sharedApplication(main).openURL_options_completionHandler(
            &url,
            &NSDictionary::new(),
            None,
        );
    };
    true
}
