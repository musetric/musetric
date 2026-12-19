#![expect(
    unsafe_code,
    reason = "CoreAudio reaches the audio devices only through its C interface"
)]

use std::{
    ffi::c_void,
    mem::{MaybeUninit, offset_of, size_of},
    ops::RangeInclusive,
    ptr::{self, NonNull},
    slice,
};

use objc2_core_audio::{
    AudioDeviceCreateIOProcID, AudioDeviceDestroyIOProcID, AudioDeviceIOProcID, AudioDeviceStart,
    AudioDeviceStop, AudioObjectAddPropertyListener, AudioObjectGetPropertyData,
    AudioObjectGetPropertyDataSize, AudioObjectHasProperty, AudioObjectID,
    AudioObjectPropertyAddress, AudioObjectPropertyListenerProc, AudioObjectPropertyScope,
    AudioObjectPropertySelector, AudioObjectRemovePropertyListener, AudioObjectSetPropertyData,
    kAudioDevicePropertyBufferFrameSize, kAudioDevicePropertyBufferFrameSizeRange,
    kAudioDevicePropertyDataSource, kAudioDevicePropertyDeviceIsAlive,
    kAudioDevicePropertyDeviceUID, kAudioDevicePropertyLatency, kAudioDevicePropertyMute,
    kAudioDevicePropertyNominalSampleRate, kAudioDevicePropertyStreamConfiguration,
    kAudioDevicePropertyStreams, kAudioDevicePropertyTransportType,
    kAudioDevicePropertyVolumeDecibels, kAudioDeviceTransportTypeBluetooth,
    kAudioDeviceTransportTypeBluetoothLE, kAudioHardwareBadDeviceError,
    kAudioHardwareBadObjectError, kAudioHardwarePropertyDefaultInputDevice,
    kAudioHardwarePropertyDevices, kAudioHardwarePropertyTranslateUIDToDevice,
    kAudioObjectPropertyElementMain, kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal,
    kAudioObjectPropertyScopeInput, kAudioObjectPropertyScopeOutput, kAudioObjectSystemObject,
    kAudioObjectUnknown, kAudioStreamPropertyLatency, kAudioStreamPropertyVirtualFormat,
};
use objc2_core_audio_types::{
    AudioBuffer, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp, AudioValueRange,
    kAudioFormatFlagIsFloat, kAudioFormatLinearPCM,
};
use objc2_core_foundation::{CFRetained, CFString};

use super::{
    error::AudioError,
    gate::Gated,
    kind::{Side, of_device},
};
use crate::endpoint::EndpointKind;

const NO_ERROR: i32 = 0;
const GONE_DEVICE: i32 = kAudioHardwareBadDeviceError;
const GONE_OBJECT: i32 = kAudioHardwareBadObjectError;
const FLOAT_BITS: u32 = 32;
pub const SYSTEM: AudioObjectID = kAudioObjectSystemObject.cast_unsigned();
const WRONG_SIZE: &str = "CoreAudio answered with a value of another size";
const NO_STRING: &str = "CoreAudio answered with no string";
const NO_INPUT: &str = "the device has no input";
const NO_OUTPUT: &str = "the device has no output";
const NOT_FLOAT: &str = "the microphone does not deliver 32-bit float samples";
const DEFAULT_DEVICE: &str = "default";
const DEVICE_GONE: &str = "the microphone is not connected";
const NO_RATE: &str = "the microphone reports no sample rate";

pub type Device = AudioObjectID;

fn check(status: i32) -> Result<(), AudioError> {
    if status == NO_ERROR {
        Ok(())
    } else {
        Err(AudioError::Status(status))
    }
}

fn log_unless_gone(result: Result<(), AudioError>, failure: &str) {
    match result {
        Ok(()) | Err(AudioError::Status(GONE_DEVICE | GONE_OBJECT)) => {}
        Err(error) => log::error!("{failure}: {error}"),
    }
}

#[derive(Clone, Copy)]
pub enum Scope {
    Global,
    Input,
    Output,
}

impl Scope {
    fn raw(self) -> AudioObjectPropertyScope {
        match self {
            Self::Global => kAudioObjectPropertyScopeGlobal,
            Self::Input => kAudioObjectPropertyScopeInput,
            Self::Output => kAudioObjectPropertyScopeOutput,
        }
    }
}

