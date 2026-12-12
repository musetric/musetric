use std::sync::{
    Arc, Mutex,
    atomic::{AtomicI32, AtomicI64, AtomicU32, Ordering},
};

use objc2_core_audio_types::{AudioTimeStamp, AudioTimeStampFlags};
use rtrb::{Consumer, Producer, RingBuffer};

use super::{clock::host_time_nanos, error::AudioError, lock};
use crate::capture::{Captured, Moment, Read, Reader, Run};

const MARKS: usize = 1_024;
const TOO_WIDE: &str = "the microphone's ring holds more frames than a stream can count";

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
    fn follow(&mut self, rate: u32, frame: i64, count: u32) -> Run {
        if rate != self.run.rate {
            self.run = Run {
                number: self.run.number + 1,
                rate,
            };
        } else if self.end.is_some_and(|end| frame < end) {
            self.run.number += 1;
        }
        self.end = Some(frame + i64::from(count));
        self.run
    }

    #[cfg(target_os = "ios")]
    fn restart(&mut self) {
        if self.end.take().is_some() {
            self.run.number += 1;
        }
    }

    fn write(&mut self, samples: &[f32], channels: usize, mark: Mark) -> bool {
        if self.marks.slots() == 0 {
            return false;
        }
        let Ok(chunk) = self.samples.write_chunk_uninit(mark.count as usize) else {
            return false;
        };
        chunk.fill_from_iter(samples.iter().step_by(channels).copied());
        self.marks.push(mark).is_ok()
    }
}

pub(super) struct Heard {
    writer: Mutex<Writer>,
    stamp: Mutex<Option<Captured>>,
    overruns: AtomicI32,
    latency_nanos: AtomicI64,
    rate: AtomicU32,
    capacity_frames: i32,
    held: Arc<AtomicI64>,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sample time of a device counts whole frames far below the i64 range"
)]
fn first_frame(time: &AudioTimeStamp) -> i64 {
    time.mSampleTime.round() as i64
}

impl Heard {
    pub(super) fn open(
        rate: u32,
        latency_nanos: i64,
    ) -> Result<(Arc<Self>, CoreAudioReader), AudioError> {
        let capacity_frames = i32::try_from(rate).map_err(|_| AudioError::Unexpected(TOO_WIDE))?;
        let samples = RingBuffer::new(rate as usize);
        let marks = RingBuffer::new(MARKS);
        let held = Arc::new(AtomicI64::new(0));
        let heard = Arc::new(Self {
            writer: lock::allocated(Writer {
                samples: samples.0,
                marks: marks.0,
                run: Run::first(rate),
                end: None,
            }),
            stamp: lock::allocated(None),
            overruns: AtomicI32::new(0),
            latency_nanos: AtomicI64::new(latency_nanos),
            rate: AtomicU32::new(rate),
            capacity_frames,
            held: Arc::clone(&held),
        });
        let reader = CoreAudioReader {
            samples: samples.1,
            marks: marks.1,
            left: None,
            run: Run::first(rate),
            held,
        };
        Ok((heard, reader))
    }

    pub(super) const fn capacity_frames(&self) -> i32 {
        self.capacity_frames
    }

