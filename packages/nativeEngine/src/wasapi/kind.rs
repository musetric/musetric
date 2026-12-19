#![expect(
    unsafe_code,
    reason = "the wasapi crate reads neither the bus of an endpoint, nor its form, nor its jacks"
)]

use std::ptr;

use wasapi::{Device, Direction};
use windows::{
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_EnumeratorName,
        Foundation::PROPERTYKEY,
        Media::{
            Audio::{
                EndpointFormFactor, Headphones, Headset, IDeviceTopology, IMMDevice, IPart,
                Microphone, PKEY_AudioEndpoint_FormFactor, Speakers,
            },
            KernelStreaming::{
                EPxcPortConnection, IKsJackDescription, KSJACK_DESCRIPTION,
                ePortConnIntegratedDevice,
            },
        },
        System::Com::{CLSCTX_ALL, STGM_READ, StructuredStorage::PROPVARIANT},
    },
    core::{Interface, Result},
};

const BLUETOOTH_BUS: &str = "BTH";
const USB_BUS: &str = "USB";
const SOFTWARE_BUSES: [&str; 2] = ["ROOT", "SWD"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EndpointKind {
    BuiltIn,
    Bluetooth,
    Software,
    Worn,
    Other,
}

fn property(device: &IMMDevice, key: &PROPERTYKEY) -> Result<PROPVARIANT> {
    unsafe { device.OpenPropertyStore(STGM_READ)?.GetValue(key) }
}

fn form(device: &IMMDevice) -> Result<EndpointFormFactor> {
    let form = property(device, &PKEY_AudioEndpoint_FormFactor)?;
    i32::try_from(&form).map(EndpointFormFactor)
}

fn jacks(device: &IMMDevice) -> Result<Vec<EPxcPortConnection>> {
    let mut jack = ptr::null_mut();
    let description = unsafe {
        device
            .Activate::<IDeviceTopology>(CLSCTX_ALL, None)?
            .GetConnector(0)?
            .GetConnectedTo()?
            .cast::<IPart>()?
            .Activate(CLSCTX_ALL.0, &IKsJackDescription::IID, Some(&raw mut jack))?;
        IKsJackDescription::from_raw(jack)
    };
    let count = unsafe { description.GetJackCount() }?;
    (0..count)
        .map(|index| {
            let mut found = KSJACK_DESCRIPTION::default();
            unsafe { description.GetJackDescription(index, &raw mut found) }?;
            Ok(found.PortConnection)
        })
        .collect()
}

fn kind_of(
    bus: &str,
    told: Option<EndpointFormFactor>,
    own: EndpointFormFactor,
    jacks: impl FnOnce() -> Option<Vec<EPxcPortConnection>>,
) -> EndpointKind {
    if bus.starts_with(BLUETOOTH_BUS) {
        return EndpointKind::Bluetooth;
    }
    if SOFTWARE_BUSES.contains(&bus) {
        return EndpointKind::Software;
    }
    let Some(form) = told else {
        return EndpointKind::Other;
    };
    if form == Headphones || form == Headset {
        return EndpointKind::Worn;
    }
    let integrated = || {
        jacks().is_some_and(|found| {
            !found.is_empty()
                && found
                    .iter()
                    .all(|connection| *connection == ePortConnIntegratedDevice)
        })
    };
    if form == own && bus != USB_BUS && integrated() {
        EndpointKind::BuiltIn
    } else {
        EndpointKind::Other
    }
}

pub fn endpoint_kind(device: &Device) -> Result<EndpointKind> {
    let endpoint = device.as_immdevice();
    let bus = property(endpoint, &PKEY_Device_EnumeratorName)?.to_string();
    let own = match device.get_direction() {
        Direction::Render => Speakers,
        Direction::Capture => Microphone,
    };
    Ok(kind_of(&bus, form(endpoint).ok(), own, || {
        jacks(endpoint)
            .inspect_err(|error| log::info!("an endpoint tells no jack: {error}"))
            .ok()
    }))
}

pub(super) fn is_built_in(device: &Device) -> bool {
    endpoint_kind(device)
        .inspect_err(|error| log::warn!("an endpoint tells not what it is: {error}"))
        .is_ok_and(|kind| kind == EndpointKind::BuiltIn)
}

#[cfg(test)]
mod tests {
    use windows::Win32::Media::{
        Audio::{EndpointFormFactor, Headphones, LineLevel, Microphone, Speakers},
        KernelStreaming::{
            EPxcPortConnection, ePortConnBothIntegratedAndJack, ePortConnIntegratedDevice,
            ePortConnJack, ePortConnUnknown,
        },
    };

    use super::{EndpointKind, kind_of};

    fn kind(
        bus: &str,
        form: EndpointFormFactor,
        own: EndpointFormFactor,
        jacks: Option<&[EPxcPortConnection]>,
    ) -> EndpointKind {
        kind_of(bus, Some(form), own, || jacks.map(<[_]>::to_vec))
    }

    #[test]
    fn tells_a_laptops_own_speaker_and_microphone_by_their_integrated_jacks() {
        let integrated = Some(&[ePortConnIntegratedDevice][..]);
        assert_eq!(
            kind("HDAUDIO", Speakers, Speakers, integrated),
            EndpointKind::BuiltIn
        );
        assert_eq!(
            kind("HDAUDIO", Microphone, Microphone, integrated),
            EndpointKind::BuiltIn
        );
    }

    #[test]
    fn keeps_every_other_endpoint_apart_from_the_built_in_one() {
        let jack = Some(&[ePortConnJack][..]);
        let integrated = Some(&[ePortConnIntegratedDevice][..]);
        let cases = [
            (
                kind("HDAUDIO", Headphones, Speakers, jack),
                EndpointKind::Worn,
            ),
            (
                kind("HDAUDIO", Microphone, Microphone, jack),
                EndpointKind::Other,
            ),
            (
                kind("FOCUSRITEUSB", Speakers, Speakers, jack),
                EndpointKind::Other,
            ),
            (
                kind("USB", Microphone, Microphone, integrated),
                EndpointKind::Other,
            ),
            (
                kind("BTHENUM", Speakers, Speakers, Some(&[ePortConnUnknown][..])),
                EndpointKind::Bluetooth,
            ),
            (
                kind("SWD", Speakers, Speakers, integrated),
                EndpointKind::Software,
            ),
            (
                kind("ROOT", Microphone, Microphone, integrated),
                EndpointKind::Software,
            ),
            (
                kind("HDAUDIO", LineLevel, Speakers, integrated),
                EndpointKind::Other,
            ),
            (
                kind("HDAUDIO", Microphone, Speakers, integrated),
                EndpointKind::Other,
            ),
            (
                kind("HDAUDIO", Speakers, Speakers, None),
                EndpointKind::Other,
            ),
            (
                kind("HDAUDIO", Speakers, Speakers, Some(&[])),
                EndpointKind::Other,
            ),
            (
                kind(
                    "HDAUDIO",
                    Speakers,
                    Speakers,
                    Some(&[ePortConnIntegratedDevice, ePortConnBothIntegratedAndJack]),
                ),
                EndpointKind::Other,
            ),
        ];
        for (index, (found, expected)) in cases.into_iter().enumerate() {
            assert_eq!(found, expected, "case {index}");
        }
    }

    #[test]
    fn calls_an_endpoint_of_unknown_form_other() {
        let integrated = || Some(vec![ePortConnIntegratedDevice]);
        assert_eq!(
            kind_of("HDAUDIO", None, Speakers, integrated),
            EndpointKind::Other
        );
    }
}
