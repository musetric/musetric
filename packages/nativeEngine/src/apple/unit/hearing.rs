use std::{ffi::c_void, ptr::NonNull, sync::Mutex};

use objc2_core_audio_types::{AudioBuffer, AudioBufferList, AudioTimeStamp};

use super::{
    super::{error::AudioError, gate::Gated, lock},
    Address, FLOAT_BYTES, GLOBAL_SCOPE, NO_ERROR, RenderCallback, STREAM_FORMAT, Unit,
    WIDEST_SLICE, format,
};

const ENABLE_IO: u32 = 2_003;
const SET_INPUT_CALLBACK: u32 = 2_005;
const INPUT_BUS: u32 = 1;
const MICROPHONE_SIDE: Address = Address {
    scope: 1,
    element: INPUT_BUS,
};
const APP_SIDE: Address = Address {
    scope: 2,
    element: INPUT_BUS,
};
const ENABLED: u32 = 1;
const MONO: u32 = 1;

#[link(name = "AudioToolbox", kind = "framework")]
unsafe extern "C-unwind" {
    fn AudioUnitRender(
        unit: *mut c_void,
        flags: *mut u32,
        time: NonNull<AudioTimeStamp>,
        bus: u32,
        frames: u32,
        buffers: *mut AudioBufferList,
    ) -> i32;
}

type Receive = fn(&AudioTimeStamp, Option<&[f32]>, usize);

struct Pull {
    unit: *mut c_void,
    samples: Mutex<Box<[f32]>>,
    receive: Receive,
}

unsafe impl Send for Pull {}

unsafe impl Sync for Pull {}

impl Pull {
    fn render(&self, flags: *mut u32, time: NonNull<AudioTimeStamp>, frames: u32) {
        let stamp = unsafe { time.as_ref() };
        let Ok(mut samples) = self.samples.try_lock() else {
            (self.receive)(stamp, None, MONO as usize);
            return;
        };
        let Some(pulled) = samples.get_mut(..frames as usize) else {
            (self.receive)(stamp, None, MONO as usize);
            return;
        };
        let mut buffers = AudioBufferList {
            mNumberBuffers: 1,
            mBuffers: [AudioBuffer {
                mNumberChannels: MONO,
                mDataByteSize: frames * FLOAT_BYTES,
                mData: pulled.as_mut_ptr().cast(),
            }],
        };
        let status =
            unsafe { AudioUnitRender(self.unit, flags, time, INPUT_BUS, frames, &raw mut buffers) };
        let received = (status == NO_ERROR).then_some(&*pulled);
        (self.receive)(stamp, received, MONO as usize);
    }
}

pub(in super::super) struct Hearing {
    _pull: Gated<Pull>,
}

impl Unit {
    pub(in super::super) fn hear(&self, receive: Receive) -> Result<Hearing, AudioError> {
        self.set(ENABLE_IO, MICROPHONE_SIDE, &ENABLED)?;
        self.set(STREAM_FORMAT, APP_SIDE, &format(MONO))?;
        let gated = Gated::new(Pull {
            unit: self.0,
            samples: lock::allocated(vec![0.0; WIDEST_SLICE as usize].into_boxed_slice()),
            receive,
        });
        let callback = RenderCallback {
            render: pull,
            context: gated.context(),
        };
        self.set(SET_INPUT_CALLBACK, GLOBAL_SCOPE, &callback)?;
        Ok(Hearing { _pull: gated })
    }
}

unsafe extern "C-unwind" fn pull(
    context: *mut c_void,
    flags: *mut u32,
    time: NonNull<AudioTimeStamp>,
    _: u32,
    frames: u32,
    _: *mut AudioBufferList,
) -> i32 {
    unsafe { Gated::<Pull>::enter(context, |pull| pull.render(flags, time, frames)) };
    NO_ERROR
}