    pub(super) fn receive(&self, time: &AudioTimeStamp, received: Option<&[f32]>, channels: usize) {
        let Some(samples) = received else {
            self.overruns.fetch_add(1, Ordering::Relaxed);
            return;
        };
        if !time.mFlags.contains(AudioTimeStampFlags::SampleTimeValid) || channels == 0 {
            return;
        }
        let frames = samples.len() / channels;
        let (Ok(count), Ok(mut writer)) = (u32::try_from(frames), self.writer.try_lock()) else {
            self.overruns.fetch_add(1, Ordering::Relaxed);
            return;
        };
        let frame = first_frame(time);
        let run = writer.follow(self.rate.load(Ordering::Acquire), frame, count);
        if time.mFlags.contains(AudioTimeStampFlags::HostTimeValid)
            && let Ok(mut stamp) = self.stamp.try_lock()
        {
            *stamp = Some(Captured {
                run,
                moment: Moment {
                    frame: time.mSampleTime,
                    nanos: host_time_nanos(time.mHostTime).cast_signed()
                        - self.latency_nanos.load(Ordering::Relaxed),
                },
            });
        }
        if writer.write(samples, channels, Mark { run, frame, count }) {
            self.held.fetch_add(i64::from(count), Ordering::Release);
        } else {
            self.overruns.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[cfg(target_os = "macos")]
    pub(super) fn follow_rate(&self, rate: u32, latency_nanos: i64) {
        self.latency_nanos.store(latency_nanos, Ordering::Relaxed);
        self.rate.store(rate, Ordering::Release);
    }

    #[cfg(target_os = "ios")]
    pub(super) fn restart(&self, latency_nanos: i64) {
        self.latency_nanos.store(latency_nanos, Ordering::Relaxed);
        if let Ok(mut writer) = self.writer.lock() {
            writer.restart();
        }
    }

    pub(super) fn position(&self) -> Option<Captured> {
        self.stamp.try_lock().ok().and_then(|held| *held)
    }

    pub(super) fn overruns(&self) -> i32 {
        self.overruns.load(Ordering::Relaxed)
    }

    #[cfg(target_os = "ios")]
    pub(super) fn held_frames(&self) -> i64 {
        self.held.load(Ordering::Acquire)
    }
}

pub struct CoreAudioReader {
    samples: Consumer<f32>,
    marks: Consumer<Mark>,
    left: Option<Mark>,
    run: Run,
    held: Arc<AtomicI64>,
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
        self.held.fetch_sub(i64::from(count), Ordering::Release);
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

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use objc2_core_audio_types::{
        AudioTimeStamp, AudioTimeStampFlags, SMPTETime, SMPTETimeFlags, SMPTETimeType,
    };

    use super::{CoreAudioReader, Heard};
    use crate::capture::{Reader, Run};

    const CYCLE: usize = 512;
    const LATENCY_NANOS: i64 = 31_000_000;

    fn stamp(sample_time: f64) -> AudioTimeStamp {
        AudioTimeStamp {
            mSampleTime: sample_time,
            mHostTime: 0,
            mRateScalar: 1.0,
            mWordClockTime: 0,
            mSMPTETime: SMPTETime {
                mSubframes: 0,
                mSubframeDivisor: 0,
                mCounter: 0,
                mType: SMPTETimeType::Type24,
                mFlags: SMPTETimeFlags(0),
                mHours: 0,
                mMinutes: 0,
                mSeconds: 0,
                mFrames: 0,
            },
            mFlags: AudioTimeStampFlags::SampleTimeValid | AudioTimeStampFlags::HostTimeValid,
            mReserved: 0,
        }
    }

    fn hear(heard: &Heard, reader: &mut CoreAudioReader, sample_times: &[f64]) -> Vec<Run> {
        let samples = [0.5; CYCLE];
        let mut read = [0.0; CYCLE];
        sample_times
            .iter()
            .map(|sample_time| {
                heard.receive(&stamp(*sample_time), Some(&samples), 1);
                let got = reader.read(&mut read);
                assert_eq!(got.count, CYCLE);
                assert_eq!(heard.position().map(|captured| captured.run), Some(got.run));
                got.run
            })
            .collect()
    }

    const fn run(number: u32, rate: u32) -> Run {
        Run { number, rate }
    }

    #[test]
    fn begins_one_run_at_the_rate_the_microphone_changed_to() {
        let (heard, mut reader) = Heard::open(48_000, LATENCY_NANOS)
            .map_err(|error| error.to_string())
            .unwrap();
        heard.follow_rate(48_000, LATENCY_NANOS);
        assert_eq!(
            hear(&heard, &mut reader, &[0.0, 512.0]),
            [run(0, 48_000); 2]
        );
        heard.follow_rate(44_100, LATENCY_NANOS);
        assert_eq!(
            hear(&heard, &mut reader, &[0.0, 512.0, 1024.0]),
            [run(1, 44_100); 3]
        );
        heard.follow_rate(48_000, LATENCY_NANOS);
        assert_eq!(
            hear(&heard, &mut reader, &[1536.0, 2048.0]),
            [run(2, 48_000); 2]
        );
        assert_eq!(hear(&heard, &mut reader, &[0.0]), [run(3, 48_000)]);
    }

    #[test]
    fn places_the_new_run_by_the_latency_of_the_new_rate() {
        let (heard, mut reader) = Heard::open(48_000, LATENCY_NANOS)
            .map_err(|error| error.to_string())
            .unwrap();
        hear(&heard, &mut reader, &[0.0]);
        let before = heard.position().unwrap().moment.nanos;
        heard.follow_rate(44_100, 2 * LATENCY_NANOS);
        hear(&heard, &mut reader, &[0.0]);
        assert_eq!(
            heard.position().unwrap().moment.nanos,
            before - LATENCY_NANOS
        );
    }
}
