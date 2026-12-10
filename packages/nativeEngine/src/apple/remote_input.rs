use std::num::NonZeroI32;

use super::{
    error::AudioError,
    permission::{Permission, record_permission},
    ring::{CoreAudioReader, Heard},
    session::{InputRoute, Listener, PATH, describe_input_loss},
};
use crate::{
    capture::Captured,
    input::{GrantedInput, Input},
    monitoring::FastInput,
    output::{Failure, SAMPLE_RATE},
};

const NOT_GRANTED: &str = "the app has no permission to record";
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;

struct SessionInput {
    listener: Listener,
    route: InputRoute,
    granted: GrantedInput,
}

impl SessionInput {
    fn start(
        device_id: Option<&str>,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
        if !matches!(record_permission(), Permission::Granted) {
            return Err(AudioError::Unexpected(NOT_GRANTED));
        }
        let route = InputRoute::open(device_id, failure)?;
        let (heard, reader) = Heard::open(SAMPLE_RATE, route.latency_nanos)?;
        let mut granted = GrantedInput {
            path: PATH.to_owned(),
            device_id: route.id.clone(),
            sample_rate: SAMPLE_RATE,
            burst_frames: route.buffer_frames.cast_signed(),
            capacity_frames: heard.capacity_frames(),
        };
        let listener = Listener::join(heard)?;
        if let Some(frames) = listener.buffer_frames {
            granted.burst_frames = frames.cast_signed();
        }
        let input = Self {
            listener,
            route,
            granted,
        };
        Ok((input, reader))
    }
}

pub struct RemoteIoInput(SessionInput);

impl Input for RemoteIoInput {
    type Reader = CoreAudioReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, CoreAudioReader), String> {
        let (input, reader) =
            SessionInput::start(device_id, failure).map_err(|error| error.to_string())?;
        Ok((Self(input), reader))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_input_loss(code).to_owned()
    }

    fn granted(&self) -> &GrantedInput {
        &self.0.granted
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

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, CoreAudioReader), String> {
        let (input, reader) =
            SessionInput::start(device_id, failure).map_err(|error| error.to_string())?;
        Ok((Self(input), reader))
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_input_loss(code).to_owned()
    }

    fn granted(&self) -> &GrantedInput {
        &self.0.granted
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
}
