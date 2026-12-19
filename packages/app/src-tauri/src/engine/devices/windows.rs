use std::{
    sync::{
        Arc,
        mpsc::{self, Receiver, SyncSender},
    },
    thread::{self, JoinHandle},
};

use musetric_native_engine::{EndpointKind, endpoint_kind};
use wasapi::{
    Device, DeviceEnumerator, DeviceEventCallbacks, DeviceEventRegistration, Direction, Role,
    WasapiError, deinitialize, initialize_mta,
};

use super::{BLUETOOTH_SUFFIX, Changed, Devices, Port, SourceKind};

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

fn source_kind(kind: EndpointKind) -> SourceKind {
    match kind {
        EndpointKind::BuiltIn => SourceKind::BuiltIn,
        EndpointKind::Bluetooth => SourceKind::Bluetooth,
        EndpointKind::Software => SourceKind::Virtual,
        EndpointKind::Worn => SourceKind::WiredHeadset,
        EndpointKind::Other => SourceKind::Unknown,
    }
}

fn port(device: &Device) -> Result<Port, WasapiError> {
    let id = device.get_id()?;
    let name = device.get_friendlyname()?;
    let kind = endpoint_kind(device)
        .inspect_err(|error| log::warn!("could not read what an audio device is: {error}"))
        .ok();
    Ok(Port {
        id,
        label: if kind == Some(EndpointKind::Bluetooth) {
            format!("{name}{BLUETOOTH_SUFFIX}")
        } else {
            name
        },
        source_kind: kind.map(source_kind),
    })
}

fn ports(enumerator: &DeviceEnumerator, direction: Direction) -> Result<Vec<Port>, WasapiError> {
    let collection = enumerator.get_device_collection(direction)?;
    let mut found = Vec::new();
    for device in &collection {
        found.push(port(&device?)?);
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
