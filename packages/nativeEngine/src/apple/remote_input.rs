use std::{num::NonZeroI32, time::Instant};

use super::{
    permission::{Permission, record_permission},
    ring::{CoreAudioReader, Heard},
    session::{
        AwaitedVoice, InputRoute, Listener, PATH, describe_input_loss, input_change,
        voice_refused_at,
    },
};
use crate::{
    capture::Captured,
    input::{GrantedInput, Input},
    monitoring::{FastInput, InputMode},
    output::{Failure, SAMPLE_RATE},
    route::DeviceChange,
    unit_input::Ear,
};

const NOT_GRANTED: &str = "the app has no permission to record";
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;

struct SessionInput {
    listener: Listener,
    route: InputRoute,
    granted: GrantedInput,
}

impl SessionInput {
    fn start<Wrapped>(
        device_id: Option<&str>,
        failure: Failure,
        ear: Ear,
        wrap: fn(Self) -> Wrapped,
    ) -> Result<(Wrapped, CoreAudioReader), String> {
        if !matches!(record_permission(), Permission::Granted) {
            return Err(NOT_GRANTED.to_owned());
        }
        let route = InputRoute::open(device_id, failure).map_err(|error| error.to_string())?;
        let (heard, reader) =
            Heard::open(SAMPLE_RATE, route.latency_nanos).map_err(|error| error.to_string())?;
        let mut granted = GrantedInput {
            path: PATH.to_owned(),
            device_id: route.id.clone(),
            sample_rate: SAMPLE_RATE,
            burst_frames: route.buffer_frames.cast_signed(),
            capacity_frames: heard.capacity_frames(),
        };
        let listener = Listener::join(heard, ear).map_err(|error| error.to_string())?;
        if let Some(frames) = listener.buffer_frames {
            granted.burst_frames = frames.cast_signed();
        }
        let input = Self {
            listener,
            route,
            granted,
        };
        Ok((wrap(input), reader))
    }
}

pub struct RemoteIoInput(SessionInput);

impl Input for RemoteIoInput {
    type Reader = CoreAudioReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, CoreAudioReader), String> {
        SessionInput::start(device_id, failure, Ear::Take, Self)
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_input_loss(code).to_owned()
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        input_change(code)
    }

    fn granted(&self) -> &GrantedInput {
        &self.0.granted
    }

    fn is_built_in(&self) -> bool {
        self.0.route.built_in
    }

    fn position(&self) -> Option<Captured> {
        self.0.listener.position()
    }

    fn overruns(&self) -> i32 {
        self.0.listener.overruns()
    }
}

pub struct RemoteIoVoice(SessionInput);

impl FastInput for RemoteIoVoice {
    type Reader = CoreAudioReader;
    type Awaited = AwaitedVoice;

    fn await_output(device_id: Option<&str>, usb_headphones: bool) -> AwaitedVoice {
        AwaitedVoice::new(device_id, usb_headphones)
    }

    fn refused_at() -> Option<Instant> {
        voice_refused_at()
    }

    fn behind_frames(&self) -> i64 {
        self.0.listener.held_frames()
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the latency of a microphone is milliseconds, far below the f64 mantissa"
    )]
    fn latency_frames(&self) -> Option<f64> {
        Some(self.0.route.latency_nanos as f64 * f64::from(SAMPLE_RATE) / NANOS_PER_SECOND)
    }

    fn granted(&self) -> &GrantedInput {
        &self.0.granted
    }

    fn open(
        device_id: Option<&str>,
        _: InputMode,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), String> {
        SessionInput::start(device_id, failure.clone(), Ear::Voice(failure), Self)
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_input_loss(code).to_owned()
    }
}
