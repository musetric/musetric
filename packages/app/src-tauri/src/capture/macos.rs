use std::{
    mem,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use musetric_native_engine::apple::{
    clock::{current_host_time, host_time_ms},
    coreaudio::{
        Device, Input, InputProc, PropertyListener, SYSTEM, Scope, channels, input_device,
        input_format, name, system_device, system_devices, transport, uid,
    },
    error::AudioError,
};
use objc2_core_audio::{
    AudioObjectPropertySelector, kAudioDeviceTransportTypeBluetooth,
    kAudioDeviceTransportTypeBluetoothLE, kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDevices, kAudioObjectUnknown,
};
use objc2_core_audio_types::{AudioTimeStamp, AudioTimeStampFlags};

use super::{
    chunk::Packet,
    format::{Format, FormatFollower, FormatReader},
    system::{CaptureSystem, ChangeSink, Devices, OpenRequest, Opened, PacketSink, Port, clock_ms},
};

const BLUETOOTH_SUFFIX: &str = " (Bluetooth)";
const THREAD_LOST: &str = "the microphone thread could not start";
const CAPTURE_THREAD: &str = "musetric-microphone";
const DRAIN_INTERVAL: Duration = Duration::from_millis(10);
const BUFFERED_SECONDS: usize = 2;
const BUFFERED_MARKS: usize = 4096;
const CLOCK_PROBES: usize = 5;
const MS_PER_SECOND: f64 = 1000.0;
const WATCHED: [AudioObjectPropertySelector; 3] = [
    kAudioHardwarePropertyDevices,
    kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDefaultOutputDevice,
];

pub(crate) struct CoreAudio;

type Handler = Box<dyn Fn(&Input<'_>) + Send + Sync>;

pub(crate) struct CoreAudioStream {
    input: Option<InputProc<Handler>>,
    running: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for CoreAudioStream {
    fn drop(&mut self) {
        drop(self.input.take());
        self.running.store(false, Ordering::Release);
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            log::error!("the microphone thread panicked");
        }
    }
}

pub(crate) struct CoreAudioWatch {
    _listener: PropertyListener<ChangeSink>,
}

struct HostClock {
    offset_ms: f64,
}

impl HostClock {
    fn measure() -> Self {
        let mut narrowest = Duration::MAX;
        let mut offset_ms = 0.0;
        for _ in 0..CLOCK_PROBES {
            let before = Instant::now();
            let host = current_host_time();
            let after = Instant::now();
            if after - before < narrowest {
                narrowest = after - before;
                offset_ms = f64::midpoint(clock_ms(before), clock_ms(after)) - host_time_ms(host);
            }
        }
        Self { offset_ms }
    }

    fn to_ms(&self, host_time: u64) -> f64 {
        host_time_ms(host_time) + self.offset_ms
    }
}

struct Stamp {
    host_time: Option<u64>,
    sample_time: Option<f64>,
}

impl Stamp {
    fn of(time: &AudioTimeStamp) -> Self {
        Self {
            host_time: time
                .mFlags
                .contains(AudioTimeStampFlags::HostTimeValid)
                .then_some(time.mHostTime),
            sample_time: time
                .mFlags
                .contains(AudioTimeStampFlags::SampleTimeValid)
                .then_some(time.mSampleTime),
        }
    }

    fn rate_until(&self, later: &Self) -> Option<f64> {
        let frames = later.sample_time? - self.sample_time?;
        let ms = host_time_ms(later.host_time?) - host_time_ms(self.host_time?);
        (frames > 0.0 && ms > 0.0).then(|| frames * MS_PER_SECOND / ms)
    }
}

struct Mark {
    frames: usize,
    captured: Stamp,
    received: Stamp,
    discontinuity: bool,
}

struct Batch {
    samples: Vec<f32>,
    marks: Vec<Mark>,
}

impl Batch {
    fn with_capacity(frames: usize) -> Self {
        Self {
            samples: Vec::with_capacity(frames),
            marks: Vec::with_capacity(BUFFERED_MARKS),
        }
    }

    fn has_room(&self, frames: usize) -> bool {
        self.samples.len() + frames <= self.samples.capacity()
            && self.marks.len() < self.marks.capacity()
    }

    fn send(&mut self, outlet: &mut Outlet) {
        let mut start = 0;
        for mark in &self.marks {
            let end = start + mark.frames;
            let format = outlet
                .formats
                .follow(mark.captured.rate_until(&mark.received));
            if let Some(samples) = self.samples.get(start..end) {
                (outlet.sink)(&Packet {
                    sample_rate: format.sample_rate,
                    capture_ms: mark
                        .captured
                        .host_time
                        .map(|host_time| outlet.clock.to_ms(host_time) - format.latency_ms),
                    discontinuity: mark.discontinuity,
                    samples,
                });
            }
            start = end;
        }
        self.samples.clear();
        self.marks.clear();
    }
}

struct Outlet {
    clock: HostClock,
    formats: FormatFollower,
    sink: PacketSink,
}

struct Pending {
    batch: Batch,
    next_sample_time: Option<f64>,
    lost: bool,
}

struct Ring {
    pending: Mutex<Pending>,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "one cycle of the device holds far fewer frames than f64 represents exactly"
)]
fn frames_as_f64(frames: usize) -> f64 {
    frames as f64
}

impl Ring {
    fn lock(&self) -> MutexGuard<'_, Pending> {
        self.pending.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write(&self, input: &Input<'_>) {
        let frames = input.samples.len() / input.channels;
        let captured = Stamp::of(input.time);
        let received = Stamp::of(input.now);
        let sample_time = captured.sample_time;
        let mut pending = self.lock();
        let skipped = sample_time
            .zip(pending.next_sample_time)
            .is_some_and(|(at, next)| (at - next).abs() > frames_as_f64(frames) / 2.0);
        pending.next_sample_time = sample_time.map(|at| at + frames_as_f64(frames));
        if !pending.batch.has_room(frames) {
            pending.lost = true;
            return;
        }
        let discontinuity = pending.lost || skipped;
        pending.lost = false;
        pending.batch.samples.extend(
            input
                .samples
                .iter()
                .step_by(input.channels)
                .take(frames)
                .copied(),
        );
        pending.batch.marks.push(Mark {
            frames,
            captured,
            received,
            discontinuity,
        });
    }

    fn drain(&self, outlet: &mut Outlet, running: &AtomicBool, frames: usize) {
        let mut taken = Batch::with_capacity(frames);
        while running.load(Ordering::Acquire) {
            thread::sleep(DRAIN_INTERVAL);
            mem::swap(&mut self.lock().batch, &mut taken);
            taken.send(outlet);
        }
    }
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

fn read_devices() -> Result<Devices, AudioError> {
    let mut inputs = Vec::new();
    let mut outputs = Vec::new();
    for device in system_devices()? {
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
        outputs: Some(outputs),
        default_output: default_uid(kAudioHardwarePropertyDefaultOutputDevice),
    })
}

fn read_format(device: Device) -> Result<Format, String> {
    let format = input_format(device).map_err(|error| error.to_string())?;
    Ok(Format {
        sample_rate: format.whole_hertz().map_err(|error| error.to_string())?,
        latency_ms: f64::from(format.latency_frames) * MS_PER_SECOND / format.sample_rate,
    })
}

impl CaptureSystem for CoreAudio {
    type Stream = CoreAudioStream;
    type Watch = CoreAudioWatch;

    fn devices() -> Result<Devices, String> {
        read_devices().map_err(|error| error.to_string())
    }

    fn open(request: OpenRequest, sink: PacketSink) -> Result<Opened<CoreAudioStream>, String> {
        crate::ask_microphone_permission()?;
        let device =
            input_device(request.device_id.as_deref()).map_err(|error| error.to_string())?;
        let device_id = uid(device).map_err(|error| error.to_string())?;
        let format = read_format(device)?;
        let frames = format.sample_rate as usize * BUFFERED_SECONDS;
        let ring = Arc::new(Ring {
            pending: Mutex::new(Pending {
                batch: Batch::with_capacity(frames),
                next_sample_time: None,
                lost: false,
            }),
        });
        let read_again: FormatReader = Box::new(move || read_format(device));
        let mut outlet = Outlet {
            clock: HostClock::measure(),
            formats: FormatFollower::new(format, read_again),
            sink,
        };
        let running = Arc::new(AtomicBool::new(true));
        let drained = Arc::clone(&ring);
        let draining = Arc::clone(&running);
        let thread = thread::Builder::new()
            .name(CAPTURE_THREAD.to_owned())
            .spawn(move || drained.drain(&mut outlet, &draining, frames))
            .map_err(|_| THREAD_LOST.to_owned())?;
        let mut stream = CoreAudioStream {
            input: None,
            running,
            thread: Some(thread),
        };
        let handler: Handler = Box::new(move |input| ring.write(input));
        stream.input = Some(InputProc::start(device, handler).map_err(|error| error.to_string())?);
        Ok(Opened {
            stream,
            device_id,
            sample_rate: format.sample_rate,
            raw: true,
        })
    }

    fn watch(on_change: ChangeSink) -> Result<CoreAudioWatch, String> {
        Ok(CoreAudioWatch {
            _listener: PropertyListener::listen(SYSTEM, &WATCHED, on_change)
                .map_err(|error| error.to_string())?,
        })
    }
}
