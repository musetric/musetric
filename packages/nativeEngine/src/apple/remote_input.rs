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
    output::{Failure, SAMPLE_RATE},
};

const NOT_GRANTED: &str = "the app has no permission to record";

pub struct RemoteIoInput {
    listener: Listener,
    _route: InputRoute,
    granted: GrantedInput,
}

impl RemoteIoInput {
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
            _route: route,
            granted,
        };
        Ok((input, reader))
    }
}

impl Input for RemoteIoInput {
    type Reader = CoreAudioReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, CoreAudioReader), String> {
        Self::start(device_id, failure).map_err(|error| error.to_string())
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_input_loss(code).to_owned()
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn position(&self) -> Option<Captured> {
        self.listener.position()
    }

    fn overruns(&self) -> i32 {
        self.listener.overruns()
    }
}
