use std::{
    num::NonZeroI32,
    sync::{
        Arc, Mutex,
        atomic::{AtomicI32, Ordering},
    },
};

use objc2_core_audio_types::{AudioTimeStamp, AudioTimeStampFlags};
use rtrb::{Consumer, Producer, RingBuffer};

use super::{
    clock::host_time_nanos,
    coreaudio::{
        Input as Cycle, InputProc, PropertyListener, buffer_frames, input_device, input_format,
        sample_rate, uid,
    },
    device::{self, describe_microphone_loss, frames_to_nanos, watch_loss},
    error::AudioError,
    lock,
};
use crate::{
    capture::{Captured, Moment, Read, Reader, Run},
    input::{GrantedInput, Input},
    output::Failure,
};

const PATH: &str = "IO proc";
const MARKS: usize = 1_024;
const TOO_WIDE: &str = "the microphone's ring holds more frames than a stream can count";

type Receiver = Box<dyn Fn(&Cycle<'_>) + Send + Sync>;

#[derive(Clone, Copy)]
struct Mark {
    run: Run,
    frame: i64,
    count: u32,
}

struct Writer {
    samples: Producer<f32>,
    marks: Producer<Mark>,
    run: Run,
    end: Option<i64>,
}

impl Writer {
    fn follow(&mut self, frame: i64, count: u32) -> Run {
        if self.end.is_some_and(|end| frame < end) {
            self.run.number += 1;
        }
        self.end = Some(frame + i64::from(count));
        self.run
    }

    fn write(&mut self, cycle: &Cycle<'_>, mark: Mark) -> bool {
        if self.marks.slots() == 0 {
            return false;
        }
        let Ok(chunk) = self.samples.write_chunk_uninit(mark.count as usize) else {
            return false;
        };
        chunk.fill_from_iter(cycle.samples.iter().step_by(cycle.channels).copied());
        self.marks.push(mark).is_ok()
    }
}

struct Heard {
    writer: Mutex<Writer>,
    stamp: Mutex<Option<Captured>>,
    overruns: AtomicI32,
    latency_nanos: i64,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sample time of a device counts whole frames far below the i64 range"
)]
fn first_frame(time: &AudioTimeStamp) -> i64 {
    time.mSampleTime.round() as i64
}

impl Heard {
    fn receive(&self, cycle: &Cycle<'_>) {
        let time = cycle.time;
        if !time.mFlags.contains(AudioTimeStampFlags::SampleTimeValid) {
            return;
        }
        let frames = cycle.samples.len() / cycle.channels;
        let (Ok(count), Ok(mut writer)) = (u32::try_from(frames), self.writer.try_lock()) else {
            self.overruns.fetch_add(1, Ordering::Relaxed);
            return;
        };
        let frame = first_frame(time);
        let run = writer.follow(frame, count);
        if time.mFlags.contains(AudioTimeStampFlags::HostTimeValid)
            && let Ok(mut stamp) = self.stamp.try_lock()
        {
            *stamp = Some(Captured {
                run,
                moment: Moment {
                    frame: time.mSampleTime,
                    nanos: host_time_nanos(time.mHostTime).cast_signed() - self.latency_nanos,
                },
            });
        }
        if !writer.write(cycle, Mark { run, frame, count }) {
            self.overruns.fetch_add(1, Ordering::Relaxed);
        }
    }
}

pub struct CoreAudioReader {
    samples: Consumer<f32>,
    marks: Consumer<Mark>,
    left: Option<Mark>,
    run: Run,
}

impl Reader for CoreAudioReader {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        let nothing = Read {
            run: self.run,
            frame: 0,
            count: 0,
        };
        let Some(mark) = self.left.take().or_else(|| self.marks.pop().ok()) else {
            return nothing;
        };
        self.run = mark.run;
        let count = u32::try_from(samples.len()).map_or(mark.count, |room| room.min(mark.count));
        let Some(read) = samples.get_mut(..count as usize) else {
            return nothing;
        };
        if self.samples.pop_entire_slice(read).is_err() {
            return nothing;
        }
        if count < mark.count {
            self.left = Some(Mark {
                run: mark.run,
                frame: mark.frame + i64::from(count),
                count: mark.count - count,
            });
        }
        Read {
            run: mark.run,
            frame: mark.frame,
            count: count as usize,
        }
    }
}

pub struct CoreAudioInput {
    _input: InputProc<Receiver>,
    _loss: PropertyListener<device::Handler>,
    heard: Arc<Heard>,
    granted: GrantedInput,
}

impl CoreAudioInput {
    fn start(
        device_id: Option<&str>,
        failure: Failure,
    ) -> Result<(Self, CoreAudioReader), AudioError> {
        let device = input_device(device_id)?;
        let format = input_format(device)?;
        let rate = format.whole_hertz()?;
        let capacity = rate as usize;
        let samples = RingBuffer::new(capacity);
        let marks = RingBuffer::new(MARKS);
        let heard = Arc::new(Heard {
            writer: lock::allocated(Writer {
                samples: samples.0,
                marks: marks.0,
                run: Run::first(rate),
                end: None,
            }),
            stamp: lock::allocated(None),
            overruns: AtomicI32::new(0),
            latency_nanos: frames_to_nanos(format.latency_frames, format.sample_rate),
        });
        let granted = GrantedInput {
            path: PATH.to_owned(),
            device_id: uid(device)?,
            sample_rate: rate,
            burst_frames: buffer_frames(device)?.cast_signed(),
            capacity_frames: i32::try_from(capacity)
                .map_err(|_| AudioError::Unexpected(TOO_WIDE))?,
        };
        let loss = watch_loss(device, sample_rate(device)?, failure)?;
        let shared = Arc::clone(&heard);
        let receiver: Receiver = Box::new(move |cycle| shared.receive(cycle));
        let reader = CoreAudioReader {
            samples: samples.1,
            marks: marks.1,
            left: None,
            run: Run::first(rate),
        };
        let input = Self {
            _input: InputProc::start(device, receiver)?,
            _loss: loss,
            heard,
            granted,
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

    fn granted(&self) -> &GrantedInput {
        &self.granted
    }

    fn position(&self) -> Option<Captured> {
        self.heard.stamp.try_lock().ok().and_then(|held| *held)
    }

    fn overruns(&self) -> i32 {
        self.heard.overruns.load(Ordering::Relaxed)
    }
}
