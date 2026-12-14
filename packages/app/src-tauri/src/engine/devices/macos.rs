use musetric_native_engine::apple::{
    coreaudio::{
        Device, PropertyListener, SYSTEM, Scope, channels, input_source, is_bluetooth, name,
        system_device, system_devices, transport, uid,
    },
    error::AudioError,
};
use objc2_core_audio::{
    AudioObjectPropertySelector, kAudioDeviceTransportTypeBuiltIn,
    kAudioDeviceTransportTypeVirtual, kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDevices, kAudioObjectUnknown,
};

use super::{BLUETOOTH_SUFFIX, Changed, Devices, Port, SourceKind};

const BUILT_IN: u32 = kAudioDeviceTransportTypeBuiltIn;
const VIRTUAL: u32 = kAudioDeviceTransportTypeVirtual;
const INTERNAL_MICROPHONE: u32 = u32::from_be_bytes(*b"imic");

const WATCHED: [AudioObjectPropertySelector; 3] = [
    kAudioHardwarePropertyDevices,
    kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice,
];

pub(super) struct Watch {
    _listener: PropertyListener<Changed>,
}

fn label(name: String, transport: u32) -> String {
    if is_bluetooth(transport) {
        format!("{name}{BLUETOOTH_SUFFIX}")
    } else {
        name
    }
}

fn source_kind(device: Device, transport: u32) -> SourceKind {
    match transport {
        found if is_bluetooth(found) => SourceKind::Bluetooth,
        VIRTUAL => SourceKind::Virtual,
        BUILT_IN if input_source(device).is_ok_and(|source| source == INTERNAL_MICROPHONE) => {
            SourceKind::BuiltIn
        }
        _ => SourceKind::Unknown,
    }
}

fn default_uid(selector: AudioObjectPropertySelector) -> Option<String> {
    system_device(selector)
        .ok()
        .filter(|device| *device != kAudioObjectUnknown)
        .and_then(|device| uid(device).ok())
}

struct Ports {
    input: Option<Port>,
    output: Option<Port>,
}

fn read_ports(device: Device) -> Result<Ports, AudioError> {
    let has_input = channels(device, Scope::Input)? > 0;
    let has_output = channels(device, Scope::Output)? > 0;
    if !has_input && !has_output {
        return Ok(Ports {
            input: None,
            output: None,
        });
    }
    let found_transport = transport(device)?;
    let port = Port {
        id: uid(device)?,
        label: label(name(device)?, found_transport),
        source_kind: None,
    };
    Ok(Ports {
        input: has_input.then(|| Port {
            source_kind: Some(source_kind(device, found_transport)),
            ..port.clone()
        }),
        output: has_output.then_some(port),
    })
}

pub(super) fn list() -> Result<Devices, String> {
    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    for device in system_devices().map_err(|error| error.to_string())? {
        match read_ports(device) {
            Ok(ports) => {
                inputs.extend(ports.input);
                outputs.extend(ports.output);
            }
            Err(error) => {
                log::warn!("could not read an audio device, so the list goes without it: {error}");
            }
        }
    }
    Ok(Devices {
        inputs,
        default_input: default_uid(kAudioHardwarePropertyDefaultInputDevice),
        outputs,
        default_output: default_uid(kAudioHardwarePropertyDefaultOutputDevice),
    })
}

pub(super) fn watch(on_change: Changed) -> Result<Watch, String> {
    Ok(Watch {
        _listener: PropertyListener::listen(SYSTEM, &WATCHED, on_change)
            .map_err(|error| error.to_string())?,
    })
}
