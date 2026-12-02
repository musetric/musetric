#![expect(
    unsafe_code,
    reason = "AAudio has only a C interface; this module holds every call into it behind safe wrappers"
)]

use std::{
    ffi::{CStr, c_char, c_void},
    fmt, mem,
    panic::{self, AssertUnwindSafe},
    ptr,
    sync::{
        Arc,
        atomic::{AtomicI32, AtomicU32, Ordering},
    },
    thread::Thread,
};

use ndk_sys as sys;

use crate::Callback;

const CHANNELS: i32 = 2;
const SET_CHANNEL_MASK: &CStr = c"AAudioStreamBuilder_setChannelMask";
const IS_MMAP_USED: &CStr = c"AAudioStream_isMMapUsed";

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
pub(crate) struct AudioError {
    pub(crate) call: &'static str,
    pub(crate) code: i32,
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
pub enum Sharing {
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
pub(crate) enum Layout {
    StereoMask,
    ChannelCount,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Granted {
    pub sample_rate: i32,
    pub channels: i32,
    pub float: bool,
    pub sharing: Sharing,
    pub low_latency: bool,
    pub burst_frames: i32,
    pub buffer_frames: i32,
    pub capacity_frames: i32,
    pub device_id: i32,
    pub mmap: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Timestamp {
    pub(crate) frame: i64,
    pub(crate) nanos: i64,
}

#[derive(Default)]
pub(crate) struct Faults {
    error: AtomicI32,
    allocations: AtomicU32,
}

impl Faults {
    pub(crate) fn error(&self) -> Option<i32> {
        let code = self.error.load(Ordering::Acquire);
        (code != 0).then_some(code)
    }

    pub(crate) fn allocations(&self) -> u32 {
        self.allocations.load(Ordering::Relaxed)
    }
}

#[cfg(feature = "measure")]
fn fill(driven: &mut Driven, output: &mut [f32]) {
    assert_no_alloc::assert_no_alloc(|| driven.callback.fill(output));
    let counted = assert_no_alloc::violation_count();
    driven.faults.allocations.store(counted, Ordering::Relaxed);
}

#[cfg(not(feature = "measure"))]
fn fill(driven: &mut Driven, output: &mut [f32]) {
    driven.callback.fill(output);
}

struct Driven {
    callback: Box<Callback>,
    faults: Arc<Faults>,
    control: Thread,
}

unsafe extern "C" fn render(
    _stream: *mut sys::AAudioStream,
    user: *mut c_void,
    audio: *mut c_void,
    frames: i32,
) -> sys::aaudio_data_callback_result_t {
    let driven = unsafe { &mut *user.cast::<Driven>() };
    let samples = usize::try_from(frames).unwrap_or(0) * CHANNELS.unsigned_abs() as usize;
    let output = unsafe { std::slice::from_raw_parts_mut(audio.cast::<f32>(), samples) };
    let filled = panic::catch_unwind(AssertUnwindSafe(|| fill(driven, output)));
    if filled.is_err() {
        output.fill(0.0);
    }
    sys::AAUDIO_CALLBACK_RESULT_CONTINUE.cast_signed()
}

unsafe extern "C" fn fault(
    _stream: *mut sys::AAudioStream,
    user: *mut c_void,
    error: sys::aaudio_result_t,
) {
    let driven = unsafe { &*user.cast::<Driven>() };
    driven.faults.error.store(error, Ordering::Release);
    driven.control.unpark();
}

pub(crate) struct Output {
    stream: *mut sys::AAudioStream,
    driven: *mut Driven,
    pub(crate) granted: Granted,
}

unsafe impl Send for Output {}

struct Builder(*mut sys::AAudioStreamBuilder);

impl Drop for Builder {
    fn drop(&mut self) {
        unsafe { sys::AAudioStreamBuilder_delete(self.0) };
    }
}

pub(crate) struct Request {
    pub(crate) sample_rate: i32,
    pub(crate) sharing: Sharing,
    pub(crate) layout: Layout,
    pub(crate) low_latency: bool,
    pub(crate) device_id: Option<i32>,
}

impl Output {
    pub(crate) fn open(
        request: &Request,
        callback: Box<Callback>,
        faults: Arc<Faults>,
        control: Thread,
    ) -> Result<Self, (AudioError, Box<Callback>)> {
        let driven = Box::into_raw(Box::new(Driven {
            callback,
            faults,
            control,
        }));
        match unsafe { open_stream(request, driven) } {
            Ok(stream) => Ok(Self {
                stream,
                driven,
                granted: unsafe { granted(stream) },
            }),
            Err(error) => {
                let Driven {
                    callback: returned, ..
                } = *unsafe { Box::from_raw(driven) };
                Err((error, returned))
            }
        }
    }

    pub(crate) fn start(&self) -> Result<(), AudioError> {
        check("AAudioStream_requestStart", unsafe {
            sys::AAudioStream_requestStart(self.stream)
        })
    }

    #[must_use]
    pub(crate) fn timestamp(&self) -> Option<Timestamp> {
        let mut frame = 0;
        let mut nanos = 0;
        let code = unsafe {
            sys::AAudioStream_getTimestamp(
                self.stream,
                sys::CLOCK_MONOTONIC.cast_signed(),
                &raw mut frame,
                &raw mut nanos,
            )
        };
        check("AAudioStream_getTimestamp", code)
            .ok()
            .map(|()| Timestamp { frame, nanos })
    }

    #[must_use]
    pub(crate) fn frames_written(&self) -> i64 {
        unsafe { sys::AAudioStream_getFramesWritten(self.stream) }
    }

    #[must_use]
    pub(crate) fn xruns(&self) -> i32 {
        unsafe { sys::AAudioStream_getXRunCount(self.stream) }
    }

    #[must_use]
    pub(crate) fn buffer_frames(&self) -> i32 {
        unsafe { sys::AAudioStream_getBufferSizeInFrames(self.stream) }
    }

    pub(crate) fn set_buffer_frames(&mut self, frames: i32) -> Result<i32, AudioError> {
        let granted = unsafe { sys::AAudioStream_setBufferSizeInFrames(self.stream, frames) };
        if granted < 0 {
            return Err(AudioError {
                call: "AAudioStream_setBufferSizeInFrames",
                code: granted,
            });
        }
        self.granted.buffer_frames = granted;
        Ok(granted)
    }

    pub(crate) fn close(self) -> Box<Callback> {
        let Self { stream, driven, .. } = self;
        unsafe {
            sys::AAudioStream_requestStop(stream);
            sys::AAudioStream_close(stream);
        }
        let Driven {
            callback: returned, ..
        } = *unsafe { Box::from_raw(driven) };
        returned
    }
}

unsafe fn open_stream(
    request: &Request,
    driven: *mut Driven,
) -> Result<*mut sys::AAudioStream, AudioError> {
    let mut raw = ptr::null_mut();
    check("AAudio_createStreamBuilder", unsafe {
        sys::AAudio_createStreamBuilder(&raw mut raw)
    })?;
    let builder = Builder(raw);
    unsafe {
        sys::AAudioStreamBuilder_setDirection(
            builder.0,
            sys::AAUDIO_DIRECTION_OUTPUT.cast_signed(),
        );
        if let Some(device) = request.device_id {
            sys::AAudioStreamBuilder_setDeviceId(builder.0, device);
        }
        sys::AAudioStreamBuilder_setSampleRate(builder.0, request.sample_rate);
        match (request.layout, find_set_channel_mask()) {
            (Layout::StereoMask, Some(set_channel_mask)) => {
                set_channel_mask(builder.0, sys::AAUDIO_CHANNEL_STEREO.cast_unsigned());
            }
            _ => sys::AAudioStreamBuilder_setChannelCount(builder.0, CHANNELS),
        }
        sys::AAudioStreamBuilder_setFormat(builder.0, sys::AAUDIO_FORMAT_PCM_FLOAT);
        sys::AAudioStreamBuilder_setSharingMode(builder.0, request.sharing.mode());
        sys::AAudioStreamBuilder_setPerformanceMode(
            builder.0,
            if request.low_latency {
                sys::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY.cast_signed()
            } else {
                sys::AAUDIO_PERFORMANCE_MODE_NONE.cast_signed()
            },
        );
        sys::AAudioStreamBuilder_setUsage(builder.0, sys::AAUDIO_USAGE_MEDIA.cast_signed());
        sys::AAudioStreamBuilder_setContentType(
            builder.0,
            sys::AAUDIO_CONTENT_TYPE_MUSIC.cast_signed(),
        );
        sys::AAudioStreamBuilder_setDataCallback(builder.0, Some(render), driven.cast());
        sys::AAudioStreamBuilder_setErrorCallback(builder.0, Some(fault), driven.cast());
    }
    let mut stream = ptr::null_mut();
    check("AAudioStreamBuilder_openStream", unsafe {
        sys::AAudioStreamBuilder_openStream(builder.0, &raw mut stream)
    })?;
    Ok(stream)
}

unsafe fn granted(stream: *mut sys::AAudioStream) -> Granted {
    unsafe {
        Granted {
            sample_rate: sys::AAudioStream_getSampleRate(stream),
            channels: sys::AAudioStream_getChannelCount(stream),
            float: sys::AAudioStream_getFormat(stream) == sys::AAUDIO_FORMAT_PCM_FLOAT,
            sharing: if sys::AAudioStream_getSharingMode(stream)
                == sys::AAUDIO_SHARING_MODE_EXCLUSIVE.cast_signed()
            {
                Sharing::Exclusive
            } else {
                Sharing::Shared
            },
            low_latency: sys::AAudioStream_getPerformanceMode(stream)
                == sys::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY.cast_signed(),
            burst_frames: sys::AAudioStream_getFramesPerBurst(stream),
            buffer_frames: sys::AAudioStream_getBufferSizeInFrames(stream),
            capacity_frames: sys::AAudioStream_getBufferCapacityInFrames(stream),
            device_id: sys::AAudioStream_getDeviceId(stream),
            mmap: find_is_mmap_used().map(|is_mmap_used| is_mmap_used(stream)),
        }
    }
}

pub(crate) fn monotonic_nanos() -> i64 {
    let mut now = sys::timespec {
        tv_sec: 0,
        tv_nsec: 0,
    };
    unsafe { sys::clock_gettime(sys::CLOCK_MONOTONIC.cast_signed(), &raw mut now) };
    now.tv_sec * 1_000_000_000 + now.tv_nsec
}
