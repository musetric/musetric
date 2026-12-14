use std::{
    sync::{
        Arc,
        mpsc::{self, Receiver, SyncSender},
    },
    thread::{self, JoinHandle},
};

use wasapi::{
    Device, DeviceEnumerator, DeviceEventCallbacks, DeviceEventRegistration, Direction, Role,
    WasapiError, deinitialize, initialize_mta,
};

use windows::Win32::Media::{
    Audio::{Headphones, Headset, Microphone},
    KernelStreaming::{ePortConnIntegratedDevice, ePortConnJack},
};

use self::endpoint::Endpoint;
use super::{BLUETOOTH_SUFFIX, Changed, Devices, Port, SourceKind};

const BLUETOOTH_BUS: &str = "BTH";
const USB_BUS: &str = "USB";
const SOFTWARE_BUS: &str = "ROOT";
const WATCH_THREAD: &str = "musetric-device-watch";
const THREAD_LOST: &str = "the watch of the audio devices stopped before it began";

pub(super) struct Watch {
    stop: Option<mpsc::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Watch {
    fn drop(&mut self) {
        drop(self.stop.take());
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            log::error!("the watch of the audio devices panicked");
        }
    }
}

fn in_com<T>(work: impl FnOnce() -> T) -> T {
    let initialized = initialize_mta().is_ok();
    let result = work();
    if initialized {
        deinitialize();
    }
    result
}

#[expect(
    unsafe_code,
    reason = "the wasapi crate reads neither the bus of a device, nor its form, nor its jack"
)]
mod endpoint {
    use std::ptr;

    use windows::{
        Win32::{
            Devices::FunctionDiscovery::PKEY_Device_EnumeratorName,
            Foundation::PROPERTYKEY,
            Media::{
                Audio::{
                    EndpointFormFactor, IDeviceTopology, IMMDevice, IMMDeviceEnumerator, IPart,
                    MMDeviceEnumerator, PKEY_AudioEndpoint_FormFactor,
                },
                KernelStreaming::{EPxcPortConnection, IKsJackDescription, KSJACK_DESCRIPTION},
            },
            System::Com::{
                CLSCTX_ALL, CoCreateInstance, STGM_READ, StructuredStorage::PROPVARIANT,
            },
        },
        core::{HSTRING, Interface, Result},
    };

    pub(super) struct Endpoint {
        device: IMMDevice,
        pub(super) bus: String,
    }

    fn property(device: &IMMDevice, key: &PROPERTYKEY) -> Result<PROPVARIANT> {
        unsafe { device.OpenPropertyStore(STGM_READ)?.GetValue(key) }
    }

    impl Endpoint {
        pub(super) fn find(id: &str) -> Result<Self> {
            let device = unsafe {
                let enumerator: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
                enumerator.GetDevice(&HSTRING::from(id))?
            };
            let bus = property(&device, &PKEY_Device_EnumeratorName)?.to_string();
            Ok(Self { device, bus })
        }

        pub(super) fn form(&self) -> Result<EndpointFormFactor> {
            let form = property(&self.device, &PKEY_AudioEndpoint_FormFactor)?;
            i32::try_from(&form).map(EndpointFormFactor)
        }

        pub(super) fn connection(&self) -> Result<EPxcPortConnection> {
            let mut jack = ptr::null_mut();
            let mut description = KSJACK_DESCRIPTION::default();
            unsafe {
                self.device
                    .Activate::<IDeviceTopology>(CLSCTX_ALL, None)?
                    .GetConnector(0)?
                    .GetConnectedTo()?
                    .cast::<IPart>()?
                    .Activate(CLSCTX_ALL.0, &IKsJackDescription::IID, Some(&raw mut jack))?;
                IKsJackDescription::from_raw(jack).GetJackDescription(0, &raw mut description)?;
            }
            Ok(description.PortConnection)
        }
    }
}

fn is_bluetooth(endpoint: &Endpoint) -> bool {
    endpoint.bus.starts_with(BLUETOOTH_BUS)
}