fn address(selector: AudioObjectPropertySelector, scope: Scope) -> AudioObjectPropertyAddress {
    address_at(selector, scope, kAudioObjectPropertyElementMain)
}

fn address_at(
    selector: AudioObjectPropertySelector,
    scope: Scope,
    element: u32,
) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress {
        mSelector: selector,
        mScope: scope.raw(),
        mElement: element,
    }
}

fn byte_size<T>(count: usize) -> u32 {
    u32::try_from(count * size_of::<T>()).unwrap_or(u32::MAX)
}

trait Plain: Copy {}

impl Plain for u32 {}

impl Plain for u64 {}

impl Plain for f32 {}

impl Plain for f64 {}

impl Plain for AudioStreamBasicDescription {}

impl Plain for AudioValueRange {}

impl Plain for *const CFString {}

fn read<T: Plain>(
    object: AudioObjectID,
    address: AudioObjectPropertyAddress,
    qualifier: Option<&*const CFString>,
) -> Result<T, AudioError> {
    let mut value = MaybeUninit::<T>::uninit();
    let expected = byte_size::<T>(1);
    let mut size = expected;
    let (qualifier_size, qualifier_data) = qualifier.map_or((0, ptr::null()), |reference| {
        (
            byte_size::<*const CFString>(1),
            ptr::from_ref(reference).cast(),
        )
    });
    check(unsafe {
        AudioObjectGetPropertyData(
            object,
            NonNull::from(&address),
            qualifier_size,
            qualifier_data,
            NonNull::from(&mut size),
            NonNull::from(&mut value).cast(),
        )
    })?;
    if size != expected {
        return Err(AudioError::Unexpected(WRONG_SIZE));
    }
    Ok(unsafe { value.assume_init() })
}

fn read_size(
    object: AudioObjectID,
    address: AudioObjectPropertyAddress,
) -> Result<usize, AudioError> {
    let mut size = 0;
    check(unsafe {
        AudioObjectGetPropertyDataSize(
            object,
            NonNull::from(&address),
            0,
            ptr::null(),
            NonNull::from(&mut size),
        )
    })?;
    Ok(size as usize)
}

fn write<T: Plain>(
    object: AudioObjectID,
    address: AudioObjectPropertyAddress,
    value: &T,
) -> Result<(), AudioError> {
    check(unsafe {
        AudioObjectSetPropertyData(
            object,
            NonNull::from(&address),
            0,
            ptr::null(),
            byte_size::<T>(1),
            NonNull::from(value).cast(),
        )
    })
}

fn read_into<T: Plain>(
    object: AudioObjectID,
    address: AudioObjectPropertyAddress,
    data: &mut [T],
) -> Result<usize, AudioError> {
    if data.is_empty() {
        return Ok(0);
    }
    let mut size = byte_size::<T>(data.len());
    check(unsafe {
        AudioObjectGetPropertyData(
            object,
            NonNull::from(&address),
            0,
            ptr::null(),
            NonNull::from(&mut size),
            NonNull::from(data).cast(),
        )
    })?;
    Ok(size as usize)
}

fn read_objects(
    object: AudioObjectID,
    selector: AudioObjectPropertySelector,
    scope: Scope,
) -> Result<Vec<AudioObjectID>, AudioError> {
    let property = address(selector, scope);
    let count = read_size(object, property)? / size_of::<AudioObjectID>();
    let mut objects = vec![kAudioObjectUnknown; count];
    let read = read_into(object, property, &mut objects)?;
    objects.truncate(read / size_of::<AudioObjectID>());
    Ok(objects)
}

fn read_string(
    object: AudioObjectID,
    selector: AudioObjectPropertySelector,
) -> Result<String, AudioError> {
    let reference: *const CFString = read(object, address(selector, Scope::Global), None)?;
    let string = NonNull::new(reference.cast_mut())
        .map(|string| unsafe { CFRetained::from_raw(string) })
        .ok_or(AudioError::Unexpected(NO_STRING))?;
    Ok(string.to_string())
}

pub fn system_devices() -> Result<Vec<Device>, AudioError> {
    read_objects(SYSTEM, kAudioHardwarePropertyDevices, Scope::Global)
}

