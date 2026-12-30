#![expect(
    unsafe_code,
    reason = "AAudio has only a C interface; this module holds every call into it behind safe wrappers"
)]

mod fast_input;
mod microphone;

use std::{
    cell::OnceCell,
    ffi::{CStr, c_char, c_void},
    fmt, mem,
    num::NonZeroI32,
    ptr,
    sync::{Mutex, OnceLock, PoisonError},
    time::Duration,
};

use musetric_dsp::player::Load;
use ndk_sys as sys;

pub use fast_input::AAudioFastInput;
pub use microphone::AAudioInput;

use crate::{
    cores::{FastCores, Place},
    monitoring::OutputKind,
    output::{AudioThread, CHANNELS, Failure, Granted, Output, Position, SAMPLE_RATE, VolumeTurn},
    route::DeviceChange,
    scheduler::{self, Kernel},
};

const REST: Duration = Duration::from_secs(30);
const SETTLES: Duration = Duration::from_millis(200);
const VOLUME_TURN_LEAD_FRAMES: f64 = 624.0;
const START_BURSTS: i32 = 2;
const START_FRAMES: i32 = 288;
const SET_CHANNEL_MASK: &CStr = c"AAudioStreamBuilder_setChannelMask";
const IS_MMAP_USED: &CStr = c"AAudioStream_isMMapUsed";
const GONE: NonZeroI32 = NonZeroI32::MAX;
const MMAP_UNTOLD_FRAMES: i32 = 480;
const LEGACY_UNTOLD_FRAMES: i32 = 768;
const NOT_SPEAKER: &str = "the output is not the built-in speaker, the only one that plays through the maker's processing of the power saving path";

type Stays = Box<dyn Fn(i32) -> Option<bool> + Send + Sync>;
type KindOf = Box<dyn Fn(i32) -> Option<OutputKind> + Send + Sync>;

static OUTPUTS: OnceLock<Stays> = OnceLock::new();

static KINDS: OnceLock<KindOf> = OnceLock::new();

pub fn follow_outputs(stays: impl Fn(i32) -> Option<bool> + Send + Sync + 'static) {
    if OUTPUTS.set(Box::new(stays)).is_err() {
        log::warn!("the outputs of the system are followed already");
    }
}

pub fn know_outputs(kind_of: impl Fn(i32) -> Option<OutputKind> + Send + Sync + 'static) {
    if KINDS.set(Box::new(kind_of)).is_err() {
        log::warn!("the kinds of the outputs are known already");
    }
}

type SetChannelMask =
    unsafe extern "C" fn(*mut sys::AAudioStreamBuilder, sys::aaudio_channel_mask_t);
type IsMmapUsed = unsafe extern "C" fn(*mut sys::AAudioStream) -> bool;

unsafe extern "C" {
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
}

fn find_set_channel_mask() -> Option<SetChannelMask> {
    let found = unsafe { dlsym(ptr::null_mut(), SET_CHANNEL_MASK.as_ptr()) };
    (!found.is_null()).then(|| unsafe { mem::transmute::<*mut c_void, SetChannelMask>(found) })
}

fn find_is_mmap_used() -> Option<IsMmapUsed> {
    let found = unsafe { dlsym(ptr::null_mut(), IS_MMAP_USED.as_ptr()) };
    (!found.is_null()).then(|| unsafe { mem::transmute::<*mut c_void, IsMmapUsed>(found) })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct AudioError {
    call: &'static str,
    code: i32,
}

impl fmt::Display for AudioError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let text = unsafe { sys::AAudio_convertResultToText(self.code) };
        let name = if text.is_null() {
            "an unknown result"
        } else {
            unsafe { CStr::from_ptr(text) }
                .to_str()
                .unwrap_or("an unknown result")
        };
        write!(formatter, "{} failed: {name} ({})", self.call, self.code)
    }
}

impl std::error::Error for AudioError {}

