#![expect(
    unsafe_code,
    reason = "AVFAudio has only an Objective-C interface; this module reads the session's ports behind safe wrappers"
)]

use std::sync::Arc;
#[cfg(feature = "measure")]
use std::sync::Mutex;

use objc2::rc::Retained;
use objc2_avf_audio::{
    AVAudioSession, AVAudioSessionPortDescription, AVAudioSessionRouteChangeNotification,
};
use objc2_foundation::{NSNotificationCenter, NSString};

use super::{
    error::AudioError,
    observer::Observer,
    port::{BLUETOOTH_KINDS, endpoint_kind, kind_of_output},
    session::keep_category,
};
use crate::{endpoint::EndpointKind, monitoring::OutputKind};

const BLUETOOTH_SUFFIX: &str = " (Bluetooth)";
const ACTIVATED: &str = "MusetricAudioSessionActivated";

#[cfg(feature = "measure")]
static SIMULATED: Mutex<Option<OutputKind>> = Mutex::new(None);

#[cfg(feature = "measure")]
pub fn simulate_output_kind(kind: Option<OutputKind>) {
    if let Ok(mut simulated) = SIMULATED.lock() {
        *simulated = kind;
    }
}

#[cfg(feature = "measure")]
pub(super) fn simulated_output_kind() -> Option<OutputKind> {
    SIMULATED.lock().ok().and_then(|simulated| *simulated)
}

pub struct SessionPort {
    pub id: String,
    pub label: String,
    pub kind: EndpointKind,
    pub output_kind: OutputKind,
}

pub struct Ports {
    pub inputs: Vec<SessionPort>,
    pub current_input: Option<String>,
    pub outputs: Vec<SessionPort>,
}

fn port_of(port: &AVAudioSessionPortDescription) -> SessionPort {
    let name = unsafe { port.portName() }.to_string();
    let kind = unsafe { port.portType() }.to_string();
    SessionPort {
        id: unsafe { port.UID() }.to_string(),
        label: if BLUETOOTH_KINDS.contains(&kind.as_str()) {
            format!("{name}{BLUETOOTH_SUFFIX}")
        } else {
            name
        },
        kind: endpoint_kind(&kind),
        output_kind: kind_of_output(&kind),
    }
}

pub fn list() -> Result<Ports, AudioError> {
    let session = unsafe { AVAudioSession::sharedInstance() };
    keep_category(&session)?;
    let route = unsafe { session.currentRoute() };
    let inputs = unsafe { session.availableInputs() }
        .map_or_default(|found| found.to_vec())
        .iter()
        .map(|port| port_of(port))
        .collect();
    let current_input = unsafe { route.inputs() }
        .firstObject()
        .map(|port| unsafe { port.UID() }.to_string());
    let outputs = unsafe { route.outputs() }
        .to_vec()
        .iter()
        .map(|port| port_of(port))
        .collect();
    Ok(Ports {
        inputs,
        current_input,
        outputs,
    })
}

#[must_use]
pub fn output_kind(id: &str) -> Option<OutputKind> {
    let session = unsafe { AVAudioSession::sharedInstance() };
    let route = unsafe { session.currentRoute() };
    unsafe { route.outputs() }
        .to_vec()
        .iter()
        .find(|port| unsafe { port.UID() }.to_string() == id)
        .map(|port| kind_of_output(&unsafe { port.portType() }.to_string()))
}

#[must_use]
pub fn current_output_kind() -> Option<OutputKind> {
    let session = unsafe { AVAudioSession::sharedInstance() };
    let route = unsafe { session.currentRoute() };
    unsafe { route.outputs() }
        .firstObject()
        .map(|port| kind_of_output(&unsafe { port.portType() }.to_string()))
}

fn activated() -> Retained<NSString> {
    NSString::from_str(ACTIVATED)
}

pub(super) fn tell_activated() {
    unsafe {
        NSNotificationCenter::defaultCenter().postNotificationName_object(&activated(), None);
    }
}

pub struct PortsWatch {
    _routed: Observer,
    _activated: Observer,
}

pub fn watch(changed: impl Fn() + Send + Sync + 'static) -> PortsWatch {
    let routed = Arc::new(changed);
    let active = Arc::clone(&routed);
    PortsWatch {
        _routed: Observer::listen(
            unsafe { AVAudioSessionRouteChangeNotification },
            move |_| routed(),
        ),
        _activated: Observer::listen(Some(&activated()), move |_| active()),
    }
}
