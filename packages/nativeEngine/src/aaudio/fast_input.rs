use std::{num::NonZeroI32, sync::Arc, time::Instant};

use ndk_sys as sys;

use super::{
    AAudio, AudioError, Sharing, check,
    microphone::{
        AAudioReader, Stream, Way, device_of, granted, keep_for_good, open_stream, refuse_format,
    },
    timestamp,
};
use crate::{
    capture::Run,
    input::GrantedInput,
    monitoring::{FastInput, InputMode},
    output::{Failure, Output},
};

const BUFFER_BURSTS: i32 = 2;
const NANOS_PER_SECOND: f64 = 1e9;
const TIMED_WAYS: [Way; 1] = [Way {
    sharing: Sharing::Shared,
    low_latency: false,
    capacity_frames: None,
}];
const FAST_WAYS: [Way; 2] = [
    Way {
        sharing: Sharing::Exclusive,
        low_latency: true,
        capacity_frames: None,
    },
    Way {
        sharing: Sharing::Shared,
        low_latency: true,
        capacity_frames: None,
    },
];

pub struct AAudioFastInput {
    stream: Arc<Stream>,
    granted: GrantedInput,
}

impl Drop for AAudioFastInput {
    fn drop(&mut self) {
        unsafe { sys::AAudioStream_requestStop(self.stream.0) };
    }
}

fn open_any(
    device: Option<i32>,
    mode: InputMode,
    failure: &'static Failure,
) -> Result<Arc<Stream>, String> {
    let ways: &[Way] = match mode {
        InputMode::LowLatency => &FAST_WAYS,
        InputMode::Timed => &TIMED_WAYS,
    };
    let mut passed = Vec::new();
    for &way in ways {
        match unsafe { open_stream(device, way, failure) } {
            Ok(raw) => return Ok(Arc::new(Stream(raw))),
            Err(error) => passed.push(error.to_string()),
        }
    }
    Err(passed.join("; "))
}

impl FastInput for AAudioFastInput {
    type Reader = AAudioReader;
    type Awaited = ();

    fn await_output(_: Option<&str>, _: bool) {}

    fn refused_at() -> Option<Instant> {
        None
    }

    fn open(
        device_id: Option<&str>,
        mode: InputMode,
        failure: Failure,
    ) -> Result<(Self, AAudioReader), String> {
        let device = device_of(device_id)?;
        let stream = open_any(device, mode, keep_for_good(&failure))?;
        unsafe { refuse_format(stream.0) }?;
        let burst = unsafe { sys::AAudioStream_getFramesPerBurst(stream.0) };
        let sized =
            unsafe { sys::AAudioStream_setBufferSizeInFrames(stream.0, burst * BUFFER_BURSTS) };
        if sized < 0 {
            return Err(AudioError {
                call: "AAudioStream_setBufferSizeInFrames",
                code: sized,
            }
            .to_string());
        }
        let input = Self {
            granted: unsafe { granted(stream.0) },
            stream: Arc::clone(&stream),
        };
        check("AAudioStream_requestStart", unsafe {
            sys::AAudioStream_requestStart(stream.0)
        })
        .map_err(|error| error.to_string())?;
        let run = Run::first(input.granted.sample_rate);
        Ok((input, AAudioReader::new(stream, run, failure)))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        AudioError {
            call: "the voice's microphone",
            code: code.get(),
        }
        .to_string()
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn behind_frames(&self) -> i64 {
        let written = unsafe { sys::AAudioStream_getFramesWritten(self.stream.0) };
        let read = unsafe { sys::AAudioStream_getFramesRead(self.stream.0) };
        written - read
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame and a span of nanoseconds of a stream are far below the f64 mantissa"
    )]
    fn latency_frames(&self) -> Option<f64> {
        let (frame, nanos) = unsafe { timestamp(self.stream.0) }?;
        let written = unsafe { sys::AAudioStream_getFramesWritten(self.stream.0) };
        let passed = (AAudio::clock_nanos() - nanos) as f64;
        let rate = f64::from(self.granted.sample_rate);
        Some(passed * rate / NANOS_PER_SECOND - (written - frame) as f64)
    }
}
