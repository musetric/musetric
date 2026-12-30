use std::{ffi::c_void, num::NonZeroI32, ptr, sync::Arc};

use ndk_sys as sys;

use super::{AudioError, Builder, Sharing, check, describe_path, timestamp};
use crate::{
    capture::{Captured, Moment, Read, Reader, Run},
    input::{GrantedInput, Input},
    output::{Failure, SAMPLE_RATE},
    route::DeviceChange,
};

const CAPACITY_FRAMES: i32 = 24_000;
const TAKE_WAY: Way = Way {
    sharing: Sharing::Shared,
    low_latency: false,
    capacity_frames: Some(CAPACITY_FRAMES),
};

#[derive(Clone, Copy)]
pub(super) struct Way {
    pub(super) sharing: Sharing,
    pub(super) low_latency: bool,
    pub(super) capacity_frames: Option<i32>,
}

pub(super) struct Stream(pub(super) *mut sys::AAudioStream);

unsafe impl Send for Stream {}
unsafe impl Sync for Stream {}

impl Drop for Stream {
    fn drop(&mut self) {
        unsafe { sys::AAudioStream_close(self.0) };
    }
}

pub struct AAudioReader {
    stream: Arc<Stream>,
    run: Run,
    failure: Failure,
    failed: bool,
}

impl AAudioReader {
    pub(super) const fn new(stream: Arc<Stream>, run: Run, failure: Failure) -> Self {
        Self {
            stream,
            run,
            failure,
            failed: false,
        }
    }
}

impl Reader for AAudioReader {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        let nothing = Read {
            run: self.run,
            frame: 0,
            count: 0,
        };
        if self.failed {
            return nothing;
        }
        let asked = i32::try_from(samples.len()).unwrap_or(i32::MAX);
        let code =
            unsafe { sys::AAudioStream_read(self.stream.0, samples.as_mut_ptr().cast(), asked, 0) };
        let Ok(count) = usize::try_from(code) else {
            self.failed = true;
            if let Some(lost) = NonZeroI32::new(code) {
                self.failure.report(lost);
            }
            return nothing;
        };
        let read = unsafe { sys::AAudioStream_getFramesRead(self.stream.0) };
        Read {
            run: self.run,
            frame: read - i64::from(code),
            count,
        }
    }
}

unsafe extern "C" fn fault(
    _: *mut sys::AAudioStream,
    user: *mut c_void,
    error: sys::aaudio_result_t,
) {
    let failure = unsafe { &*user.cast::<Failure>() };
    if let Some(code) = NonZeroI32::new(error) {
        failure.report(code);
    }
}

pub struct AAudioInput {
    stream: Arc<Stream>,
    granted: GrantedInput,
}

impl Drop for AAudioInput {
    fn drop(&mut self) {
        unsafe { sys::AAudioStream_requestStop(self.stream.0) };
    }
}

impl AAudioInput {
    const fn run(&self) -> Run {
        Run::first(self.granted.sample_rate)
    }
}

impl Input for AAudioInput {
    type Reader = AAudioReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, AAudioReader), String> {
        let device = device_of(device_id)?;
        let kept_for_good = keep_for_good(&failure);
        let stream = unsafe { open_stream(device, TAKE_WAY, kept_for_good) }
            .map(|raw| Arc::new(Stream(raw)))
            .map_err(|error| error.to_string())?;
        unsafe { refuse_format(stream.0) }?;
        let input = Self {
            granted: unsafe { granted(stream.0) },
            stream: Arc::clone(&stream),
        };
        check("AAudioStream_requestStart", unsafe {
            sys::AAudioStream_requestStart(stream.0)
        })
        .map_err(|error| error.to_string())?;
        let reader = AAudioReader::new(stream, input.run(), failure);
        Ok((input, reader))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        AudioError {
            call: "the microphone's stream",
            code: code.get(),
        }
        .to_string()
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        if code.get() == sys::AAUDIO_ERROR_DISCONNECTED {
            DeviceChange::Gone
        } else {
            DeviceChange::Unknown
        }
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the stream is far below the f64 mantissa"
    )]
    fn position(&self) -> Option<Captured> {
        let (frame, nanos) = unsafe { timestamp(self.stream.0) }?;
        Some(Captured {
            run: self.run(),
            moment: Moment {
                frame: frame as f64,
                nanos,
            },
        })
    }

    fn overruns(&self) -> i32 {
        unsafe { sys::AAudioStream_getXRunCount(self.stream.0) }
    }
}

pub(super) fn device_of(device_id: Option<&str>) -> Result<Option<i32>, String> {
    device_id
        .map(|id| {
            id.parse()
                .map_err(|_| format!("the microphone {id} is no device of this phone"))
        })
        .transpose()
}

pub(super) fn keep_for_good(failure: &Failure) -> &'static Failure {
    Box::leak(Box::new(failure.clone()))
}

pub(super) unsafe fn open_stream(
    device: Option<i32>,
    way: Way,
    failure: &'static Failure,
) -> Result<*mut sys::AAudioStream, AudioError> {
    let builder = Builder::create()?;
    unsafe {
        sys::AAudioStreamBuilder_setDirection(builder.0, sys::AAUDIO_DIRECTION_INPUT.cast_signed());
        if let Some(id) = device {
            sys::AAudioStreamBuilder_setDeviceId(builder.0, id);
        }
        sys::AAudioStreamBuilder_setSampleRate(builder.0, SAMPLE_RATE.cast_signed());
        sys::AAudioStreamBuilder_setChannelCount(builder.0, 1);
        sys::AAudioStreamBuilder_setFormat(builder.0, sys::AAUDIO_FORMAT_PCM_FLOAT);
        sys::AAudioStreamBuilder_setSharingMode(builder.0, way.sharing.mode());
        sys::AAudioStreamBuilder_setPerformanceMode(
            builder.0,
            if way.low_latency {
                sys::AAUDIO_PERFORMANCE_MODE_LOW_LATENCY.cast_signed()
            } else {
                sys::AAUDIO_PERFORMANCE_MODE_NONE.cast_signed()
            },
        );
        sys::AAudioStreamBuilder_setInputPreset(
            builder.0,
            sys::AAUDIO_INPUT_PRESET_VOICE_PERFORMANCE.cast_signed(),
        );
        if let Some(frames) = way.capacity_frames {
            sys::AAudioStreamBuilder_setBufferCapacityInFrames(builder.0, frames);
        }
        let user = ptr::from_ref(failure).cast_mut().cast();
        sys::AAudioStreamBuilder_setErrorCallback(builder.0, Some(fault), user);
        builder.open()
    }
}

pub(super) unsafe fn refuse_format(stream: *mut sys::AAudioStream) -> Result<(), String> {
    let (channels, format) = unsafe {
        (
            sys::AAudioStream_getChannelCount(stream),
            sys::AAudioStream_getFormat(stream),
        )
    };
    if channels != 1 || format != sys::AAUDIO_FORMAT_PCM_FLOAT {
        return Err(format!(
            "the microphone gave {channels} channels of the format {format}, not one of floats"
        ));
    }
    Ok(())
}

pub(super) unsafe fn granted(stream: *mut sys::AAudioStream) -> GrantedInput {
    unsafe {
        GrantedInput {
            path: describe_path(stream),
            device_id: sys::AAudioStream_getDeviceId(stream).to_string(),
            sample_rate: sys::AAudioStream_getSampleRate(stream).unsigned_abs(),
            burst_frames: sys::AAudioStream_getFramesPerBurst(stream),
            capacity_frames: sys::AAudioStream_getBufferCapacityInFrames(stream),
        }
    }
}
