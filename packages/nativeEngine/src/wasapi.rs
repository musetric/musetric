use std::{
    num::NonZeroI32,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicI32, AtomicU32, Ordering},
        mpsc,
    },
    thread::{self, JoinHandle},
};

use wasapi::{
    AudioClient, AudioClientProperties, AudioClock, AudioRenderClient, DeviceEnumerator, Direction,
    Handle, SampleType, StreamCategory, StreamMode, TimingMode, WasapiError, WaveFormat,
    deinitialize, initialize_mta,
};
use windows::{Win32::Foundation::E_FAIL, core::HRESULT};

use crate::{
    output::{AudioThread, CHANNELS, Failure, Granted, Output, Position, SAMPLE_RATE},
    win32::{ProAudio, counter_nanos},
};

const STEREO: usize = CHANNELS as usize;
const SAMPLE_BITS: usize = 32;
const SAMPLE_BYTES: usize = size_of::<f32>();
const START_FRAMES: u32 = 256;
const NANOS_PER_TICK: u64 = 100;
const NANOS_PER_SECOND: u64 = 1_000_000_000;
const WAIT_MS: u32 = 100;
const GAP_READINGS: u32 = 8;
const AUDIO_THREAD: &str = "musetric-wasapi";
const THREAD_LOST: &str = "the audio thread stopped before it opened the device";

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

    fn clock_nanos() -> i64 {
        counter_nanos()
    }

    fn open(attempt: Attempt, audio: AudioThread, failure: Failure) -> Result<Self, String> {
        let shared = Arc::new(Shared::default());
        let held = Arc::clone(&shared);
        let (report, opened) = mpsc::channel();
        let thread = thread::Builder::new()
            .name(AUDIO_THREAD.to_owned())
            .spawn(move || {
                let mut stream = match Stream::open(attempt, held, audio) {
                    Ok((stream, granted)) => {
                        report.send(Ok(granted)).ok();
                        stream
                    }
                    Err(error) => {
                        report.send(Err(error.to_string())).ok();
                        return;
                    }
                };
                if let Err(error) = stream.play() {
                    failure.report(code_of(&error));
                }
            })
            .map_err(|error| error.to_string())?;
        let reply = opened.recv().map_err(|_| THREAD_LOST.to_owned()).flatten();
        match reply {
            Ok(granted) => Ok(Self {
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

    fn describe_failure(code: NonZeroI32) -> String {
        let result = HRESULT(code.get());
        format!(
            "the output's stream failed: {} ({:#010x})",
            result.message(),
            result.0
        )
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

fn code_of(error: &WasapiError) -> NonZeroI32 {
    let code = match error {
        WasapiError::Windows(found) => found.code(),
        _ => E_FAIL,
    };
    NonZeroI32::new(code.0).unwrap_or(NonZeroI32::MIN)
}

struct Apartment;

impl Apartment {
    fn enter() -> Result<Self, WasapiError> {
        initialize_mta().ok()?;
        Ok(Self)
    }
}

impl Drop for Apartment {
    fn drop(&mut self) {
        deinitialize();
    }
}

#[derive(Default)]
struct Gaps {
    readings: u32,
    least_nanos: i64,
    before_nanos: Option<i64>,
}

impl Gaps {
    fn follow(&mut self, position: &Position, period_nanos: i64) -> bool {
        let lag = position.nanos - nanos_of(position.frame.unsigned_abs());
        self.least_nanos = if self.readings == 0 {
            lag
        } else {
            self.least_nanos.min(lag)
        };
        self.readings += 1;
        if self.readings < GAP_READINGS {
            return false;
        }
        self.readings = 0;
        self.before_nanos
            .replace(self.least_nanos)
            .is_some_and(|before| self.least_nanos - before > period_nanos / 2)
    }
}

fn signed(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

fn nanos_of(frames: u64) -> i64 {
    signed(frames * NANOS_PER_SECOND / u64::from(SAMPLE_RATE))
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
    _apartment: Apartment,
}

fn initialize(attempt: Attempt, client: &mut AudioClient) -> Result<(), WasapiError> {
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
            client.initialize_shared_audio_stream(&format, TimingMode::Events, periods.min)
        }
        Attempt::Converted => client.initialize_client(
            &format,
            Direction::Render,
            StreamMode::EventsShared {
                autoconvert: true,
                buffer_duration_hns: 0,
            },
            None,
        ),
    }
}

impl Stream {
    fn open(
        attempt: Attempt,
        shared: Arc<Shared>,
        audio: AudioThread,
    ) -> Result<(Self, Granted), WasapiError> {
        let apartment = Apartment::enter()?;
        let device = DeviceEnumerator::new()?.get_default_device(Direction::Render)?;
        let device_id = device.get_id()?;
        let mut client = device.get_iaudioclient()?;
        client.set_properties(AudioClientProperties::new().set_category(StreamCategory::Other))?;
        initialize(attempt, &mut client)?;
        let (mix, engine_period) = client.get_current_shared_mode_engine_period()?;
        let mix_rate = mix.get_samplespersec();
        let period = (engine_period * SAMPLE_RATE).div_ceil(mix_rate);
        let buffer = client.get_buffer_size()?;
        let kept = START_FRAMES.div_ceil(period).min(buffer / period).max(1) * period;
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
            period_nanos: nanos_of(u64::from(period)),
            samples: vec![0.0; room],
            bytes: vec![0; room * SAMPLE_BYTES],
            written: 0,
            gaps: Gaps::default(),
            _pro_audio: pro_audio,
            _apartment: apartment,
        };
        stream.ticks_per_second = stream.clock.get_frequency()?;
        stream.write(kept)?;
        stream.client.start_stream()?;
        let way = match attempt {
            Attempt::SmallestPeriod => "the smallest period".to_owned(),
            Attempt::Converted => format!(
                "converted to {mix_rate} Hz of {} channels",
                mix.get_nchannels()
            ),
        };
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
        if ticks == 0 {
            return Ok(None);
        }
        Ok(Some(Position {
            frame: signed(ticks * u64::from(SAMPLE_RATE) / self.ticks_per_second),
            nanos: signed(counter * NANOS_PER_TICK),
            written: self.written,
            written_nanos: counter_nanos(),
        }))
    }
}