fn source_kind(endpoint: &Endpoint) -> Option<SourceKind> {
    if is_bluetooth(endpoint) {
        return Some(SourceKind::Bluetooth);
    }
    if endpoint.bus == SOFTWARE_BUS {
        return Some(SourceKind::Virtual);
    }
    let form = endpoint.form().ok()?;
    if form == Headset || form == Headphones {
        return Some(SourceKind::WiredHeadset);
    }
    if form != Microphone || endpoint.bus == USB_BUS {
        return Some(SourceKind::Unknown);
    }
    let connection = endpoint.connection().ok()?;
    if connection == ePortConnIntegratedDevice {
        return Some(SourceKind::BuiltIn);
    }
    (connection == ePortConnJack).then_some(SourceKind::Unknown)
}

fn port(device: &Device, direction: Direction) -> Result<Port, WasapiError> {
    let id = device.get_id()?;
    let name = device.get_friendlyname()?;
    let endpoint = Endpoint::find(&id)
        .inspect_err(|error| log::warn!("could not read the bus of an audio device: {error}"))
        .ok();
    Ok(Port {
        id,
        label: if endpoint.as_ref().is_some_and(is_bluetooth) {
            format!("{name}{BLUETOOTH_SUFFIX}")
        } else {
            name
        },
        source_kind: endpoint
            .filter(|_| direction == Direction::Capture)
            .and_then(|input| source_kind(&input)),
    })
}

fn ports(enumerator: &DeviceEnumerator, direction: Direction) -> Result<Vec<Port>, WasapiError> {
    let collection = enumerator.get_device_collection(direction)?;
    let mut found = Vec::new();
    for device in &collection {
        found.push(port(&device?, direction)?);
    }
    Ok(found)
}

fn default_id(enumerator: &DeviceEnumerator, direction: Direction) -> Option<String> {
    enumerator
        .get_default_device(direction)
        .and_then(|device| device.get_id())
        .ok()
}

fn read_devices() -> Result<Devices, WasapiError> {
    let enumerator = DeviceEnumerator::new()?;
    Ok(Devices {
        inputs: ports(&enumerator, Direction::Capture)?,
        default_input: default_id(&enumerator, Direction::Capture),
        outputs: ports(&enumerator, Direction::Render).unwrap_or_default(),
        default_output: default_id(&enumerator, Direction::Render),
    })
}

pub(super) fn list() -> Result<Devices, String> {
    in_com(read_devices).map_err(|error| error.to_string())
}

fn register(on_change: Changed) -> Result<DeviceEventRegistration, WasapiError> {
    let notify: Arc<dyn Fn() + Send + Sync> = Arc::from(on_change);
    let mut callbacks = DeviceEventCallbacks::new();
    let added = Arc::clone(&notify);
    callbacks.set_device_added_callback(move |_| added());
    let removed = Arc::clone(&notify);
    callbacks.set_device_removed_callback(move |_| removed());
    let state = Arc::clone(&notify);
    callbacks.set_device_state_callback(move |_, _| state());
    callbacks.set_default_device_callback(move |direction, role, _| {
        if direction == Direction::Capture
            || (direction == Direction::Render && role == Role::Console)
        {
            notify();
        }
    });
    DeviceEnumerator::new()?.register_notification_callback(callbacks)
}

fn hold_watch(on_change: Changed, ready: &SyncSender<Result<(), String>>, stopped: &Receiver<()>) {
    match register(on_change) {
        Ok(registration) => {
            let _ = ready.send(Ok(()));
            let _ = stopped.recv();
            drop(registration);
        }
        Err(error) => {
            let _ = ready.send(Err(error.to_string()));
        }
    }
}

pub(super) fn watch(on_change: Changed) -> Result<Watch, String> {
    let (stop, stopped) = mpsc::channel();
    let (ready_sender, ready) = mpsc::sync_channel(1);
    let thread = thread::Builder::new()
        .name(WATCH_THREAD.to_owned())
        .spawn(move || in_com(|| hold_watch(on_change, &ready_sender, &stopped)))
        .map_err(|error| error.to_string())?;
    let watch = Watch {
        stop: Some(stop),
        thread: Some(thread),
    };
    ready.recv().map_err(|_| THREAD_LOST.to_owned())??;
    Ok(watch)
}
