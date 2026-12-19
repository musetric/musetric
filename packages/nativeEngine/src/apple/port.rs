use std::fmt;

use crate::{endpoint::EndpointKind, monitoring::OutputKind};

pub(super) const BLUETOOTH_KINDS: [&str; 3] =
    ["BluetoothA2DPOutput", "BluetoothHFP", "BluetoothLE"];
const SPEAKER_KINDS: [&str; 2] = ["Speaker", "Receiver"];
const BUILT_IN_KINDS: [&str; 2] = ["Speaker", "MicrophoneBuiltIn"];
const WORN_KINDS: [&str; 2] = ["Headphones", "HeadsetMic"];
const SAME_RATE: f64 = 0.5;
const SAME_LATENCY: f64 = 0.001;

pub(super) fn kind_of_output(kind: &str) -> OutputKind {
    if SPEAKER_KINDS.contains(&kind) {
        return OutputKind::Speaker;
    }
    if BLUETOOTH_KINDS.contains(&kind) {
        return OutputKind::Bluetooth;
    }
    match kind {
        "Headphones" => OutputKind::Wired,
        "USBAudio" => OutputKind::Usb,
        "HDMI" => OutputKind::Hdmi,
        _ => OutputKind::Other,
    }
}

pub(super) fn endpoint_kind(kind: &str) -> EndpointKind {
    if BUILT_IN_KINDS.contains(&kind) {
        return EndpointKind::BuiltIn;
    }
    if BLUETOOTH_KINDS.contains(&kind) {
        return EndpointKind::Bluetooth;
    }
    if WORN_KINDS.contains(&kind) {
        return EndpointKind::Worn;
    }
    EndpointKind::Other
}

#[derive(Clone, Debug)]
pub(super) struct Port {
    pub(super) kind: String,
    pub(super) id: String,
    pub(super) rate: f64,
    pub(super) latency: f64,
    pub(super) channels: isize,
}

impl Port {
    pub(super) fn is_built_in(&self) -> bool {
        endpoint_kind(&self.kind) == EndpointKind::BuiltIn
    }

    pub(super) fn stays(&self, now: Option<&Self>) -> bool {
        now.is_some_and(|port| {
            port.id == self.id
                && port.channels == self.channels
                && (port.rate - self.rate).abs() < SAME_RATE
                && (port.latency - self.latency).abs() < SAME_LATENCY
        })
    }
}

impl fmt::Display for Port {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{} at {} Hz with {} channels, {} s from the stamp",
            self.kind, self.rate, self.channels, self.latency
        )
    }
}

#[cfg(test)]
mod tests {
    use super::{Port, endpoint_kind, kind_of_output};
    use crate::{endpoint::EndpointKind, monitoring::OutputKind};

    #[test]
    fn marks_only_the_phones_loudspeaker_and_its_own_microphone_as_built_in() {
        let kinds = [
            ("Speaker", EndpointKind::BuiltIn),
            ("MicrophoneBuiltIn", EndpointKind::BuiltIn),
            ("Receiver", EndpointKind::Other),
            ("Headphones", EndpointKind::Worn),
            ("HeadsetMic", EndpointKind::Worn),
            ("BluetoothA2DPOutput", EndpointKind::Bluetooth),
            ("BluetoothHFP", EndpointKind::Bluetooth),
            ("BluetoothLE", EndpointKind::Bluetooth),
            ("USBAudio", EndpointKind::Other),
            ("AirPlay", EndpointKind::Other),
            ("CarAudio", EndpointKind::Other),
            ("LineIn", EndpointKind::Other),
        ];
        for (kind, expected) in kinds {
            assert_eq!(endpoint_kind(kind), expected, "{kind}");
        }
    }

    #[test]
    fn knows_headphones_by_the_kind_of_their_port() {
        let kinds = [
            ("Speaker", OutputKind::Speaker),
            ("Receiver", OutputKind::Speaker),
            ("Headphones", OutputKind::Wired),
            ("USBAudio", OutputKind::Usb),
            ("BluetoothA2DPOutput", OutputKind::Bluetooth),
            ("BluetoothHFP", OutputKind::Bluetooth),
            ("BluetoothLE", OutputKind::Bluetooth),
            ("HDMI", OutputKind::Hdmi),
            ("AirPlay", OutputKind::Other),
            ("LineOut", OutputKind::Other),
            ("CarAudio", OutputKind::Other),
        ];
        for (kind, expected) in kinds {
            assert_eq!(kind_of_output(kind), expected, "{kind}");
        }
    }

    fn speaker() -> Port {
        Port {
            kind: "Speaker".to_owned(),
            id: "Speaker".to_owned(),
            rate: 48_000.0,
            latency: 0.015_354,
            channels: 2,
        }
    }

    #[test]
    fn marks_the_route_on_the_loudspeaker_as_built_in() {
        assert!(speaker().is_built_in());
        let receiver = Port {
            kind: "Receiver".to_owned(),
            id: "Receiver".to_owned(),
            ..speaker()
        };
        assert!(!receiver.is_built_in());
    }

    #[test]
    fn stays_after_a_notice_that_changes_nothing_of_it() {
        assert!(speaker().stays(Some(&speaker())), "another category");
        let jitter = Port {
            latency: 0.015_4,
            ..speaker()
        };
        assert!(speaker().stays(Some(&jitter)));
    }

    #[test]
    fn is_lost_with_anything_that_the_stream_took_from_it() {
        let changes = [
            Port {
                id: "00:00".to_owned(),
                ..speaker()
            },
            Port {
                rate: 44_100.0,
                ..speaker()
            },
            Port {
                latency: 0.183,
                ..speaker()
            },
            Port {
                channels: 1,
                ..speaker()
            },
        ];
        for changed in changes {
            assert!(!speaker().stays(Some(&changed)), "{changed}");
            assert!(!changed.stays(Some(&speaker())), "back from {changed}");
        }
        assert!(!speaker().stays(None), "no output at all");
    }
}