pub fn system_device(selector: AudioObjectPropertySelector) -> Result<Device, AudioError> {
    read(SYSTEM, address(selector, Scope::Global), None)
}

pub fn device_of_uid(device_uid: &str) -> Result<Device, AudioError> {
    let string = CFString::from_str(device_uid);
    let reference: *const CFString = &raw const *string;
    read(
        SYSTEM,
        address(kAudioHardwarePropertyTranslateUIDToDevice, Scope::Global),
        Some(&reference),
    )
}

pub fn input_device(device_id: Option<&str>) -> Result<Device, AudioError> {
    let device = match device_id {
        None | Some("" | DEFAULT_DEVICE) => system_device(kAudioHardwarePropertyDefaultInputDevice),
        Some(id) => device_of_uid(id),
    }?;
    if device == kAudioObjectUnknown {
        return Err(AudioError::Unexpected(DEVICE_GONE));
    }
    Ok(device)
}

pub fn uid(device: Device) -> Result<String, AudioError> {
    read_string(device, kAudioDevicePropertyDeviceUID)
}

pub fn name(device: Device) -> Result<String, AudioError> {
    read_string(device, kAudioObjectPropertyName)
}

pub fn transport(device: Device) -> Result<u32, AudioError> {
    read(
        device,
        address(kAudioDevicePropertyTransportType, Scope::Global),
        None,
    )
}

#[must_use]
pub fn is_bluetooth(transport: u32) -> bool {
    [
        kAudioDeviceTransportTypeBluetooth,
        kAudioDeviceTransportTypeBluetoothLE,
    ]
    .contains(&transport)
}

pub fn channels(device: Device, scope: Scope) -> Result<u32, AudioError> {
    let property = address(kAudioDevicePropertyStreamConfiguration, scope);
    let size = read_size(device, property)?;
    let mut storage = vec![0_u64; size.div_ceil(size_of::<u64>())];
    let header = offset_of!(AudioBufferList, mBuffers);
    let read = read_into(device, property, &mut storage)?;
    if read < header {
        return Ok(0);
    }
    let list = storage.as_ptr().cast::<AudioBufferList>();
    let count = (unsafe { (*list).mNumberBuffers } as usize)
        .min((read - header) / size_of::<AudioBuffer>());
    let buffers = unsafe {
        slice::from_raw_parts((&raw const (*list).mBuffers).cast::<AudioBuffer>(), count)
    };
    Ok(buffers.iter().map(|buffer| buffer.mNumberChannels).sum())
}

pub(super) fn is_alive(device: Device) -> Result<bool, AudioError> {
    let alive: u32 = read(
        device,
        address(kAudioDevicePropertyDeviceIsAlive, Scope::Global),
        None,
    )?;
    Ok(alive != 0)
}

pub(super) fn sample_rate(device: Device) -> Result<f64, AudioError> {
    read(
        device,
        address(kAudioDevicePropertyNominalSampleRate, Scope::Global),
        None,
    )
}

pub(super) fn buffer_frames(device: Device) -> Result<u32, AudioError> {
    read(
        device,
        address(kAudioDevicePropertyBufferFrameSize, Scope::Global),
        None,
    )
}

pub(super) fn set_buffer_frames(device: Device, frames: u32) -> Result<(), AudioError> {
    write(
        device,
        address(kAudioDevicePropertyBufferFrameSize, Scope::Global),
        &frames,
    )
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a buffer of a device is thousands of frames at most"
)]
pub(super) fn buffer_range(device: Device) -> Result<RangeInclusive<u32>, AudioError> {
    let range: AudioValueRange = read(
        device,
        address(kAudioDevicePropertyBufferFrameSizeRange, Scope::Global),
        None,
    )?;
    Ok(range.mMinimum as u32..=range.mMaximum as u32)
}

fn first_stream(device: Device, scope: Scope) -> Result<Option<AudioObjectID>, AudioError> {
    let streams = read_objects(device, kAudioDevicePropertyStreams, scope)?;
    Ok(streams.first().copied())
}

fn latency_frames(device: Device, stream: AudioObjectID, scope: Scope) -> Result<u32, AudioError> {
    let of_device: u32 = read(device, address(kAudioDevicePropertyLatency, scope), None)?;
    let of_stream: u32 = read(
        stream,
        address(kAudioStreamPropertyLatency, Scope::Global),
        None,
    )?;
    Ok(of_device + of_stream)
}

