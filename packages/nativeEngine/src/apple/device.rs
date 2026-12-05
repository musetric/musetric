use std::{num::NonZeroI32, ops::RangeInclusive};

use objc2_core_audio::{
    kAudioDevicePropertyDeviceIsAlive, kAudioDevicePropertyNominalSampleRate,
    kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectUnknown,
};

use super::{
    coreaudio::{
        Device, PropertyListener, SYSTEM, Scope, buffer_frames, buffer_range, channels, is_alive,
        output_latency_frames, sample_rate, set_buffer_frames, system_device, transport,
    },
    error::{AudioError, Code},
    unit::Unit,
};
use crate::output::{Failure, SAMPLE_RATE};

pub(super) const PATH: &str = "AUHAL";
const SUBTYPE: u32 = u32::from_be_bytes(*b"ahal");
const CURRENT_DEVICE: u32 = 2_000;
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const SAME_RATE: f64 = 0.5;
const GONE: NonZeroI32 = NonZeroI32::new(1).unwrap();
const OTHER_RATE: NonZeroI32 = NonZeroI32::new(2).unwrap();
const NO_DEVICE: &str = "there is no output device";
const NO_RATE: &str = "the output device reports no sample rate";

pub(super) const fn describe_loss(code: NonZeroI32) -> &'static str {
    match code {
        OTHER_RATE => "the output device changed its sample rate",
        _ => "the output device is gone",
    }
}

fn default_device() -> Result<Device, AudioError> {
    let device = system_device(kAudioHardwarePropertyDefaultOutputDevice)?;
    if device == kAudioObjectUnknown {
        return Err(AudioError::Unexpected(NO_DEVICE));
    }
    Ok(device)
}

fn kind_of(device: Device) -> String {
    transport(device).map_or_else(
        |error| error.to_string(),
        |kind| Code(kind.cast_signed()).to_string(),
    )
}

fn find_loss(device: Device, opened_rate: f64) -> Option<NonZeroI32> {
    match (is_alive(device), sample_rate(device)) {
        (Ok(true), Ok(rate)) if (rate - opened_rate).abs() < SAME_RATE => None,
        (Ok(true), Ok(_)) => Some(OTHER_RATE),
        _ => Some(GONE),
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the latency of a device is seconds at most"
)]
fn frames_to_nanos(frames: u32, rate: f64) -> i64 {
    (f64::from(frames) / rate * NANOS_PER_SECOND) as i64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a buffer is thousands of frames at most"
)]
fn whole_frames(frames: f64) -> u32 {
    frames as u32
}

fn convert_frames(frames: u32, from_rate: f64, to_rate: f64) -> f64 {
    f64::from(frames) * to_rate / from_rate
}

type Handler = Box<dyn Fn() + Send + Sync>;

fn watch_loss(
    device: Device,
    rate: f64,
    failure: Failure,
) -> Result<PropertyListener<Handler>, AudioError> {
    let report_loss = move || {
        if let Some(code) = find_loss(device, rate) {
            failure.report(code);
        }
    };
    let listener = PropertyListener::<Handler>::listen(
        device,
        &[
            kAudioDevicePropertyDeviceIsAlive,
            kAudioDevicePropertyNominalSampleRate,
        ],
        Box::new(report_loss.clone()),
    )?;
    report_loss();
    Ok(listener)
}

fn watch_default() -> Result<PropertyListener<Handler>, AudioError> {
    PropertyListener::listen(
        SYSTEM,
        &[kAudioHardwarePropertyDefaultOutputDevice],
        Box::new(|| {
            log::info!("the system has another default output, the engine stays on its own");
        }),
    )
}

pub(super) struct OutputDevice {
    device: Device,
    rate: f64,
    buffers: RangeInclusive<u32>,
    pub(super) latency_nanos: i64,
    pub(super) is_mono: bool,
    _listeners: [PropertyListener<Handler>; 2],
}

impl OutputDevice {
    pub(super) fn open(failure: Failure) -> Result<Self, AudioError> {
        let device = default_device()?;
        let rate = sample_rate(device)?;
        if rate <= 0.0 {
            return Err(AudioError::Unexpected(NO_RATE));
        }
        let latency_frames = output_latency_frames(device)?;
        log::info!(
            "the output device of the kind {} runs at {rate} Hz and is heard {latency_frames} frames after the stamp",
            kind_of(device)
        );
        Ok(Self {
            device,
            rate,
            buffers: buffer_range(device)?,
            latency_nanos: frames_to_nanos(latency_frames, rate),
            is_mono: channels(device, Scope::Output)? == 1,
            _listeners: [watch_loss(device, rate, failure)?, watch_default()?],
        })
    }

    pub(super) fn unit(&self) -> Result<Unit, AudioError> {
        let unit = Unit::new(SUBTYPE)?;
        unit.set_number(CURRENT_DEVICE, self.device)?;
        Ok(unit)
    }

    fn stream_frames(&self, device_frames: u32) -> u32 {
        whole_frames(convert_frames(device_frames, self.rate, f64::from(SAMPLE_RATE)).round())
    }

    pub(super) fn buffer_frames(&self) -> Result<u32, AudioError> {
        Ok(self.stream_frames(buffer_frames(self.device)?))
    }

    pub(super) fn set_buffer_frames(&self, stream_frames: u32) -> Result<(), AudioError> {
        let frames = convert_frames(stream_frames, f64::from(SAMPLE_RATE), self.rate).floor();
        set_buffer_frames(
            self.device,
            whole_frames(frames).clamp(*self.buffers.start(), *self.buffers.end()),
        )
    }

    pub(super) fn widest_buffer(&self) -> u32 {
        self.stream_frames(*self.buffers.end())
    }
}
