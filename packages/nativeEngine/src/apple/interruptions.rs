#![expect(
    unsafe_code,
    reason = "the names and the keys of the system's notices are its variables; this module reads them and nothing else"
)]

use std::sync::{Arc, Weak};

use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionInterruptionNotification, AVAudioSessionInterruptionType,
    AVAudioSessionInterruptionTypeKey, AVAudioSessionRouteChangeNotification,
    AVAudioSessionRouteChangePreviousRouteKey, AVAudioSessionRouteChangeReason,
    AVAudioSessionRouteChangeReasonKey, AVAudioSessionRouteDescription,
};
use objc2_foundation::{
    NSArray, NSBundle, NSNotification, NSNotificationName, NSNumber, NSString, ns_string,
};
use objc2_ui_kit::{
    UIApplicationDidBecomeActiveNotification, UIApplicationDidEnterBackgroundNotification,
    UIApplicationWillResignActiveNotification,
};

use super::{
    observer::Observer,
    session::{is_gone, stream_has_turn},
};
use crate::{monitoring::Monitoring, remote::Remote};

fn number(notice: &NSNotification, key: Option<&'static NSString>) -> Option<usize> {
    let value = notice.userInfo()?.objectForKey(key?)?;
    Some(value.downcast_ref::<NSNumber>()?.as_usize())
}

pub(super) fn interruption_of(notice: &NSNotification) -> Option<AVAudioSessionInterruptionType> {
    let kind = number(notice, unsafe { AVAudioSessionInterruptionTypeKey })?;
    Some(AVAudioSessionInterruptionType(kind))
}

pub(super) fn route_change_of(notice: &NSNotification) -> Option<AVAudioSessionRouteChangeReason> {
    let reason = number(notice, unsafe { AVAudioSessionRouteChangeReasonKey })?;
    Some(AVAudioSessionRouteChangeReason(reason))
}

fn output_of(route: &AVAudioSessionRouteDescription) -> Option<String> {
    let output = unsafe { route.outputs() }.firstObject()?;
    Some(unsafe { output.UID() }.to_string())
}

fn previous_output(notice: &NSNotification) -> Option<String> {
    let key = unsafe { AVAudioSessionRouteChangePreviousRouteKey };
    let value = notice.userInfo()?.objectForKey(key?)?;
    output_of(value.downcast_ref::<AVAudioSessionRouteDescription>()?)
}

fn left_its_output(notice: &NSNotification) -> bool {
    let route = unsafe { AVAudioSession::sharedInstance().currentRoute() };
    let now = output_of(&route);
    previous_output(notice).is_none_or(|before| now != Some(before))
}

fn plays_in_the_background() -> bool {
    NSBundle::mainBundle()
        .objectForInfoDictionaryKey(ns_string!("UIBackgroundModes"))
        .and_then(|modes| modes.downcast::<NSArray>().ok())
        .is_some_and(|modes| modes.containsObject(ns_string!("audio")))
}

fn watch_interruptions(remote: Remote) -> Observer {
    let name = unsafe { AVAudioSessionInterruptionNotification };
    Observer::listen(name, move |notice| match interruption_of(notice) {
        Some(AVAudioSessionInterruptionType::Began) => {
            log::info!("the system took the sound");
            remote.pause_for_the_system();
        }
        Some(AVAudioSessionInterruptionType::Ended) => {
            log::info!("the system gave the sound back");
        }
        kind => log::error!("the system told of an interruption of no known type: {kind:?}"),
    })
}

fn watch_opening(remote: Remote) -> Observer {
    let name = unsafe { AVAudioSessionRouteChangeNotification };
    Observer::listen(name, move |notice| {
        let gone = is_gone(route_change_of(notice)) && left_its_output(notice);
        if gone && !stream_has_turn() {
            log::info!("the output in use went before another one sounded");
            remote.pause_for_the_system();
        }
    })
}

fn watch_background(remote: Remote) -> Observer {
    let name = unsafe { UIApplicationDidEnterBackgroundNotification };
    Observer::listen(Some(name), move |_| {
        log::info!("the app left the screen, where it may not play");
        remote.pause_for_the_system();
    })
}

fn follow_voice(
    name: &NSNotificationName,
    voice: &Weak<Monitoring>,
    tell: fn(&Monitoring),
) -> Observer {
    let followed = Weak::clone(voice);
    Observer::listen(Some(name), move |_| {
        if let Some(open) = followed.upgrade() {
            tell(&open);
        }
    })
}

fn watch_front(monitoring: &Arc<Monitoring>) -> [Observer; 3] {
    let voice = Arc::downgrade(monitoring);
    let covered = unsafe { UIApplicationWillResignActiveNotification };
    let left = unsafe { UIApplicationDidEnterBackgroundNotification };
    let front = unsafe { UIApplicationDidBecomeActiveNotification };
    [
        follow_voice(covered, &voice, |open| {
            log::info!("something covers the app");
            open.cover_app(true);
        }),
        follow_voice(left, &voice, |open| {
            log::info!("the app is in the background");
            open.leave_app(true);
        }),
        follow_voice(front, &voice, |open| {
            log::info!("the app is in front");
            open.leave_app(false);
            open.cover_app(false);
        }),
    ]
}

pub struct Interruptions {
    _taken: Observer,
    _gone: Observer,
    _hidden: Option<Observer>,
    _front: [Observer; 3],
}

impl Interruptions {
    #[must_use]
    pub fn follow(remote: &Remote, monitoring: &Arc<Monitoring>) -> Self {
        Self {
            _taken: watch_interruptions(remote.clone()),
            _gone: watch_opening(remote.clone()),
            _hidden: (!plays_in_the_background()).then(|| watch_background(remote.clone())),
            _front: watch_front(monitoring),
        }
    }
}
