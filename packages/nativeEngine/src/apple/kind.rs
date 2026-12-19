use crate::endpoint::EndpointKind;

pub(super) const BUILT_IN: u32 = u32::from_be_bytes(*b"bltn");
const VIRTUAL: u32 = u32::from_be_bytes(*b"virt");
const BLUETOOTH: [u32; 2] = [u32::from_be_bytes(*b"blue"), u32::from_be_bytes(*b"blea")];
const SPEAKER: u32 = u32::from_be_bytes(*b"ispk");
const HEADPHONES: u32 = u32::from_be_bytes(*b"hdpn");
const MICROPHONE: u32 = u32::from_be_bytes(*b"imic");
const HEADSET_MICROPHONE: u32 = u32::from_be_bytes(*b"emic");

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Output,
    Input,
}

pub(super) fn of_device(transport: u32, source: Option<u32>, side: Side) -> EndpointKind {
    if BLUETOOTH.contains(&transport) {
        return EndpointKind::Bluetooth;
    }
    if transport == VIRTUAL {
        return EndpointKind::Software;
    }
    if transport != BUILT_IN {
        return EndpointKind::Other;
    }
    match (side, source) {
        (Side::Output, Some(SPEAKER)) | (Side::Input, Some(MICROPHONE)) => EndpointKind::BuiltIn,
        (Side::Output, Some(HEADPHONES)) | (Side::Input, Some(HEADSET_MICROPHONE)) => {
            EndpointKind::Worn
        }
        _ => EndpointKind::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::{Side, of_device};
    use crate::endpoint::EndpointKind;

    fn code(name: [u8; 4]) -> u32 {
        u32::from_be_bytes(name)
    }

    #[test]
    fn tells_a_macs_own_speakers_and_microphone_by_their_sources() {
        let built_in = code(*b"bltn");
        assert_eq!(
            of_device(built_in, Some(code(*b"ispk")), Side::Output),
            EndpointKind::BuiltIn
        );
        assert_eq!(
            of_device(built_in, Some(code(*b"imic")), Side::Input),
            EndpointKind::BuiltIn
        );
    }

    #[test]
    fn keeps_every_other_device_apart_from_the_built_in_one() {
        let built_in = code(*b"bltn");
        let cases = [
            (
                of_device(built_in, Some(code(*b"hdpn")), Side::Output),
                EndpointKind::Worn,
            ),
            (
                of_device(built_in, Some(code(*b"emic")), Side::Input),
                EndpointKind::Worn,
            ),
            (
                of_device(built_in, Some(code(*b"ispk")), Side::Input),
                EndpointKind::Other,
            ),
            (
                of_device(built_in, Some(code(*b"imic")), Side::Output),
                EndpointKind::Other,
            ),
            (
                of_device(built_in, Some(code(*b"spdf")), Side::Output),
                EndpointKind::Other,
            ),
            (of_device(built_in, None, Side::Output), EndpointKind::Other),
            (
                of_device(code(*b"usb "), Some(code(*b"ispk")), Side::Output),
                EndpointKind::Other,
            ),
            (
                of_device(code(*b"hdmi"), None, Side::Output),
                EndpointKind::Other,
            ),
            (
                of_device(code(*b"grup"), Some(code(*b"ispk")), Side::Output),
                EndpointKind::Other,
            ),
            (
                of_device(code(*b"blue"), None, Side::Output),
                EndpointKind::Bluetooth,
            ),
            (
                of_device(code(*b"blea"), None, Side::Input),
                EndpointKind::Bluetooth,
            ),
            (
                of_device(code(*b"virt"), None, Side::Input),
                EndpointKind::Software,
            ),
        ];
        for (index, (found, expected)) in cases.into_iter().enumerate() {
            assert_eq!(found, expected, "case {index}");
        }
    }
}
