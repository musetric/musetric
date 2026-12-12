use musetric_native_engine::apple::{
    coreaudio::{
        Device, PropertyListener, SYSTEM, Scope, channels, name, system_device, system_devices,
        transport, uid,
    },
    error::AudioError,
};
use objc2_core_audio::{
    AudioObjectPropertySelector, kAudioDeviceTransportTypeBluetooth,
    kAudioDeviceTransportTypeBluetoothLE, kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDevices, kAudioObjectUnknown,
};

use super::{BLUETOOTH_SUFFIX, Changed, Devices, Port};

const WATCHED: [AudioObjectPropertySelector; 3] = [
    kAudioHardwarePropertyDevices,
    kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice,
];

pub(super) struct Watch {
    _listener: PropertyListener<Changed>,
}

fn label(device: Device) -> Result<String, AudioError> {
    let label = name(device)?;
    let bluetooth = [
        kAudioDeviceTransportTypeBluetooth,
        kAudioDeviceTransportTypeBluetoothLE,
    ]
    .contains(&transport(device)?);
    Ok(if bluetooth {
        format!("{label}{BLUETOOTH_SUFFIX}")
    } else {
        label
    })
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
    let port = Port {
        id: uid(device)?,
        label: label(device)?,
    };
    Ok(Ports {
        input: has_input.then(|| port.clone()),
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