const fn check(call: &'static str, code: sys::aaudio_result_t) -> Result<(), AudioError> {
    if code == sys::AAUDIO_OK {
        Ok(())
    } else {
        Err(AudioError { call, code })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Sharing {
    Exclusive,
    Shared,
}

impl Sharing {
    const fn mode(self) -> sys::aaudio_sharing_mode_t {
        match self {
            Self::Exclusive => sys::AAUDIO_SHARING_MODE_EXCLUSIVE.cast_signed(),
            Self::Shared => sys::AAUDIO_SHARING_MODE_SHARED.cast_signed(),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Layout {
    StereoMask,
    ChannelCount,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Latency {
    Low,
    Usual,
    DeepBuffer,
}

impl Latency {
    const fn mode(self) -> sys::aaudio_performance_mode_t {
        match self {
            Self::Low => sys::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY.cast_signed(),
            Self::Usual => sys::AAUDIO_PERFORMANCE_MODE_NONE.cast_signed(),
            Self::DeepBuffer => sys::AAUDIO_PERFORMANCE_MODE_POWER_SAVING.cast_signed(),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Attempt {
    sharing: Sharing,
    layout: Layout,
    latency: Latency,
}

struct Driven {
    audio: Mutex<Option<AudioThread>>,
    failure: Failure,
    place: Place,
}

impl Driven {
    fn kept_for_good(audio: AudioThread, failure: Failure) -> &'static Self {
        Box::leak(Box::new(Self {
            audio: Mutex::new(Some(audio)),
            failure,
            place: Place::new(),
        }))
    }

    fn render(&self, output: &mut [f32]) {
        if let Ok(held) = self.audio.try_lock()
            && let Some(audio) = held.as_ref()
        {
            audio.render(output);
        } else {
            output.fill(0.0);
        }
    }

    fn silence(&self) {
        let mut held = self.audio.lock().unwrap_or_else(PoisonError::into_inner);
        *held = None;
    }
}

unsafe extern "C" fn render(
    _: *mut sys::AAudioStream,
    user: *mut c_void,
    frames_data: *mut c_void,
    frames: i32,
) -> sys::aaudio_data_callback_result_t {
    let driven = unsafe { &*user.cast::<Driven>() };
    scheduler::note(&driven.place);
    let samples = usize::try_from(frames).unwrap_or(0) * CHANNELS as usize;
    driven.render(unsafe { std::slice::from_raw_parts_mut(frames_data.cast::<f32>(), samples) });
    sys::AAUDIO_CALLBACK_RESULT_CONTINUE.cast_signed()
}

unsafe extern "C" fn fault(
    _: *mut sys::AAudioStream,
    user: *mut c_void,
    error: sys::aaudio_result_t,
) {
    let failure = unsafe { &(*user.cast::<Driven>()).failure };
    if let Some(code) = NonZeroI32::new(error) {
        failure.report(code);
    }
}

pub struct AAudio {
    stream: *mut sys::AAudioStream,
    driven: &'static Driven,
    granted: Granted,
    cores: Option<FastCores>,
    started_nanos: i64,
    kind: OnceCell<Option<OutputKind>>,
}

struct Builder(*mut sys::AAudioStreamBuilder);

impl Builder {
    fn create() -> Result<Self, AudioError> {
        let mut raw = ptr::null_mut();
        check("AAudio_createStreamBuilder", unsafe {
            sys::AAudio_createStreamBuilder(&raw mut raw)
        })?;
        Ok(Self(raw))
    }

    unsafe fn open(self) -> Result<*mut sys::AAudioStream, AudioError> {
        let mut stream = ptr::null_mut();
        check("AAudioStreamBuilder_openStream", unsafe {
            sys::AAudioStreamBuilder_openStream(self.0, &raw mut stream)
        })?;
        Ok(stream)
    }
}

impl Drop for Builder {
    fn drop(&mut self) {
        unsafe { sys::AAudioStreamBuilder_delete(self.0) };
    }
}

impl Drop for AAudio {
    fn drop(&mut self) {
        unsafe {
            sys::AAudioStream_requestStop(self.stream);
            sys::AAudioStream_close(self.stream);
        }
        self.driven.silence();
    }
}

fn start_frames(burst: i32) -> i32 {
    if burst <= 0 {
        return burst;
    }
    burst * ((START_FRAMES + burst - 1) / burst).max(START_BURSTS)
}

impl AAudio {
    fn opened_device(&self) -> Option<i32> {
        self.granted.device_id.as_deref()?.parse().ok()
    }

    fn plays_through(&self, wanted: OutputKind) -> bool {
        let kind = self.kind.get_or_init(|| {
            let (device, kind_of) = self.opened_device().zip(KINDS.get())?;
            kind_of(device)
        });
        *kind == Some(wanted)
    }

    fn ask_change(&self) -> DeviceChange {
        let Some(device) = self.opened_device() else {
            return DeviceChange::Unknown;
        };
        let change = match OUTPUTS.get().and_then(|stays| stays(device)) {
            Some(true) => DeviceChange::TakenOver,
            Some(false) => DeviceChange::Gone,
            None => DeviceChange::Unknown,
        };
        log::info!("what became of the output {device}: {change:?}");
        change
    }

    fn set_buffer_frames(&mut self, frames: i32) -> Result<(), AudioError> {
        let granted = unsafe { sys::AAudioStream_setBufferSizeInFrames(self.stream, frames) };
        if granted < 0 {
            return Err(AudioError {
                call: "AAudioStream_setBufferSizeInFrames",
                code: granted,
            });
        }
        self.granted.buffer_frames = granted;
        Ok(())
    }

    fn start(&mut self) -> Result<(), String> {
        unsafe { refuse_format(self.stream) }?;
        self.set_buffer_frames(start_frames(self.granted.burst_frames))
            .and_then(|()| {
                check("AAudioStream_requestStart", unsafe {
                    sys::AAudioStream_requestStart(self.stream)
                })
            })
            .map_err(|error| error.to_string())
    }
}

impl Output for AAudio {
    type Attempt = Attempt;

    const ATTEMPTS: &'static [Attempt] = &[
        Attempt {
            sharing: Sharing::Shared,
            layout: Layout::ChannelCount,
            latency: Latency::DeepBuffer,
        },
        Attempt {
            sharing: Sharing::Exclusive,
            layout: Layout::StereoMask,
            latency: Latency::Low,
        },
        Attempt {
            sharing: Sharing::Shared,
            layout: Layout::ChannelCount,
            latency: Latency::Low,
        },
        Attempt {
            sharing: Sharing::Shared,
            layout: Layout::ChannelCount,
            latency: Latency::Usual,
        },
    ];

    const REST: Option<Duration> = Some(REST);

    const SETTLES: Duration = SETTLES;

    const VOLUME_TURN: Option<VolumeTurn> = Some(VolumeTurn::OverWritten(VOLUME_TURN_LEAD_FRAMES));

    fn clock_nanos() -> i64 {
        let mut now = sys::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        unsafe { sys::clock_gettime(sys::CLOCK_MONOTONIC.cast_signed(), &raw mut now) };
        now.tv_sec * 1_000_000_000 + now.tv_nsec
    }

    fn open(
        attempt: Attempt,
        _device_id: Option<&str>,
        audio: AudioThread,
        failure: Failure,
    ) -> Result<Self, String> {
        let driven = Driven::kept_for_good(audio, failure);
        let stream = unsafe { open_stream(attempt, driven) }.map_err(|error| {
            driven.silence();
            error.to_string()
        })?;
        let mut output = Self {
            stream,
            driven,
            granted: unsafe { granted(stream) },
            cores: scheduler::cores().and_then(|cores| FastCores::among(&cores)),
            started_nanos: Self::clock_nanos(),
            kind: OnceCell::new(),
        };
        if attempt.latency == Latency::DeepBuffer && !output.plays_through(OutputKind::Speaker) {
            return Err(NOT_SPEAKER.to_owned());
        }
        if let Err(reason) = output.start() {
            if output.ask_change() == DeviceChange::Gone {
                driven.failure.report(GONE);
            }
            return Err(reason);
        }
        Ok(output)
    }

    fn describe_failure(code: NonZeroI32) -> String {
        AudioError {
            call: "the output's stream",
            code: code.get(),
        }
        .to_string()
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        if code.get() == sys::AAUDIO_ERROR_DISCONNECTED {
            self.ask_change()
        } else {
            DeviceChange::Unknown
        }
    }

    fn change_unopened(code: NonZeroI32) -> DeviceChange {
        if code == GONE {
            DeviceChange::Gone
        } else {
            DeviceChange::Unknown
        }
    }

    fn moved(&self) -> Option<(String, DeviceChange)> {
        let opened = self.opened_device()?;
        let now = unsafe { sys::AAudioStream_getDeviceId(self.stream) };
        let known = now != sys::AAUDIO_UNSPECIFIED.cast_signed();
        (known && now != opened).then(|| {
            let reason = format!("the system moved the stream from the output {opened} to {now}");
            (reason, self.ask_change())
        })
    }

    fn granted(&self) -> &Granted {
        &self.granted
    }

    fn is_built_in_speaker(&self) -> bool {
        self.plays_through(OutputKind::Speaker)
    }

    fn is_bluetooth(&self) -> bool {
        self.plays_through(OutputKind::Bluetooth)
    }

    fn position(&self) -> Option<Position> {
        let (frame, nanos) = unsafe { timestamp(self.stream) }?;
        if nanos < self.started_nanos {
            return None;
        }
        Some(Position {
            frame,
            nanos,
            written: unsafe { sys::AAudioStream_getFramesWritten(self.stream) },
            written_nanos: Self::clock_nanos(),
        })
    }

    fn underruns(&self) -> i32 {
        unsafe { sys::AAudioStream_getXRunCount(self.stream) }
    }

    fn widen(&mut self) -> Result<(), String> {
        let Some(wider) = self.granted.wider_buffer() else {
            return Ok(());
        };
        self.set_buffer_frames(wider)
            .map_err(|error| error.to_string())
    }

    fn keep_fast(&mut self, load: Load) {
        if let Some(cores) = &mut self.cores {
            cores.keep(&self.driven.place, load, &Kernel);
        }
    }
}

unsafe fn open_stream(
    attempt: Attempt,
    driven: &'static Driven,
) -> Result<*mut sys::AAudioStream, AudioError> {
    let builder = Builder::create()?;
    unsafe {
        sys::AAudioStreamBuilder_setDirection(
            builder.0,
            sys::AAUDIO_DIRECTION_OUTPUT.cast_signed(),
        );
        sys::AAudioStreamBuilder_setSampleRate(builder.0, SAMPLE_RATE.cast_signed());
        match (attempt.layout, find_set_channel_mask()) {
            (Layout::StereoMask, Some(set_channel_mask)) => {
                set_channel_mask(builder.0, sys::AAUDIO_CHANNEL_STEREO.cast_unsigned());
            }
            _ => sys::AAudioStreamBuilder_setChannelCount(builder.0, CHANNELS.cast_signed()),
        }
        sys::AAudioStreamBuilder_setFormat(builder.0, sys::AAUDIO_FORMAT_PCM_FLOAT);
        sys::AAudioStreamBuilder_setSharingMode(builder.0, attempt.sharing.mode());
        sys::AAudioStreamBuilder_setPerformanceMode(builder.0, attempt.latency.mode());
        sys::AAudioStreamBuilder_setUsage(builder.0, sys::AAUDIO_USAGE_MEDIA.cast_signed());
        sys::AAudioStreamBuilder_setContentType(
            builder.0,
            sys::AAUDIO_CONTENT_TYPE_MUSIC.cast_signed(),
        );
        let user = ptr::from_ref(driven).cast_mut().cast();
        sys::AAudioStreamBuilder_setDataCallback(builder.0, Some(render), user);
        sys::AAudioStreamBuilder_setErrorCallback(builder.0, Some(fault), user);
        builder.open()
    }
}

unsafe fn refuse_format(stream: *mut sys::AAudioStream) -> Result<(), String> {
    let (sample_rate, channels, format) = unsafe {
        (
            sys::AAudioStream_getSampleRate(stream).unsigned_abs(),
            sys::AAudioStream_getChannelCount(stream).unsigned_abs(),
            sys::AAudioStream_getFormat(stream),
        )
    };
    if sample_rate != SAMPLE_RATE {
        return Err(format!(
            "the output plays at {sample_rate} Hz, not the {SAMPLE_RATE} Hz of every master, and the engine has no resampler at its output"
        ));
    }
    let float = format == sys::AAUDIO_FORMAT_PCM_FLOAT;
    if channels != CHANNELS || !float {
        return Err(format!(
            "the output gave {channels} channels of {}, not two channels of floats",
            if float { "floats" } else { "integers" }
        ));
    }
    Ok(())
}

unsafe fn is_mmap(stream: *mut sys::AAudioStream) -> Option<bool> {
    find_is_mmap_used().map(|is_mmap_used| unsafe { is_mmap_used(stream) })
}

unsafe fn describe_path(stream: *mut sys::AAudioStream) -> String {
    let path = match unsafe { is_mmap(stream) } {
        Some(true) => "MMAP",
        Some(false) => "Legacy",
        None => "unknown path",
    };
    let exclusive = unsafe { sys::AAudioStream_getSharingMode(stream) }
        == sys::AAUDIO_SHARING_MODE_EXCLUSIVE.cast_signed();
    let latency = match unsafe { sys::AAudioStream_getPerformanceMode(stream) }.cast_unsigned() {
        sys::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY => "low latency",
        sys::AAUDIO_PERFORMANCE_MODE_POWER_SAVING => "power saving",
        _ => "no low latency",
    };
    format!(
        "{path} {:?}, {latency}",
        if exclusive {
            Sharing::Exclusive
        } else {
            Sharing::Shared
        }
    )
}

unsafe fn granted(stream: *mut sys::AAudioStream) -> Granted {
    let device = unsafe { sys::AAudioStream_getDeviceId(stream) };
    unsafe {
        Granted {
            path: describe_path(stream),
            device_id: (device != sys::AAUDIO_UNSPECIFIED.cast_signed())
                .then(|| device.to_string()),
            burst_frames: sys::AAudioStream_getFramesPerBurst(stream),
            buffer_frames: sys::AAudioStream_getBufferSizeInFrames(stream),
            capacity_frames: sys::AAudioStream_getBufferCapacityInFrames(stream),
            untold_frames: if is_mmap(stream) == Some(true) {
                MMAP_UNTOLD_FRAMES
            } else {
                LEGACY_UNTOLD_FRAMES
            },
            processed: sys::AAudioStream_getPerformanceMode(stream).cast_unsigned()
                == sys::AAUDIO_PERFORMANCE_MODE_POWER_SAVING,
        }
    }
}

unsafe fn timestamp(stream: *mut sys::AAudioStream) -> Option<(i64, i64)> {
    let mut frame = 0;
    let mut nanos = 0;
    let code = unsafe {
        sys::AAudioStream_getTimestamp(
            stream,
            sys::CLOCK_MONOTONIC.cast_signed(),
            &raw mut frame,
            &raw mut nanos,
        )
    };
    check("AAudioStream_getTimestamp", code).ok()?;
    Some((frame, nanos))
}
