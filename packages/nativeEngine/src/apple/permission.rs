#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module holds the permission to record behind safe wrappers"
)]

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_avf_audio::{AVAudioApplication, AVAudioApplicationRecordPermission};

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
