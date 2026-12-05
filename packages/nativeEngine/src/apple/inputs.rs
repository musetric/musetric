#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module reads the session's inputs behind safe wrappers"
)]

use objc2_avf_audio::{AVAudioSession, AVAudioSessionRouteChangeNotification};

use super::{error::AudioError, observer::Observer, session::keep_category};

pub struct InputPort {
    pub id: String,
    pub label: String,
}

pub struct Inputs {
    pub ports: Vec<InputPort>,
    pub current: Option<String>,
}

pub fn inputs() -> Result<Inputs, AudioError> {
    let session = unsafe { AVAudioSession::sharedInstance() };
    keep_category(&session)?;
    let ports = unsafe { session.availableInputs() }
        .map_or_default(|found| found.to_vec())
        .into_iter()
        .map(|port| InputPort {
            id: unsafe { port.UID() }.to_string(),
            label: unsafe { port.portName() }.to_string(),
        })
        .collect();
    let current = unsafe { session.currentRoute().inputs() }
        .firstObject()
        .map(|port| unsafe { port.UID() }.to_string());
    Ok(Inputs { ports, current })
}

pub struct InputsWatch {
    _changed: Observer,
}

pub fn watch_inputs(changed: impl Fn() + Send + Sync + 'static) -> InputsWatch {
    InputsWatch {
        _changed: Observer::listen(
            unsafe { AVAudioSessionRouteChangeNotification },
            move |_| {
                changed();
            },
        ),
    }
}
