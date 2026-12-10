#![expect(
    unsafe_code,
    reason = "an audio unit has only a C interface; this module holds every call into it behind safe wrappers"
)]

#[cfg(target_os = "ios")]
mod hearing;

use std::{
    ffi::c_void,
    mem::size_of,
    ptr::{self, NonNull},
    slice,
};

use objc2_core_audio_types::{
    AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp, kAudioFormatFlagIsFloat,
    kAudioFormatFlagIsPacked, kAudioFormatLinearPCM,
};

#[cfg(target_os = "ios")]
pub(super) use self::hearing::Hearing;
use super::{
    error::{AudioError, check_call},
    gate::Gated,
};
use crate::output::{CHANNELS, SAMPLE_RATE};

const NO_ERROR: i32 = 0;
const OUTPUT: u32 = u32::from_be_bytes(*b"auou");
const APPLE: u32 = u32::from_be_bytes(*b"appl");
const STREAM_FORMAT: u32 = 8;
const MAXIMUM_FRAMES_PER_SLICE: u32 = 14;
const SET_RENDER_CALLBACK: u32 = 23;
const GLOBAL_SCOPE: Address = Address {
    scope: 0,
    element: 0,
};
const INPUT_SCOPE: Address = Address {
    scope: 1,
    element: 0,
};
pub(super) const WIDEST_SLICE: u32 = 4_096;
const FLOAT_BYTES: u32 = 4;
const NO_UNIT: &str = "the system has no such audio unit";
const FORMAT: AudioStreamBasicDescription = format(CHANNELS);

const fn format(channels: u32) -> AudioStreamBasicDescription {
    AudioStreamBasicDescription {
        mSampleRate: SAMPLE_RATE as f64,
        mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: channels * FLOAT_BYTES,
        mFramesPerPacket: 1,
        mBytesPerFrame: channels * FLOAT_BYTES,
        mChannelsPerFrame: channels,
        mBitsPerChannel: 8 * FLOAT_BYTES,
        mReserved: 0,
    }
}

#[derive(Clone, Copy)]
struct Address {
    scope: u32,
    element: u32,
}

#[repr(C)]
struct ComponentDescription {
    kind: u32,
    subtype: u32,
    manufacturer: u32,
    flags: u32,
    flags_mask: u32,
}

type RenderProc = unsafe extern "C-unwind" fn(
    *mut c_void,
    *mut u32,
    NonNull<AudioTimeStamp>,
    u32,
    u32,
    *mut AudioBufferList,
) -> i32;

#[repr(C)]
struct RenderCallback {
    render: RenderProc,
    context: *mut c_void,
}

#[link(name = "AudioToolbox", kind = "framework")]
unsafe extern "C-unwind" {
    fn AudioComponentFindNext(
        after: *mut c_void,
        description: *const ComponentDescription,
    ) -> *mut c_void;
    fn AudioComponentInstanceNew(component: *mut c_void, unit: *mut *mut c_void) -> i32;
    fn AudioComponentInstanceDispose(unit: *mut c_void) -> i32;
    fn AudioUnitSetProperty(
        unit: *mut c_void,
        property: u32,
        scope: u32,
        element: u32,
        data: *const c_void,
        size: u32,
    ) -> i32;
    fn AudioUnitInitialize(unit: *mut c_void) -> i32;
    fn AudioUnitUninitialize(unit: *mut c_void) -> i32;
    fn AudioOutputUnitStart(unit: *mut c_void) -> i32;
    fn AudioOutputUnitStop(unit: *mut c_void) -> i32;
}

fn report(call: Result<(), AudioError>) {
    if let Err(error) = call {
        log::error!("could not close the output's unit: {error}");
    }
}

pub(super) struct Unit(*mut c_void);

impl Drop for Unit {
    fn drop(&mut self) {
        report(check_call("AudioComponentInstanceDispose", unsafe {
            AudioComponentInstanceDispose(self.0)
        }));
    }
}

struct InitializedUnit(Unit);

impl InitializedUnit {
    fn new(unit: Unit) -> Result<Self, AudioError> {
        check_call("AudioUnitInitialize", unsafe {
            AudioUnitInitialize(unit.0)
        })?;
        Ok(Self(unit))
    }
}

impl Drop for InitializedUnit {
    fn drop(&mut self) {
        report(check_call("AudioUnitUninitialize", unsafe {
            AudioUnitUninitialize(self.0.0)
        }));
    }
}

struct Started(*mut c_void);

impl Drop for Started {
    fn drop(&mut self) {
        report(check_call("AudioOutputUnitStop", unsafe {
            AudioOutputUnitStop(self.0)
        }));
    }
}

pub(super) struct PlayingUnit<H: 'static> {
    _started: Started,
    _handler: Gated<H>,
    _unit: InitializedUnit,
}

