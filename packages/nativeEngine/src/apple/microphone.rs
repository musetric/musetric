use std::{num::NonZeroI32, sync::Arc};

use super::{
    coreaudio::{
        Device, Input as Cycle, InputFormat, InputProc, PropertyListener, buffer_frames,
        buffer_range, input_device, input_format, input_latency_frames, input_safety_frames,
        is_running, sample_rate, set_buffer_frames, uid,
    },
    device::{self, describe_microphone_loss, frames_to_nanos, watch_loss, watch_microphone},
    error::AudioError,
    ring::{CoreAudioReader, Heard},
};
use crate::{
    capture::Captured,
    input::{GrantedInput, Input},
    monitoring::{FastInput, InputFigures, InputMode, Refusal},
    output::{Failure, hear_counted},
};

const PATH: &str = "IO proc";
const VOICE_BUFFER: u32 = 128;

type Receiver = Box<dyn Fn(&Cycle<'_>) + Send + Sync>;
type Watch = PropertyListener<device::Handler>;

struct DeviceInput {
    _input: InputProc<Receiver>,
    _loss: Watch,
    heard: Arc<Heard>,
    granted: GrantedInput,
}

impl DeviceInput {
    fn start(
        device: Device,
        watch: impl FnOnce(Arc<Heard>) -> Result<Watch, AudioError>,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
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
        let loss = watch(Arc::clone(&heard))?;
        let shared = Arc::clone(&heard);
        let receiver: Receiver = Box::new(move |cycle| {
            hear_counted(|| shared.receive(cycle.time, Some(cycle.samples), cycle.channels));
        });
        let input = Self {
            _input: InputProc::start(device, receiver)?,
            _loss: loss,
            heard,
            granted,
        };
        Ok((input, reader))
    }
}

pub struct CoreAudioInput(DeviceInput);

impl CoreAudioInput {
    fn start(
        device_id: Option<&str>,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
        let device = input_device(device_id)?;
        let (input, reader) = DeviceInput::start(device, |heard| {
            watch_microphone(
                device,
                Box::new(move |now, latency_nanos| heard.follow_rate(now, latency_nanos)),
                failure,
            )
        })?;
        Ok((Self(input), reader))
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

    fn granted(&self) -> &GrantedInput {
        &self.0.granted
    }

    fn position(&self) -> Option<Captured> {
        self.0.heard.position()
    }

    fn overruns(&self) -> i32 {
        self.0.heard.overruns()
    }
}

#[derive(Clone, Copy)]
struct Told {
    sample_rate: Option<f64>,
    buffer_frames: Option<u32>,
    safety_frames: Option<u32>,
    latency_frames: Option<u32>,
}

impl Told {
    fn by(device: Device, buffer_frames: Option<u32>) -> Self {
        Self {
            sample_rate: sample_rate(device).ok(),
            buffer_frames,
            safety_frames: input_safety_frames(device).ok(),
            latency_frames: input_latency_frames(device).ok(),
        }
    }

    fn figures(self) -> Option<InputFigures> {
        let buffer_frames = self.buffer_frames?;
        let latency_frames = self.latency_frames?;
        let format = InputFormat {
            sample_rate: self.sample_rate?,
            latency_frames,
        };
        Some(InputFigures {
            sample_rate: format.whole_hertz().ok()?,
            burst_frames: buffer_frames.cast_signed(),
            latency_frames: f64::from(latency_frames)
                + f64::from(self.safety_frames?)
                + f64::from(buffer_frames),
        })
    }
}

fn voice_buffer(device: Device) -> Result<u32, AudioError> {
    if is_running(device)? {
        return buffer_frames(device);
    }
    let range = buffer_range(device)?;
    Ok(VOICE_BUFFER.clamp(*range.start(), *range.end()))
}

fn shorten_buffer(device: Device) -> Result<(), AudioError> {
    let wanted = voice_buffer(device)?;
    if buffer_frames(device)? == wanted {
        return Ok(());
    }
    set_buffer_frames(device, wanted)
}

pub struct CoreAudioVoice {
    input: DeviceInput,
    latency_frames: Option<f64>,
}

impl CoreAudioVoice {
    fn start(
        device_id: Option<&str>,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
        let device = input_device(device_id)?;
        if let Err(error) = shorten_buffer(device) {
            log::warn!("the microphone keeps its buffer for the voice: {error}");
        }
        let rate = sample_rate(device)?;
        let (input, reader) = DeviceInput::start(device, |_| watch_loss(device, rate, failure))?;
        let voice = Self {
            input,
            latency_frames: Told::by(device, buffer_frames(device).ok())
                .figures()
                .map(|figures| figures.latency_frames),
        };
        Ok((voice, reader))
    }
}

impl FastInput for CoreAudioVoice {
    type Reader = CoreAudioReader;

    fn figures(device_id: Option<&str>) -> Result<Option<InputFigures>, Refusal> {
        let device = input_device(device_id).map_err(|error| Refusal::Failed(error.to_string()))?;
        Told::by(device, voice_buffer(device).ok())
            .figures()
            .map(Some)
            .ok_or(Refusal::Untimed)
    }

    fn open(
        device_id: Option<&str>,
        _: InputMode,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), String> {
        Self::start(device_id, failure).map_err(|error| error.to_string())
    }

    fn describe_failure(code: NonZeroI32) -> String {
        describe_microphone_loss(code).to_owned()
    }

    fn granted(&self) -> &GrantedInput {
        &self.input.granted
    }

    fn behind_frames(&self) -> i64 {
        self.input.heard.held_frames()
    }

    fn latency_frames(&self) -> Option<f64> {
        self.latency_frames
    }
}

#[cfg(test)]
mod tests {
    use super::{InputFigures, Told, VOICE_BUFFER};

    const BUILT_IN: Told = Told {
        sample_rate: Some(48_000.0),
        buffer_frames: Some(VOICE_BUFFER),
        safety_frames: Some(50),
        latency_frames: Some(1_439),
    };

    #[test]
    fn counts_the_safety_offset_and_a_whole_cycle_into_the_delay() {
        assert_eq!(
            BUILT_IN.figures(),
            Some(InputFigures {
                sample_rate: 48_000,
                burst_frames: 128,
                latency_frames: 1_617.0,
            })
        );
    }

    #[test]
    fn gives_no_delay_of_a_microphone_that_tells_only_a_part() {
        let parts = [
            Told {
                sample_rate: None,
                ..BUILT_IN
            },
            Told {
                buffer_frames: None,
                ..BUILT_IN
            },
            Told {
                safety_frames: None,
                ..BUILT_IN
            },
            Told {
                latency_frames: None,
                ..BUILT_IN
            },
        ];
        for (number, part) in parts.into_iter().enumerate() {
            assert_eq!(part.figures(), None, "the part {number} is missing");
        }
    }
}
