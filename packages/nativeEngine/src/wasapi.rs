use std::{
    num::NonZeroI32,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering},
        mpsc::{self, RecvTimeoutError, Sender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use musetric_dsp::BoxedError;
use wasapi::{
    AudioClient, AudioClientProperties, AudioClock, AudioRenderClient, Device, DeviceEnumerator,
    DeviceEventCallbacks, DeviceEventRegistration, Direction, Handle, Role, SampleType,
    StreamCategory, StreamMode, TimingMode, WasapiError, WaveFormat, deinitialize, initialize_mta,
};
use windows::{
    Win32::{
        Foundation::{E_FAIL, ERROR_NOT_FOUND, S_FALSE},
        Media::Audio::{
            AUDCLNT_E_DEVICE_IN_USE, AUDCLNT_E_DEVICE_INVALIDATED,
            AUDCLNT_E_ENDPOINT_CREATE_FAILED, AUDCLNT_E_RESOURCES_INVALIDATED,
            AUDCLNT_E_SERVICE_NOT_RUNNING, AUDCLNT_E_UNSUPPORTED_FORMAT,
        },
    },
    core::HRESULT,
};

use crate::{
    output::{AudioThread, CHANNELS, Failure, Granted, Output, Position, SAMPLE_RATE},
    periods::{Gaps, frames_of, kept_frames, nanos_of, period_of},
    win32::{ProAudio, counter_nanos},
};

const STEREO: usize = CHANNELS as usize;
const SAMPLE_BITS: usize = 32;
const SAMPLE_BYTES: usize = size_of::<f32>();
const NANOS_PER_TICK: u64 = 100;
const WAIT_MS: u32 = 100;
const OPEN_WAIT: Duration = Duration::from_secs(5);
const AUDIO_THREAD: &str = "musetric-wasapi";
const THREAD_LOST: &str = "the audio thread stopped before it opened the device";
const DEFAULT_CHANGED: HRESULT = S_FALSE;
const NO_OUTPUT: HRESULT = ERROR_NOT_FOUND.to_hresult();

#[derive(Default)]
struct Shared {
    stopped: AtomicBool,
    kept_frames: AtomicU32,
    underruns: AtomicI32,
    position: Mutex<Option<Position>>,
}

pub struct Wasapi {
    granted: Granted,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<()>>,
}

impl Drop for Wasapi {
    fn drop(&mut self) {
        self.shared.stopped.store(true, Ordering::Release);
        if let Some(thread) = self.thread.take() {
            thread.join().ok();
        }
    }
}

impl Output for Wasapi {
    type Attempt = ();

    const ATTEMPTS: &'static [()] = &[()];

    fn clock_nanos() -> i64 {
        counter_nanos()
    }

    fn open(
        (): (),
        device: Option<&str>,
        audio: AudioThread,
        failure: Failure,
    ) -> Result<Self, String> {
        let shared = Arc::new(Shared::default());
        let held = Arc::clone(&shared);
        let chosen = device.map(str::to_owned);
        let (reply, opened) = mpsc::channel();
        let thread = thread::Builder::new()
            .name(AUDIO_THREAD.to_owned())
            .spawn(move || {
                let _apartment = Apartment::enter();
                let stream = Stream::open(chosen.as_deref(), held, audio, &failure);
                play(stream, &reply, &failure);
            })
            .map_err(|error| error.to_string())?;
        match opened.recv_timeout(OPEN_WAIT) {
            Ok(Ok(granted)) => Ok(Self {
                granted,
                shared,
                thread: Some(thread),
            }),
            Ok(Err(reason)) => {
                thread.join().ok();
                Err(reason)
            }
            Err(RecvTimeoutError::Disconnected) => Err(THREAD_LOST.to_owned()),
            Err(RecvTimeoutError::Timeout) => {
                shared.stopped.store(true, Ordering::Release);
                Err(format!(
                    "the device did not open within {} s",
                    OPEN_WAIT.as_secs()
                ))
            }
        }
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe(HRESULT(code.get()))
    }

    fn granted(&self) -> &Granted {
        &self.granted
    }

    fn position(&self) -> Option<Position> {
        self.shared.position.try_lock().ok().and_then(|held| *held)
    }

    fn underruns(&self) -> i32 {
        self.shared.underruns.load(Ordering::Relaxed)
    }

    fn widen(&mut self) -> Result<(), String> {
        if let Some(wider) = self.granted.wider_buffer() {
            self.granted.buffer_frames = wider;
            self.shared
                .kept_frames
                .store(wider.unsigned_abs(), Ordering::Relaxed);
        }
        Ok(())
    }
}

fn describe(code: HRESULT) -> String {
    let said = match code {
        DEFAULT_CHANGED => return "the system's default output changed".to_owned(),
        NO_OUTPUT => "no output is connected",
        AUDCLNT_E_DEVICE_INVALIDATED => "the device went away or changed its format",
        AUDCLNT_E_RESOURCES_INVALIDATED => "the system took the device's resources back",
        AUDCLNT_E_DEVICE_IN_USE => "another app holds the device for itself",
        AUDCLNT_E_ENDPOINT_CREATE_FAILED => "the device did not open",
        AUDCLNT_E_SERVICE_NOT_RUNNING => "the Windows audio service does not run",
        AUDCLNT_E_UNSUPPORTED_FORMAT => "the device does not mix in this format",
        _ => &code.message(),
    };
    format!("{said} ({:#010x})", code.0)
}

fn describe_opening(error: &BoxedError) -> String {
    match error.downcast_ref() {
        Some(WasapiError::Windows(found)) => describe(found.code()),
        _ => error.to_string(),
    }
}

fn report(failure: &Failure, code: HRESULT) {
    failure.report(NonZeroI32::new(code.0).unwrap_or(NonZeroI32::MIN));
}

fn code_of(error: &WasapiError) -> HRESULT {
    match error {
        WasapiError::Windows(found) => found.code(),
        _ => E_FAIL,
    }
}

fn watch_default(
    devices: &DeviceEnumerator,
    opened: Arc<OnceLock<String>>,
    failure: &Failure,
) -> Result<DeviceEventRegistration, WasapiError> {
    let held = failure.clone();
    let mut callbacks = DeviceEventCallbacks::new();
    callbacks.set_default_device_callback(move |direction, role, device| {
        let output = direction == Direction::Render && role == Role::Console;
        if output && device.is_some() && device.as_ref() != opened.get() {
            report(&held, DEFAULT_CHANGED);
        }
    });
    devices.register_notification_callback(callbacks)
}

struct Apartment;

impl Apartment {
    fn enter() -> Option<Self> {
        initialize_mta().is_ok().then_some(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        deinitialize();
    }
}

fn play(
    opened: Result<(Stream, Granted), BoxedError>,
    reply: &Sender<Result<Granted, String>>,
    failure: &Failure,
) {
    let mut stream = match opened {
        Ok((stream, granted)) => {
            reply.send(Ok(granted)).ok();
            stream
        }
        Err(error) => {
            reply.send(Err(describe_opening(&error))).ok();
            return;
        }
    };
    if let Err(error) = stream.play() {
        report(failure, code_of(&error));
    }
}

struct Stream {
    shared: Arc<Shared>,
    audio: AudioThread,
    client: AudioClient,
    event: Handle,
    writer: AudioRenderClient,
    clock: AudioClock,
    ticks_per_second: u64,
    period_nanos: i64,
    samples: Vec<f32>,
    bytes: Vec<u8>,
    written: i64,
    gaps: Gaps,
    _pro_audio: Option<ProAudio>,
    _watch: Option<DeviceEventRegistration>,
}

struct Opened {
    client: AudioClient,
    period: u32,
    way: String,
}

fn client_of(device: &Device) -> Result<AudioClient, WasapiError> {
    let client = device.get_iaudioclient()?;
    client.set_properties(AudioClientProperties::new().set_category(StreamCategory::Other))?;
    Ok(client)
}

fn open_smallest(device: &Device, format: &WaveFormat) -> Result<Opened, WasapiError> {
    let mut client = client_of(device)?;
    let period = client.get_shared_mode_engine_period(format)?.min;
    client.initialize_shared_audio_stream(format, TimingMode::Events, period)?;
    Ok(Opened {
        client,
        period,
        way: "the smallest period".to_owned(),
    })
}

fn open_converted(
    device: &Device,
    format: &WaveFormat,
    refused: &WasapiError,
) -> Result<Opened, BoxedError> {
    let mut client = client_of(device)?;
    let mode = StreamMode::EventsShared {
        autoconvert: true,
        buffer_duration_hns: 0,
    };
    client.initialize_client(format, Direction::Render, mode, None)?;
    let (duration, _) = client.get_device_period()?;
    let mix = client.get_mixformat()?;
    Ok(Opened {
        client,
        period: period_of(duration).ok_or("the device gave no period")?,
        way: format!(
            "converted to {} Hz of {} channels, since {}",
            mix.get_samplespersec(),
            mix.get_nchannels(),
            describe(code_of(refused))
        ),
    })
}

fn open_client(device: &Device) -> Result<Opened, BoxedError> {
    let format = WaveFormat::new(
        SAMPLE_BITS,
        SAMPLE_BITS,
        SampleType::Float,
        SAMPLE_RATE as usize,
        STEREO,
        None,
    );
    open_smallest(device, &format).or_else(|refused| open_converted(device, &format, &refused))
}

impl Stream {
    fn open(
        chosen: Option<&str>,
        shared: Arc<Shared>,
        audio: AudioThread,
        failure: &Failure,
    ) -> Result<(Self, Granted), BoxedError> {
        let devices = DeviceEnumerator::new()?;
        let opened = Arc::new(OnceLock::new());
        let (device, watch) = if let Some(id) = chosen {
            (devices.get_device(id)?, None)
        } else {
            let watch = watch_default(&devices, Arc::clone(&opened), failure).ok();
            (devices.get_default_device(Direction::Render)?, watch)
        };
        let device_id = device.get_id()?;
        opened.set(device_id.clone()).ok();
        let Opened {
            client,
            period,
            way,
        } = open_client(&device)?;
        let buffer = client.get_buffer_size()?;
        let kept = kept_frames(period, buffer).ok_or_else(|| {
            format!("the device's buffer of {buffer} frames holds no period of {period}")
        })?;
        let room = usize::try_from(buffer).unwrap_or(0) * STEREO;
        let pro_audio = ProAudio::of_this_thread().ok();
        let priority = if pro_audio.is_some() {
            ""
        } else {
            ", without Pro Audio"
        };
        shared.kept_frames.store(kept, Ordering::Relaxed);
        let mut stream = Self {
            shared,
            audio,
            event: client.set_get_eventhandle()?,
            writer: client.get_audiorenderclient()?,
            clock: client.get_audioclock()?,
            client,
            ticks_per_second: 0,
            period_nanos: nanos_of(period.into()),
            samples: vec![0.0; room],
            bytes: vec![0; room * SAMPLE_BYTES],
            written: 0,
            gaps: Gaps::default(),
            _pro_audio: pro_audio,
            _watch: watch,
        };
        stream.ticks_per_second = stream.clock.get_frequency()?;
        if stream.shared.stopped.load(Ordering::Acquire) {
            return Err("nobody waits for the device any more".into());
        }
        stream.write(kept)?;
        stream.client.start_stream()?;
        let granted = Granted {
            path: format!("WASAPI shared, {way}{priority}"),
            device_id,
            burst_frames: period.cast_signed(),
            buffer_frames: kept.cast_signed(),
            capacity_frames: (buffer / period * period).cast_signed(),
        };
        Ok((stream, granted))
    }

    fn play(&mut self) -> Result<(), WasapiError> {
        while !self.shared.stopped.load(Ordering::Acquire) {
            self.turn()?;
        }
        self.client.stop_stream()
    }

    fn turn(&mut self) -> Result<(), WasapiError> {
        match self.event.wait_for_event(WAIT_MS) {
            Ok(()) | Err(WasapiError::EventTimeout) => {}
            Err(error) => return Err(error),
        }
        let queued = self.client.get_current_padding()?;
        let kept = self.shared.kept_frames.load(Ordering::Relaxed);
        self.write(kept.saturating_sub(queued))?;
        let Some(position) = self.position()? else {
            return Ok(());
        };
        if self.gaps.follow(&position, self.period_nanos) {
            self.shared.underruns.fetch_add(1, Ordering::Relaxed);
        }
        if let Ok(mut held) = self.shared.position.try_lock() {
            *held = Some(position);
        }
        Ok(())
    }

    fn write(&mut self, frames: u32) -> Result<(), WasapiError> {
        let count = usize::try_from(frames).unwrap_or(0) * STEREO;
        let samples = &mut self.samples[..count];
        let bytes = &mut self.bytes[..count * SAMPLE_BYTES];
        self.audio.render(samples);
        for (target, sample) in bytes.as_chunks_mut().0.iter_mut().zip(samples) {
            *target = sample.to_le_bytes();
        }
        self.writer.write_to_device(bytes, None)?;
        self.written += i64::from(frames);
        Ok(())
    }

    fn position(&self) -> Result<Option<Position>, WasapiError> {
        let (ticks, counter) = self.clock.get_position()?;
        let heard = frames_of(ticks, self.ticks_per_second).filter(|found| *found > 0);
        Ok(heard.map(|frame| Position {
            frame,
            nanos: i64::try_from(counter * NANOS_PER_TICK).unwrap_or(i64::MAX),
            written: self.written,
            written_nanos: counter_nanos(),
        }))
    }
}