/// A unit that played and was stopped, still initialized, so that it plays again
/// without being made anew.
#[cfg(target_os = "ios")]
pub(super) struct RestingUnit(InitializedUnit);

// An audio unit's handle is only a reference to the audio server's unit, used from any thread.
#[cfg(target_os = "ios")]
unsafe impl Send for RestingUnit {}

#[cfg(target_os = "ios")]
impl<H> PlayingUnit<H> {
    pub(super) fn rest(self) -> RestingUnit {
        let Self {
            _started: started,
            _handler: handler,
            _unit: unit,
        } = self;
        drop(started);
        drop(handler);
        RestingUnit(unit)
    }
}

#[cfg(target_os = "ios")]
impl RestingUnit {
    pub(super) const fn unit(&self) -> &Unit {
        &self.0.0
    }

    pub(super) fn play<H>(self, handler: H) -> Result<PlayingUnit<H>, AudioError>
    where
        H: Fn(&AudioTimeStamp, &mut [f32]) + Send + Sync + 'static,
    {
        let gated = Gated::new(handler);
        self.0.0.call_back(&gated)?;
        start(self.0, gated)
    }
}

fn start<H>(unit: InitializedUnit, handler: Gated<H>) -> Result<PlayingUnit<H>, AudioError> {
    check_call("AudioOutputUnitStart", unsafe {
        AudioOutputUnitStart(unit.0.0)
    })?;
    Ok(PlayingUnit {
        _started: Started(unit.0.0),
        _handler: handler,
        _unit: unit,
    })
}

impl Unit {
    pub(super) fn new(subtype: u32) -> Result<Self, AudioError> {
        let description = ComponentDescription {
            kind: OUTPUT,
            subtype,
            manufacturer: APPLE,
            flags: 0,
            flags_mask: 0,
        };
        let component = unsafe { AudioComponentFindNext(ptr::null_mut(), &raw const description) };
        if component.is_null() {
            return Err(AudioError::Unexpected(NO_UNIT));
        }
        let mut unit = ptr::null_mut();
        check_call("AudioComponentInstanceNew", unsafe {
            AudioComponentInstanceNew(component, &raw mut unit)
        })?;
        Ok(Self(unit))
    }

    fn set<T>(&self, property: u32, address: Address, value: &T) -> Result<(), AudioError> {
        check_call("AudioUnitSetProperty", unsafe {
            AudioUnitSetProperty(
                self.0,
                property,
                address.scope,
                address.element,
                ptr::from_ref(value).cast(),
                u32::try_from(size_of::<T>()).unwrap_or(u32::MAX),
            )
        })
    }

    pub(super) fn set_number(&self, property: u32, value: u32) -> Result<(), AudioError> {
        self.set(property, GLOBAL_SCOPE, &value)
    }

    fn call_back<H>(&self, handler: &Gated<H>) -> Result<(), AudioError>
    where
        H: Fn(&AudioTimeStamp, &mut [f32]) + Send + Sync + 'static,
    {
        let callback = RenderCallback {
            render: render::<H>,
            context: handler.context(),
        };
        self.set(SET_RENDER_CALLBACK, INPUT_SCOPE, &callback)
    }

    pub(super) fn play<H>(self, handler: H) -> Result<PlayingUnit<H>, AudioError>
    where
        H: Fn(&AudioTimeStamp, &mut [f32]) + Send + Sync + 'static,
    {
        let gated = Gated::new(handler);
        self.set(STREAM_FORMAT, INPUT_SCOPE, &FORMAT)?;
        self.set_number(MAXIMUM_FRAMES_PER_SLICE, WIDEST_SLICE)?;
        self.call_back(&gated)?;
        start(InitializedUnit::new(self)?, gated)
    }
}

unsafe fn samples<'call>(buffers: *mut AudioBufferList) -> Option<&'call mut [f32]> {
    let list = unsafe { buffers.as_ref() }?;
    let [buffer] = &list.mBuffers;
    if list.mNumberBuffers == 0 || buffer.mData.is_null() {
        return None;
    }
    let count = buffer.mDataByteSize / FLOAT_BYTES;
    Some(unsafe { slice::from_raw_parts_mut(buffer.mData.cast::<f32>(), count as usize) })
}

unsafe extern "C-unwind" fn render<H: Fn(&AudioTimeStamp, &mut [f32]) + 'static>(
    context: *mut c_void,
    _: *mut u32,
    time: NonNull<AudioTimeStamp>,
    _: u32,
    _: u32,
    buffers: *mut AudioBufferList,
) -> i32 {
    let Some(output) = (unsafe { samples(buffers) }) else {
        return NO_ERROR;
    };
    let stamp = unsafe { time.as_ref() };
    if unsafe { Gated::<H>::enter(context, |handler| handler(stamp, output)) }.is_none() {
        output.fill(0.0);
    }
    NO_ERROR
}