pub(super) fn output_latency_frames(device: Device) -> Result<u32, AudioError> {
    let stream = first_stream(device, Scope::Output)?.ok_or(AudioError::Unexpected(NO_OUTPUT))?;
    latency_frames(device, stream, Scope::Output)
}

pub fn data_source(device: Device, side: Side) -> Result<u32, AudioError> {
    read(
        device,
        address(kAudioDevicePropertyDataSource, scope_of(side)),
        None,
    )
}

pub(super) fn has_data_source(device: Device, side: Side) -> bool {
    has(
        device,
        address(kAudioDevicePropertyDataSource, scope_of(side)),
    )
}

const fn scope_of(side: Side) -> Scope {
    match side {
        Side::Output => Scope::Output,
        Side::Input => Scope::Input,
    }
}

pub fn endpoint_kind(device: Device, side: Side) -> Result<EndpointKind, AudioError> {
    let found = transport(device)?;
    Ok(of_device(found, data_source(device, side).ok(), side))
}

#[must_use]
pub fn is_built_in(device: Device, side: Side) -> bool {
    endpoint_kind(device, side)
        .inspect_err(|error| log::warn!("the device {device} tells not what it is: {error}"))
        .is_ok_and(|kind| kind == EndpointKind::BuiltIn)
}

fn has(device: Device, property: AudioObjectPropertyAddress) -> bool {
    unsafe { AudioObjectHasProperty(device, NonNull::from(&property)) }
}

pub(super) fn volume_elements(device: Device, channels: u32) -> Vec<u32> {
    let main = kAudioObjectPropertyElementMain;
    let volume = |element| {
        has(
            device,
            address_at(kAudioDevicePropertyVolumeDecibels, Scope::Output, element),
        )
    };
    if volume(main) {
        return vec![main];
    }
    (1..=channels).filter(|&channel| volume(channel)).collect()
}

pub(super) fn volume_decibels(device: Device, element: u32) -> Result<f32, AudioError> {
    read(
        device,
        address_at(kAudioDevicePropertyVolumeDecibels, Scope::Output, element),
        None,
    )
}

pub(super) fn is_muted(device: Device) -> Result<bool, AudioError> {
    let mute = address(kAudioDevicePropertyMute, Scope::Output);
    if !has(device, mute) {
        return Ok(false);
    }
    let muted: u32 = read(device, mute, None)?;
    Ok(muted != 0)
}

pub struct InputFormat {
    pub sample_rate: f64,
    pub latency_frames: u32,
}

impl InputFormat {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a sample rate is rounded to whole hertz and checked to be positive"
    )]
    pub fn whole_hertz(&self) -> Result<u32, AudioError> {
        let hertz = self.sample_rate.round();
        if (1.0..=f64::from(u32::MAX)).contains(&hertz) {
            Ok(hertz as u32)
        } else {
            Err(AudioError::Unexpected(NO_RATE))
        }
    }
}

pub fn input_format(device: Device) -> Result<InputFormat, AudioError> {
    let stream = first_stream(device, Scope::Input)?.ok_or(AudioError::Unexpected(NO_INPUT))?;
    let format: AudioStreamBasicDescription = read(
        stream,
        address(kAudioStreamPropertyVirtualFormat, Scope::Global),
        None,
    )?;
    if format.mFormatID != kAudioFormatLinearPCM
        || format.mFormatFlags & kAudioFormatFlagIsFloat == 0
        || format.mBitsPerChannel != FLOAT_BITS
    {
        return Err(AudioError::Unexpected(NOT_FLOAT));
    }
    Ok(InputFormat {
        sample_rate: format.mSampleRate,
        latency_frames: latency_frames(device, stream, Scope::Input)?,
    })
}

pub struct Input<'data> {
    pub time: &'data AudioTimeStamp,
    pub samples: &'data [f32],
    pub channels: usize,
}

