use objc2_core_audio::{
    kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE,
    kAudioDeviceTransportTypeBuiltIn, kAudioDeviceTransportTypeHDMI, kAudioDeviceTransportTypeUSB,
    kAudioObjectUnknown, kAudioStreamTerminalTypeHeadphones, kAudioStreamTerminalTypeSpeaker,
};

use super::coreaudio::{Device, device_of_uid, output_source, output_terminal, transport};
use crate::monitoring::OutputKind;

const BUILT_IN: u32 = kAudioDeviceTransportTypeBuiltIn;
const USB: u32 = kAudioDeviceTransportTypeUSB;
const HDMI: u32 = kAudioDeviceTransportTypeHDMI;
const HEADPHONES_SOURCE: u32 = u32::from_be_bytes(*b"hdpn");
const SPEAKER_SOURCE: u32 = u32::from_be_bytes(*b"ispk");
const HEADPHONES: u32 = kAudioStreamTerminalTypeHeadphones;
const SPEAKER: u32 = kAudioStreamTerminalTypeSpeaker;
const USB_SPEAKER: u32 = 0x0301;
const USB_HEADPHONES: u32 = 0x0302;
const USB_HEADSET: u32 = 0x0402;

#[derive(Clone, Copy, Debug)]
struct Told {
    transport: Option<u32>,
    source: Option<u32>,
    terminal: Option<u32>,
}

impl Told {
    fn by(device: Device) -> Self {
        Self {
            transport: transport(device).ok(),
            source: output_source(device).ok(),
            terminal: output_terminal(device).ok(),
        }
    }

    fn kind(self) -> OutputKind {
        match self.transport {
            Some(found) if is_bluetooth(found) => OutputKind::Bluetooth,
            Some(BUILT_IN) => self.built_in_kind(),
            Some(USB) if self.terminal == Some(USB_HEADSET) => OutputKind::UsbHeadset,
            Some(USB) => OutputKind::Usb,
            Some(HDMI) => OutputKind::Hdmi,
            _ => OutputKind::Other,
        }
    }

    const fn built_in_kind(self) -> OutputKind {
        match (self.source, self.terminal) {
            (Some(HEADPHONES_SOURCE), _) | (None, Some(USB_HEADPHONES | HEADPHONES)) => {
                OutputKind::Wired
            }
            (Some(SPEAKER_SOURCE), _) | (None, Some(USB_SPEAKER | SPEAKER)) => OutputKind::Speaker,
            _ => OutputKind::Other,
        }
    }
}

#[must_use]
pub fn is_bluetooth(transport: u32) -> bool {
    [
        kAudioDeviceTransportTypeBluetooth,
        kAudioDeviceTransportTypeBluetoothLE,
    ]
    .contains(&transport)
}

#[must_use]
pub fn output_kind(device_uid: &str) -> Option<OutputKind> {
    let device = device_of_uid(device_uid)
        .ok()
        .filter(|found| *found != kAudioObjectUnknown)?;
    Some(Told::by(device).kind())
}

#[cfg(test)]
mod tests {
    use objc2_core_audio::{
        kAudioDeviceTransportTypeAggregate, kAudioDeviceTransportTypeAirPlay,
        kAudioDeviceTransportTypeDisplayPort, kAudioDeviceTransportTypeThunderbolt,
        kAudioDeviceTransportTypeUnknown, kAudioDeviceTransportTypeVirtual,
        kAudioStreamTerminalTypeLine,
    };

    use super::*;

    const LINE_SOURCE: u32 = u32::from_be_bytes(*b"line");
    const USB_LINE: u32 = 0x0603;
    const AUTO_AGGREGATE: u32 = u32::from_be_bytes(*b"fgrp");

    const fn told(transport: u32, source: Option<u32>, terminal: Option<u32>) -> Told {
        Told {
            transport: Some(transport),
            source,
            terminal,
        }
    }

    fn check(devices: &[(&str, Told, OutputKind)]) {
        for (name, device, expected) in devices {
            assert_eq!(device.kind(), *expected, "{name}: {device:x?}");
        }
    }

