#![expect(
    unsafe_code,
    reason = "the names and the keys of the system's notices are its variables; this module reads them and nothing else"
)]

use objc2_avf_audio::{
    AVAudioSessionInterruptionNotification, AVAudioSessionInterruptionType,
    AVAudioSessionInterruptionTypeKey, AVAudioSessionRouteChangeNotification,
    AVAudioSessionRouteChangeReason, AVAudioSessionRouteChangeReasonKey,
};
use objc2_foundation::{NSArray, NSBundle, NSNotification, NSNumber, NSString, ns_string};
use objc2_ui_kit::UIApplicationDidEnterBackgroundNotification;

use super::observer::Observer;
use crate::{Refused, remote::Remote};

fn number(notice: &NSNotification, key: Option<&'static NSString>) -> Option<usize> {
    let value = notice.userInfo()?.objectForKey(key?)?;
    Some(value.downcast_ref::<NSNumber>()?.as_usize())
}

pub(super) fn interruption_of(notice: &NSNotification) -> Option<AVAudioSessionInterruptionType> {
    let kind = number(notice, unsafe { AVAudioSessionInterruptionTypeKey })?;
    Some(AVAudioSessionInterruptionType(kind))
}

fn plays_in_the_background() -> bool {
    NSBundle::mainBundle()
        .objectForInfoDictionaryKey(ns_string!("UIBackgroundModes"))
        .and_then(|modes| modes.downcast::<NSArray>().ok())
        .is_some_and(|modes| modes.containsObject(ns_string!("audio")))
}

fn pause(remote: &Remote) {
    match remote.pause() {
        Ok(()) | Err(Refused::Unmounted | Refused::Closed) => (),
        Err(refused) => log::error!("the song did not stop for the system: {refused}"),
    }
}

fn watch_interruptions(remote: Remote) -> Observer {
    let name = unsafe { AVAudioSessionInterruptionNotification };
    Observer::listen(name, move |notice| match interruption_of(notice) {
        Some(AVAudioSessionInterruptionType::Began) => {
            log::info!("the system took the sound");
            pause(&remote);
        }
        Some(AVAudioSessionInterruptionType::Ended) => {
            log::info!("the system gave the sound back");
        }
        kind => log::error!("the system told of an interruption of no known type: {kind:?}"),
    })
}

fn watch_route(remote: Remote) -> Observer {
    let name = unsafe { AVAudioSessionRouteChangeNotification };
    Observer::listen(name, move |notice| {
        let reason = number(notice, unsafe { AVAudioSessionRouteChangeReasonKey });
        log::info!("the route of the audio session changed for the reason {reason:?}");
        if reason == Some(AVAudioSessionRouteChangeReason::OldDeviceUnavailable.0) {
            pause(&remote);
        }
    })
}

fn watch_background(remote: Remote) -> Observer {
    let name = unsafe { UIApplicationDidEnterBackgroundNotification };
    Observer::listen(Some(name), move |_| {
        log::info!("the app left the screen, where it may not play");
        pause(&remote);
    })
}

pub struct Interruptions {
    _taken: Observer,
    _rerouted: Observer,
    _hidden: Option<Observer>,
}

impl Interruptions {
    #[must_use]
    pub fn follow(remote: &Remote) -> Self {
        Self {
            _taken: watch_interruptions(remote.clone()),
            _rerouted: watch_route(remote.clone()),
            _hidden: (!plays_in_the_background()).then(|| watch_background(remote.clone())),
        }
    }
}