unsafe extern "C-unwind" fn receive<H: Fn(&Input<'_>) + 'static>(
    _: AudioObjectID,
    _: NonNull<AudioTimeStamp>,
    input: NonNull<AudioBufferList>,
    time: NonNull<AudioTimeStamp>,
    _: NonNull<AudioBufferList>,
    _: NonNull<AudioTimeStamp>,
    data: *mut c_void,
) -> i32 {
    let list = unsafe { input.as_ref() };
    let [buffer] = &list.mBuffers;
    if list.mNumberBuffers == 0 || buffer.mData.is_null() || buffer.mNumberChannels == 0 {
        return NO_ERROR;
    }
    let samples = unsafe {
        slice::from_raw_parts(
            buffer.mData.cast_const().cast::<f32>(),
            buffer.mDataByteSize as usize / size_of::<f32>(),
        )
    };
    let received = Input {
        time: unsafe { time.as_ref() },
        samples,
        channels: buffer.mNumberChannels as usize,
    };
    unsafe { Gated::<H>::enter(data, |handler| handler(&received)) };
    NO_ERROR
}

pub struct InputProc<H: 'static> {
    device: Device,
    id: AudioDeviceIOProcID,
    _handler: Gated<H>,
}

impl<H: Fn(&Input<'_>) + Send + Sync> InputProc<H> {
    pub fn start(device: Device, handler: H) -> Result<Self, AudioError> {
        let gated = Gated::new(handler);
        let mut id: AudioDeviceIOProcID = None;
        check(unsafe {
            AudioDeviceCreateIOProcID(
                device,
                Some(receive::<H>),
                gated.context(),
                NonNull::from(&mut id),
            )
        })?;
        let input = Self {
            device,
            id,
            _handler: gated,
        };
        check(unsafe { AudioDeviceStart(input.device, input.id) })?;
        Ok(input)
    }
}

impl<H> Drop for InputProc<H> {
    fn drop(&mut self) {
        log_unless_gone(
            check(unsafe { AudioDeviceStop(self.device, self.id) }),
            "could not stop the microphone",
        );
        log_unless_gone(
            check(unsafe { AudioDeviceDestroyIOProcID(self.device, self.id) }),
            "could not release the microphone",
        );
    }
}

unsafe extern "C-unwind" fn changed<H: Fn() + 'static>(
    _: AudioObjectID,
    _: u32,
    _: NonNull<AudioObjectPropertyAddress>,
    data: *mut c_void,
) -> i32 {
    unsafe { Gated::<H>::enter(data, |handler| handler()) };
    NO_ERROR
}

pub struct PropertyListener<H: 'static> {
    object: AudioObjectID,
    addresses: Vec<AudioObjectPropertyAddress>,
    listener: AudioObjectPropertyListenerProc,
    handler: Gated<H>,
}

impl<H: Fn() + Send + Sync> PropertyListener<H> {
    pub fn listen(
        object: AudioObjectID,
        selectors: &[AudioObjectPropertySelector],
        handler: H,
    ) -> Result<Self, AudioError> {
        let properties: Vec<_> = selectors
            .iter()
            .map(|selector| address(*selector, Scope::Global))
            .collect();
        Self::listen_to(object, &properties, handler)
    }

    pub(super) fn listen_in(
        object: AudioObjectID,
        scope: Scope,
        selectors: &[(AudioObjectPropertySelector, u32)],
        handler: H,
    ) -> Result<Self, AudioError> {
        let properties: Vec<_> = selectors
            .iter()
            .map(|(selector, element)| address_at(*selector, scope, *element))
            .collect();
        Self::listen_to(object, &properties, handler)
    }

    fn listen_to(
        object: AudioObjectID,
        properties: &[AudioObjectPropertyAddress],
        handler: H,
    ) -> Result<Self, AudioError> {
        let mut listener = Self {
            object,
            addresses: Vec::with_capacity(properties.len()),
            listener: Some(changed::<H>),
            handler: Gated::new(handler),
        };
        for &property in properties {
            check(unsafe {
                AudioObjectAddPropertyListener(
                    object,
                    NonNull::from(&property),
                    listener.listener,
                    listener.handler.context(),
                )
            })?;
            listener.addresses.push(property);
        }
        Ok(listener)
    }
}

impl<H> Drop for PropertyListener<H> {
    fn drop(&mut self) {
        for property in &self.addresses {
            let removed = check(unsafe {
                AudioObjectRemovePropertyListener(
                    self.object,
                    NonNull::from(property),
                    self.listener,
                    self.handler.context(),
                )
            });
            log_unless_gone(removed, "could not stop watching the audio devices");
        }
    }
}