    #[test]
    fn tells_the_jack_from_the_speakers_of_the_same_mac() {
        check(&[
            (
                "the headphones of the jack",
                told(BUILT_IN, Some(HEADPHONES_SOURCE), Some(USB_HEADPHONES)),
                OutputKind::Wired,
            ),
            (
                "a jack that names only its terminal",
                told(BUILT_IN, None, Some(USB_HEADPHONES)),
                OutputKind::Wired,
            ),
            (
                "a jack that names its terminal in the letters of the HAL",
                told(BUILT_IN, None, Some(HEADPHONES)),
                OutputKind::Wired,
            ),
            (
                "the speakers",
                told(BUILT_IN, Some(SPEAKER_SOURCE), Some(USB_SPEAKER)),
                OutputKind::Speaker,
            ),
            (
                "speakers with the terminal of headphones",
                told(BUILT_IN, Some(SPEAKER_SOURCE), Some(USB_HEADPHONES)),
                OutputKind::Speaker,
            ),
            (
                "speakers that name only their terminal",
                told(BUILT_IN, None, Some(SPEAKER)),
                OutputKind::Speaker,
            ),
            (
                "a line output with the terminal of headphones",
                told(BUILT_IN, Some(LINE_SOURCE), Some(USB_HEADPHONES)),
                OutputKind::Other,
            ),
            (
                "a built-in output that names nothing more",
                told(BUILT_IN, None, None),
                OutputKind::Other,
            ),
        ]);
    }

    #[test]
    fn probes_every_usb_device_but_a_headset() {
        check(&[
            (
                "a headset",
                told(USB, None, Some(USB_HEADSET)),
                OutputKind::UsbHeadset,
            ),
            (
                "an interface with a line output",
                told(USB, None, Some(USB_LINE)),
                OutputKind::Usb,
            ),
            (
                "an interface with a line output in the letters of the HAL",
                told(USB, None, Some(kAudioStreamTerminalTypeLine)),
                OutputKind::Usb,
            ),
            (
                "USB speakers",
                told(USB, None, Some(USB_SPEAKER)),
                OutputKind::Usb,
            ),
            (
                "an adapter with a jack",
                told(USB, None, Some(USB_HEADPHONES)),
                OutputKind::Usb,
            ),
            (
                "a USB device that names no terminal",
                told(USB, None, None),
                OutputKind::Usb,
            ),
        ]);
    }

    #[test]
    fn takes_no_other_output_for_headphones() {
        let headphones = |transport| told(transport, Some(HEADPHONES_SOURCE), Some(USB_HEADSET));
        check(&[
            (
                "Bluetooth",
                headphones(kAudioDeviceTransportTypeBluetooth),
                OutputKind::Bluetooth,
            ),
            (
                "Bluetooth LE",
                headphones(kAudioDeviceTransportTypeBluetoothLE),
                OutputKind::Bluetooth,
            ),
            ("HDMI", headphones(HDMI), OutputKind::Hdmi),
            (
                "DisplayPort",
                headphones(kAudioDeviceTransportTypeDisplayPort),
                OutputKind::Other,
            ),
            (
                "AirPlay",
                headphones(kAudioDeviceTransportTypeAirPlay),
                OutputKind::Other,
            ),
            (
                "an aggregate",
                headphones(kAudioDeviceTransportTypeAggregate),
                OutputKind::Other,
            ),
            (
                "an aggregate of the system",
                headphones(AUTO_AGGREGATE),
                OutputKind::Other,
            ),
            (
                "a virtual device",
                headphones(kAudioDeviceTransportTypeVirtual),
                OutputKind::Other,
            ),
            (
                "a Thunderbolt interface",
                headphones(kAudioDeviceTransportTypeThunderbolt),
                OutputKind::Other,
            ),
            (
                "a device of an unknown transport",
                headphones(kAudioDeviceTransportTypeUnknown),
                OutputKind::Other,
            ),
            (
                "a device that names no transport",
                Told {
                    transport: None,
                    ..headphones(BUILT_IN)
                },
                OutputKind::Other,
            ),
            (
                "a device that says nothing about itself",
                Told {
                    transport: None,
                    source: None,
                    terminal: None,
                },
                OutputKind::Other,
            ),
        ]);
    }

    #[test]
    fn knows_no_kind_of_a_device_that_is_not_there() {
        assert_eq!(output_kind("no device of this Mac has this UID"), None);
    }
}
