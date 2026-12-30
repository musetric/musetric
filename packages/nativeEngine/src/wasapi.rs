mod failure;
mod kind;
mod microphone;
mod speaker;
mod volume;

use std::{
    num::NonZeroI32,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering},
        mpsc::{self, Sender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

use musetric_dsp::{BoxedError, player::Load};
use wasapi::{
    AudioClient, AudioClientProperties, AudioClock, AudioRenderClient, Device, DeviceEnumerator,
    DeviceEventCallbacks, DeviceEventRegistration, DeviceState, Direction, Handle, Role,
    SampleType, StreamCategory, StreamMode, StreamOption, TimingMode, WasapiError, WaveFormat,
    deinitialize, initialize_mta,
};
use windows::{
    Win32::Foundation::{E_FAIL, ERROR_DEVICE_NOT_CONNECTED, S_FALSE},
    core::HRESULT,
};

use failure::{describe_any, describe_code, describe_error, describe_refusal};
pub use kind::endpoint_kind;
pub use microphone::WasapiInput;
use speaker::{name_of, speaker_processing};
pub use volume::SystemVolume;

use crate::{
    output::{
        AudioThread, CHANNELS, DEFAULT_OUTPUT_CHANGED, Failure, Granted, Output, Position,
        SAMPLE_RATE, VolumeTurn,
    },
    periods::{Calm, Gaps, Lead, frames_in, frames_of, kept_frames, nanos_of, period_of},
    route::DeviceChange,
    win32::{ProAudio, counter_nanos},
};

const STEREO: usize = CHANNELS as usize;
const SAMPLE_BITS: usize = 32;
const SAMPLE_BYTES: usize = size_of::<f32>();
const NANOS_PER_TICK: u64 = 100;
const WAIT_MS: u32 = 100;
const AUDIO_THREAD: &str = "musetric-wasapi";
const THREAD_LOST: &str = "the audio thread stopped before it opened the device";
const DEFAULT_CHANGED: NonZeroI32 = NonZeroI32::new(S_FALSE.0).unwrap();
const GONE: NonZeroI32 =
    NonZeroI32::new(HRESULT::from_win32(ERROR_DEVICE_NOT_CONNECTED.0).0).unwrap();
const REST: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
pub enum Attempt {
    SmallestPeriod,
    Converted,
}

#[derive(Default)]
struct Shared {
    stopped: AtomicBool,
    kept_frames: AtomicU32,
    underruns: AtomicI32,
    position: Mutex<Option<Position>>,
}

pub struct Wasapi {
    granted: Granted,
    built_in: bool,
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
    type Attempt = Attempt;

    const ATTEMPTS: &'static [Attempt] = &[Attempt::SmallestPeriod, Attempt::Converted];

    const REST: Option<Duration> = Some(REST);

    const VOLUME_TURN: Option<VolumeTurn> = Some(VolumeTurn::OverSounding(0.0));

    fn clock_nanos() -> i64 {
        counter_nanos()
    }

    fn open(
        attempt: Attempt,
        device_id: Option<&str>,
        audio: AudioThread,
        failure: Failure,
    ) -> Result<Self, String> {
        let shared = Arc::new(Shared::default());
        let held = Arc::clone(&shared);
        let chosen = device_id.map(str::to_owned);
        let (report, opened) = mpsc::channel();
        let thread = thread::Builder::new()
            .name(AUDIO_THREAD.to_owned())
            .spawn(move || {
                let _apartment = Apartment::enter();
                let stream = Endpoint::find(chosen.as_deref(), &failure).and_then(|endpoint| {
                    let id = endpoint.device.get_id()?;
                    Stream::open(attempt, endpoint, held, audio)
                        .inspect_err(|_| report_gone(&id, &failure))
                });
                play(stream, &report, &failure);
            })
            .map_err(|error| error.to_string())?;
        let reply = opened.recv().map_err(|_| THREAD_LOST.to_owned()).flatten();
        match reply {
            Ok(granted) => Ok(Self {
                built_in: granted.device_id.as_deref().is_some_and(is_built_in),
                granted,
                shared,
                thread: Some(thread),
            }),
            Err(reason) => {
                thread.join().ok();
                Err(reason)
            }
        }
    }

    fn has_device(device_id: &str) -> bool {
        let _apartment = Apartment::enter();
        is_active(device_id).unwrap_or(false)
    }

    fn describe_failure(code: NonZeroI32) -> String {
        if code == DEFAULT_CHANGED {
            return DEFAULT_OUTPUT_CHANGED.to_owned();
        }
        describe("output", code)
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        let _apartment = Apartment::enter();
        if self.granted.device_id.as_deref().is_some_and(is_gone) {
            return DeviceChange::Gone;
        }
        Self::change_unopened(code)
    }

    fn change_unopened(code: NonZeroI32) -> DeviceChange {
        match code {
            GONE => DeviceChange::Gone,
            DEFAULT_CHANGED => DeviceChange::TakenOver,
            _ => DeviceChange::Unknown,
        }
    }

    fn granted(&self) -> &Granted {
        &self.granted
    }

    fn is_built_in_speaker(&self) -> bool {
        self.built_in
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

fn describe(stream: &str, code: NonZeroI32) -> String {
    format!(
        "the {stream}'s stream failed: {}",
        describe_code(HRESULT(code.get()))
    )
}

fn properties(raw: bool) -> AudioClientProperties {
    let properties = AudioClientProperties::new().set_category(StreamCategory::Other);
    if raw {
        properties.set_option(StreamOption::Raw)
    } else {
        properties
    }
}

fn raw_or_usual<T>(
    stream: &str,
    mut open: impl FnMut(bool) -> Result<T, WasapiError>,
) -> Result<(T, bool), WasapiError> {
    match open(true) {
        Ok(opened) => Ok((opened, true)),
        Err(refusal) => {
            let opened = open(false)?;
            log::warn!(
                "the {stream} opens without its raw mode: {}",
                describe_error(&refusal)
            );
            Ok((opened, false))
        }
    }
}

const fn mode_of(raw: bool) -> &'static str {
    if raw { "raw" } else { "normal" }
}

fn code_of(error: &WasapiError) -> NonZeroI32 {
    let code = match error {
        WasapiError::Windows(found) => found.code(),
        _ => E_FAIL,
    };
    NonZeroI32::new(code.0).unwrap_or(NonZeroI32::MIN)
}

fn is_active(device_id: &str) -> Result<bool, WasapiError> {
    let device = DeviceEnumerator::new()?.get_device(device_id)?;
    Ok(device.get_state()? == DeviceState::Active)
}

fn is_built_in(device_id: &str) -> bool {
    let _apartment = Apartment::enter();
    DeviceEnumerator::new()
        .and_then(|devices| devices.get_device(device_id))
        .inspect_err(|error| {
            log::warn!(
                "the output cannot tell whether it is the built-in speaker: {}",
                describe_error(error)
            );
        })
        .is_ok_and(|device| kind::is_built_in(&device))
}

fn is_gone(device_id: &str) -> bool {
    is_active(device_id).is_ok_and(|active| !active)
}

fn report_gone(device_id: &str, failure: &Failure) {
    if is_gone(device_id) {
        failure.report(GONE);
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
            held.report(DEFAULT_CHANGED);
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
    report: &Sender<Result<Granted, String>>,
    failure: &Failure,
) {
    let mut stream = match opened {
        Ok((stream, granted)) => {
            report.send(Ok(granted)).ok();
            stream
        }
        Err(error) => {
            report.send(Err(describe_any(error.as_ref()))).ok();
            return;
        }
    };
    if let Err(error) = stream.play() {
        failure.report(code_of(&error));
    }
}

struct Moment {
    frame: i64,
    nanos: i64,
}

struct Stream {
    shared: Arc<Shared>,
    audio: AudioThread,
    client: AudioClient,
    event: Handle,
    writer: AudioRenderClient,
    clock: AudioClock,
    ticks_per_second: u64,
    period: u32,
    samples: Vec<f32>,
    bytes: Vec<u8>,
    written: i64,
    restarted_at: i64,
    gaps: Gaps,
    lead: Lead,
    calm: Calm,
    _pro_audio: Option<ProAudio>,
    _watch: Option<DeviceEventRegistration>,
}

fn initialize(attempt: Attempt, client: &mut AudioClient) -> Result<Option<u32>, WasapiError> {
    let format = WaveFormat::new(
        SAMPLE_BITS,
        SAMPLE_BITS,
        SampleType::Float,
        SAMPLE_RATE as usize,
        STEREO,
        None,
    );
    match attempt {
        Attempt::SmallestPeriod => {
            let periods = client.get_shared_mode_engine_period(&format)?;
            client.initialize_shared_audio_stream(&format, TimingMode::Events, periods.min)?;
            Ok(Some(periods.min))
        }
        Attempt::Converted => {
            client.initialize_client(
                &format,
                Direction::Render,
                StreamMode::EventsShared {
                    autoconvert: true,
                    buffer_duration_hns: 0,
                },
                None,
            )?;
            let (duration, _) = client.get_device_period()?;
            Ok(period_of(duration))
        }
    }
}

struct Endpoint {
    device: Device,
    watch: Option<DeviceEventRegistration>,
}

impl Endpoint {
    fn find(chosen: Option<&str>, failure: &Failure) -> Result<Self, BoxedError> {
        let devices = DeviceEnumerator::new()?;
        let opened = Arc::new(OnceLock::new());
        let (device, watch) = if let Some(id) = chosen {
            (devices.get_device(id)?, None)
        } else {
            let watch = watch_default(&devices, Arc::clone(&opened), failure)
                .inspect_err(|error| {
                    log::warn!(
                        "the output does not follow the default: {}",
                        describe_error(error)
                    );
                })
                .ok();
            (devices.get_default_device(Direction::Render)?, watch)
        };
        opened.set(device.get_id()?).ok();
        Ok(Self { device, watch })
    }
}

impl Stream {
    fn open(
        attempt: Attempt,
        endpoint: Endpoint,
        shared: Arc<Shared>,
        audio: AudioThread,
    ) -> Result<(Self, Granted), BoxedError> {
        let Endpoint { device, watch } = endpoint;
        let name = device.get_friendlyname()?;
        let open_client = |raw| {
            let mut client = device.get_iaudioclient()?;
            client.set_properties(properties(raw))?;
            let period = initialize(attempt, &mut client)?;
            Ok((client, period))
        };
        let processing = speaker_processing(&device).unwrap_or_else(|error| {
            log::warn!(
                "the output cannot tell whether its speaker's processing needs the normal mode: {}",
                describe_any(error.as_ref())
            );
            Vec::new()
        });
        let ((client, given), raw) = if processing.is_empty() {
            raw_or_usual("output", open_client)?
        } else {
            let effects = processing.iter().map(|effect| name_of(*effect));
            log::info!(
                "the output opens in its normal mode: {name} is a speaker, and its normal mode carries {} that the raw mode skips",
                effects.collect::<Vec<_>>().join(", ")
            );
            (open_client(false)?, false)
        };
        let period = given.ok_or("the device gave no period")?;
        let buffer = client.get_buffer_size()?;
        let kept = kept_frames(period, buffer).ok_or_else(|| {
            format!("the device's buffer of {buffer} frames holds no period of {period}")
        })?;
        let mix = client.get_mixformat()?;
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
            period,
            samples: vec![0.0; room],
            bytes: vec![0; room * SAMPLE_BYTES],
            written: 0,
            restarted_at: 0,
            gaps: Gaps::default(),
            lead: Lead::default(),
            calm: Calm::at_opening(),
            _pro_audio: pro_audio,
            _watch: watch,
        };
        stream.ticks_per_second = stream.clock.get_frequency()?;
        stream.write(kept)?;
        stream.client.start_stream()?;
        let way = match attempt {
            Attempt::SmallestPeriod => "the smallest period".to_owned(),
            Attempt::Converted => format!(
                "converted to {} Hz of {} channels",
                mix.get_samplespersec(),
                mix.get_nchannels()
            ),
        };
        let mode = mode_of(raw);
        let granted = Granted {
            path: format!("WASAPI shared {mode}, {way}{priority}, on {name}"),
            device_id: Some(device.get_id()?),
            burst_frames: period.cast_signed(),
            buffer_frames: kept.cast_signed(),
            capacity_frames: (buffer / period * period).cast_signed(),
            untold_frames: 0,
            processed: !processing.is_empty(),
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
        let taken = Moment {
            frame: self.written - i64::from(queued),
            nanos: counter_nanos(),
        };
        let kept = self.shared.kept_frames.load(Ordering::Relaxed);
        self.write(kept.saturating_sub(queued))?;
        if self.calm.heals() {
            return self.restart(kept);
        }
        let Some(position) = self.position(&taken)? else {
            return Ok(());
        };
        if self.gaps.follow(&position, nanos_of(self.period.into())) {
            self.shared.underruns.fetch_add(1, Ordering::Relaxed);
            self.calm.break_off();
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
        let is_silent =
            self.audio.load() == Load::Idle && samples.iter().all(|found| *found == 0.0);
        self.calm.hear(frames, is_silent);
        for (target, sample) in bytes.as_chunks_mut().0.iter_mut().zip(samples) {
            *target = sample.to_le_bytes();
        }
        self.writer.write_to_device(bytes, None)?;
        self.written += i64::from(frames);
        Ok(())
    }

    fn restart(&mut self, kept: u32) -> Result<(), WasapiError> {
        self.client.stop_stream()?;
        self.client.reset_stream()?;
        self.restarted_at = self.written;
        self.gaps = Gaps::default();
        self.lead = Lead::default();
        self.calm = Calm::default();
        self.write(kept)?;
        self.client.start_stream()
    }

    fn position(&mut self, taken: &Moment) -> Result<Option<Position>, WasapiError> {
        let (ticks, counter) = self.clock.get_position()?;
        let told = frames_of(ticks, self.ticks_per_second).filter(|found| *found > 0);
        Ok(told.map(|frames| {
            let frame = self.restarted_at + frames;
            let nanos = i64::try_from(counter * NANOS_PER_TICK).unwrap_or(i64::MAX);
            let lead = taken.frame - frame - frames_in(taken.nanos - nanos);
            if self.lead.follow(lead, self.period) {
                self.calm.break_off();
            }
            Position {
                frame: frame + self.lead.excess(),
                nanos,
                written: self.written,
                written_nanos: counter_nanos(),
            }
        }))
    }
}
