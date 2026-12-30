use std::{num::NonZeroI32, sync::Arc};

use super::{
    coreaudio::{
        Input as Cycle, InputProc, PropertyListener, buffer_frames, input_device, input_format,
        is_built_in, uid,
    },
    device::{
        self, describe_microphone_loss, frames_to_nanos, microphone_change, watch_microphone,
    },
    error::AudioError,
    kind::Side,
    ring::{CoreAudioReader, Heard},
};
use crate::{
    capture::Captured,
    input::{GrantedInput, Input},
    output::{Failure, hear_counted},
    route::DeviceChange,
};

const PATH: &str = "IO proc";

type Receiver = Box<dyn Fn(&Cycle<'_>) + Send + Sync>;

pub struct CoreAudioInput {
    _input: InputProc<Receiver>,
    _loss: PropertyListener<device::Handler>,
    heard: Arc<Heard>,
    granted: GrantedInput,
    built_in: bool,
}

impl CoreAudioInput {
    fn start(
        device_id: Option<&str>,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
        let device = input_device(device_id)?;
        let format = input_format(device)?;
        let rate = format.whole_hertz()?;
        let (heard, reader) = Heard::open(
            rate,
            frames_to_nanos(format.latency_frames, format.sample_rate),
        )?;
        let granted = GrantedInput {
            path: PATH.to_owned(),
            device_id: uid(device)?,
            sample_rate: rate,
            burst_frames: buffer_frames(device)?.cast_signed(),
            capacity_frames: heard.capacity_frames(),
        };
        let followed = Arc::clone(&heard);
        let loss = watch_microphone(
            device,
            Box::new(move |now, latency_nanos| followed.follow_rate(now, latency_nanos)),
            failure,
        )?;
        let shared = Arc::clone(&heard);
        let receiver: Receiver = Box::new(move |cycle| {
            hear_counted(|| shared.receive(cycle.time, Some(cycle.samples), cycle.channels));
        });
        let input = Self {
            _input: InputProc::start(device, receiver)?,
            _loss: loss,
            heard,
            granted,
            built_in: is_built_in(device, Side::Input),
        };
        Ok((input, reader))
    }
}

impl Input for CoreAudioInput {
    type Reader = CoreAudioReader;

    fn open(device_id: Option<&str>, failure: Failure) -> Result<(Self, CoreAudioReader), String> {
        Self::start(device_id, failure).map_err(|error| error.to_string())
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_microphone_loss(code).to_owned()
    }

    fn change(&self, code: NonZeroI32) -> DeviceChange {
        microphone_change(code)
    }

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn is_built_in(&self) -> bool {
        self.built_in
    }

    fn position(&self) -> Option<Captured> {
        self.heard.position()
    }

    fn overruns(&self) -> i32 {
        self.heard.overruns()
    }
}
