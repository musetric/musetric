use std::{
    num::NonZeroI32,
    ops::RangeInclusive,
    sync::{
        Arc,
        atomic::{AtomicI32, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use objc2_core_audio::{
    kAudioDeviceProcessorOverload, kAudioDevicePropertyDataSource,
    kAudioDevicePropertyDeviceIsAlive, kAudioDevicePropertyNominalSampleRate,
    kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyElementMain,
    kAudioObjectUnknown,
};

use super::{
    coreaudio::{
        Device, InputFormat, PropertyListener, SYSTEM, Scope, buffer_frames, buffer_range,
        channels, data_source, has_data_source, input_format, is_alive, is_built_in,
        output_latency_frames, sample_rate, set_buffer_frames, system_device, transport, uid,
    },
    error::{AudioError, Code},
    kind::Side,
    unit::Unit,
};
use crate::{
    output::{DEFAULT_OUTPUT_CHANGED, Failure, SAMPLE_RATE},
    route::DeviceChange,
};

pub(super) const PATH: &str = "AUHAL";
pub(super) const BUFFERS: &[u32] = &[256, 512];
pub(super) const MAKES_UP_CYCLES: bool = false;
pub(super) const REST: Option<Duration> = Some(Duration::from_secs(30));
const SUBTYPE: u32 = u32::from_be_bytes(*b"ahal");
const CURRENT_DEVICE: u32 = 2_000;
const NANOS_PER_SECOND: f64 = 1_000_000_000.0;
const RATE_WAIT: Duration = Duration::from_millis(40);
const RATE_POLL: Duration = Duration::from_millis(5);
const SAME_RATE: f64 = 0.5;
const GONE: NonZeroI32 = NonZeroI32::new(1).unwrap();
const OTHER_RATE: NonZeroI32 = NonZeroI32::new(2).unwrap();
const DEFAULT_CHANGED: NonZeroI32 = NonZeroI32::new(3).unwrap();
const OTHER_SOURCE: NonZeroI32 = NonZeroI32::new(4).unwrap();
const UNREAD_RATE: NonZeroI32 = NonZeroI32::new(3).unwrap();
const NO_DEVICE: &str = "there is no output device";
const NO_RATE: &str = "the output device reports no sample rate";

pub(super) const fn describe_loss(code: NonZeroI32) -> &'static str {
    match code {
        OTHER_RATE => "the output device changed its sample rate",
        DEFAULT_CHANGED => DEFAULT_OUTPUT_CHANGED,
        OTHER_SOURCE => "the output device moved to another of its outputs",
        _ => "the output device is gone",
    }
}

pub(super) const fn change_unopened(code: NonZeroI32) -> DeviceChange {
    match code {
        GONE => DeviceChange::Gone,
        DEFAULT_CHANGED | OTHER_SOURCE => DeviceChange::TakenOver,
        _ => DeviceChange::Unknown,
    }
}

pub(super) const fn describe_microphone_loss(code: NonZeroI32) -> &'static str {
    match code {
        UNREAD_RATE => {
            "the microphone changed its sample rate, and the new rate or its latency cannot be read"
        }
        _ => "the microphone is gone",
    }
}

pub(super) const fn microphone_change(code: NonZeroI32) -> DeviceChange {
    match code {
        GONE => DeviceChange::Gone,
        _ => DeviceChange::Unknown,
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

fn is_gone(device: Device) -> bool {
    !is_alive(device).unwrap_or(false)
}

fn report_gone(device: Device, failure: &Failure) {
    if is_gone(device) {
        failure.report(GONE);
    }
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
pub(super) fn frames_to_nanos(frames: u32, rate: f64) -> i64 {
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

fn stream_frames(device_frames: u32, rate: f64) -> u32 {
    whole_frames(convert_frames(device_frames, rate, f64::from(SAMPLE_RATE)).round())
}

pub(super) type Handler = Box<dyn Fn() + Send + Sync>;

pub(super) fn watch_loss(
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

pub(super) type RateSink = Box<dyn Fn(u32, i64) + Send + Sync>;

fn read_rate(device: Device) -> Option<(u32, i64)> {
    let rate = sample_rate(device).ok()?;
    let latency_frames = input_format(device).ok()?.latency_frames;
    let hertz = InputFormat {
        sample_rate: rate,
        latency_frames,
    }
    .whole_hertz()
    .ok()?;
    Some((hertz, frames_to_nanos(latency_frames, rate)))
}

pub(super) fn watch_microphone(
    device: Device,
    sink: RateSink,
    failure: Failure,
) -> Result<PropertyListener<Handler>, AudioError> {
    let follow = Arc::new(sink);
    let report = move || {
        let started = Instant::now();
        loop {
            if !is_alive(device).unwrap_or(false) {
                failure.report(GONE);
                return;
            }
            if let Some((rate, latency_nanos)) = read_rate(device) {
                follow(rate, latency_nanos);
                return;
            }
            if started.elapsed() >= RATE_WAIT {
                log::error!("{}", describe_microphone_loss(UNREAD_RATE));
                failure.report(UNREAD_RATE);
                return;
            }
            thread::sleep(RATE_POLL);
        }
    };
    let listener = PropertyListener::<Handler>::listen(
        device,
        &[
            kAudioDevicePropertyDeviceIsAlive,
            kAudioDevicePropertyNominalSampleRate,
        ],
        Box::new(report.clone()),
    )?;
    report();
    Ok(listener)
}

fn watch_default(
    device: Device,
    failure: Failure,
) -> Result<PropertyListener<Handler>, AudioError> {
    let report_move = move || {
        let Ok(default) = system_device(kAudioHardwarePropertyDefaultOutputDevice) else {
            return;
        };
        if default != device && default != kAudioObjectUnknown {
            log::info!(
                "the system's default output is the device {default} of the kind {} now, the engine leaves the device {device}",
                kind_of(default)
            );
            failure.report(DEFAULT_CHANGED);
        }
    };
    let listener = PropertyListener::<Handler>::listen(
        SYSTEM,
        &[kAudioHardwarePropertyDefaultOutputDevice],
        Box::new(report_move.clone()),
    )?;
    report_move();
    Ok(listener)
}

fn watch_source(
    device: Device,
    failure: Failure,
) -> Result<Option<PropertyListener<Handler>>, AudioError> {
    if !has_data_source(device, Side::Output) {
        return Ok(None);
    }
    let opened = data_source(device, Side::Output).ok();
    PropertyListener::<Handler>::listen_in(
        device,
        Scope::Output,
        &[(
            kAudioDevicePropertyDataSource,
            kAudioObjectPropertyElementMain,
        )],
        Box::new(move || {
            if data_source(device, Side::Output).ok() != opened {
                failure.report(OTHER_SOURCE);
            }
        }),
    )
    .map(Some)
}

fn watch_overloads(
    device: Device,
    overloads: Arc<AtomicI32>,
) -> Result<PropertyListener<Handler>, AudioError> {
    PropertyListener::<Handler>::listen(
        device,
        &[kAudioDeviceProcessorOverload],
        Box::new(move || {
            overloads.fetch_add(1, Ordering::Relaxed);
        }),
    )
}

pub(super) struct Route {
    device: Device,
    rate: f64,
    buffers: RangeInclusive<u32>,
    pub(super) device_id: Option<String>,
    pub(super) latency_nanos: i64,
    pub(super) is_mono: bool,
    pub(super) built_in: bool,
    pub(super) widest_buffer: u32,
    pub(super) overloads: Arc<AtomicI32>,
    _listeners: [PropertyListener<Handler>; 3],
    _source: Option<PropertyListener<Handler>>,
    failure: Failure,
}

impl Route {
    pub(super) fn open(buffer_frames: u32, failure: Failure) -> Result<(Self, Unit), AudioError> {
        let device = default_device()?;
        let rate = sample_rate(device)?;
        if rate <= 0.0 {
            return Err(AudioError::Unexpected(NO_RATE));
        }
        Self::open_device(device, rate, buffer_frames, failure)
    }

    fn open_device(
        device: Device,
        rate: f64,
        buffer_frames: u32,
        failure: Failure,
    ) -> Result<(Self, Unit), AudioError> {
        let opening = failure.clone();
        Self::set_up(device, rate, buffer_frames, failure)
            .inspect_err(|_| report_gone(device, &opening))
    }

    fn set_up(
        device: Device,
        rate: f64,
        buffer_frames: u32,
        failure: Failure,
    ) -> Result<(Self, Unit), AudioError> {
        let latency_frames = output_latency_frames(device)?;
        log::info!(
            "the output device {device} of the kind {} runs at {rate} Hz and is heard {latency_frames} frames after the stamp",
            kind_of(device)
        );
        let buffers = buffer_range(device)?;
        let widest_buffer = stream_frames(*buffers.end(), rate);
        let overloads = Arc::new(AtomicI32::new(0));
        let route = Self {
            device,
            device_id: uid(device).ok(),
            rate,
            buffers,
            latency_nanos: frames_to_nanos(latency_frames, rate),
            is_mono: channels(device, Scope::Output)? == 1,
            built_in: is_built_in(device, Side::Output),
            widest_buffer,
            overloads: Arc::clone(&overloads),
            _listeners: [
                watch_loss(device, rate, failure.clone())?,
                watch_default(device, failure.clone())?,
                watch_overloads(device, overloads)?,
            ],
            _source: watch_source(device, failure.clone())?,
            failure,
        };
        route.set_buffer_frames(buffer_frames)?;
        let unit = Unit::new(SUBTYPE)?;
        unit.set_number(CURRENT_DEVICE, device)?;
        Ok((route, unit))
    }

    pub(super) fn change(&self, code: NonZeroI32) -> DeviceChange {
        let device = self.device;
        let change = change_unopened(code);
        if change != DeviceChange::TakenOver {
            return change;
        }
        if is_gone(device) {
            return DeviceChange::Gone;
        }
        log::info!("the device {device} is still there, so another output took over");
        change
    }

    pub(super) fn report_gone(&self) {
        report_gone(self.device, &self.failure);
    }

    pub(super) fn buffer_frames(&self) -> Result<u32, AudioError> {
        let frames = buffer_frames(self.device).inspect_err(|_| self.report_gone())?;
        Ok(stream_frames(frames, self.rate))
    }

    pub(super) fn set_buffer_frames(&self, stream_frames: u32) -> Result<(), AudioError> {
        let frames = convert_frames(stream_frames, f64::from(SAMPLE_RATE), self.rate).floor();
        set_buffer_frames(
            self.device,
            whole_frames(frames).clamp(*self.buffers.start(), *self.buffers.end()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::apple::coreaudio::system_devices;

    const NO_LONGER_THERE: Device = Device::MAX;

    #[test]
    fn an_opening_that_fails_on_a_dead_device_tells_that_it_is_gone() {
        let failure = Failure::of_this_thread();

        let opened = Route::open_device(NO_LONGER_THERE, 48_000.0, 256, failure.clone());

        assert!(opened.is_err());
        assert_eq!(
            failure.code().map(change_unopened),
            Some(DeviceChange::Gone)
        );
    }

    #[test]
    fn a_device_that_is_still_there_is_not_told_as_gone() {
        let failure = Failure::of_this_thread();

        let devices = system_devices().ok().expect("the HAL lists its devices");
        for device in devices {
            report_gone(device, &failure);
        }

        assert_eq!(failure.code(), None);
    }
}
