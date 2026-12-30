use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use musetric_dsp::microphone::MicrophoneCurve;
use rtrb::{Consumer, Producer, RingBuffer};

use crate::{
    capture::{Read, frames_of},
    messenger::{Clock, Page},
    output::{SAMPLE_RATE, frames_to_f64},
};

const TAPPED_FRAMES: usize = 65_536;
const TAPPED_READS: usize = 1_024;
const CHUNKS_PER_SECOND: usize = 100;
const HEADER: usize = 4;
const SESSION: f64 = 0.0;
const NANOS_PER_FRAME: f64 = 1e9 / SAMPLE_RATE as f64;
const NANOS_PER_MS: f64 = 1e6;

#[derive(Clone, Copy)]
struct Tapped {
    read: Read,
    at: f64,
}

pub(crate) struct Tapping {
    samples: Producer<f32>,
    tapped: Producer<Tapped>,
    dropped: Arc<AtomicUsize>,
}

impl Tapping {
    pub(crate) fn tap(&mut self, read: Read, at: f64, samples: &[f32]) {
        if self.tapped.is_full() || self.samples.push_entire_slice(samples).is_err() {
            self.dropped.fetch_add(samples.len(), Ordering::Relaxed);
            return;
        }
        self.tapped.push(Tapped { read, at }).ok();
    }
}

pub(crate) struct InputTap {
    samples: Consumer<f32>,
    tapped: Consumer<Tapped>,
    dropped: Arc<AtomicUsize>,
    told: usize,
    first: Option<Tapped>,
    waiting: Vec<f32>,
}

impl InputTap {
    pub(crate) fn open() -> (Self, Tapping) {
        let (given, samples) = RingBuffer::new(TAPPED_FRAMES);
        let (sender, tapped) = RingBuffer::new(TAPPED_READS);
        let dropped = Arc::new(AtomicUsize::new(0));
        let tap = Self {
            samples,
            tapped,
            dropped: Arc::clone(&dropped),
            told: 0,
            first: None,
            waiting: Vec::new(),
        };
        let tapping = Tapping {
            samples: given,
            tapped: sender,
            dropped,
        };
        (tap, tapping)
    }

    pub(crate) fn dropped(&self) -> usize {
        self.dropped.load(Ordering::Relaxed)
    }

    pub(crate) fn step(
        &mut self,
        clock: Option<&Clock>,
        mut phone: Option<&mut MicrophoneCurve>,
        page: &dyn Page,
    ) {
        let dropped = self.dropped();
        if dropped > self.told {
            log::warn!(
                "the input tap dropped {} frames that the messenger did not take in time",
                dropped - self.told
            );
            self.told = dropped;
        }
        let mut is_fed = false;
        while let Ok(tapped) = self.tapped.pop() {
            is_fed = true;
            if !self.goes_on(tapped.read) {
                self.send(clock, page);
            }
            self.first.get_or_insert(tapped);
            self.take(tapped.read.count, phone.as_deref_mut());
            if self.waiting.len() * CHUNKS_PER_SECOND >= tapped.read.run.rate as usize {
                self.send(clock, page);
            }
        }
        if !is_fed {
            self.send(clock, page);
        }
    }

    fn take(&mut self, count: usize, phone: Option<&mut MicrophoneCurve>) {
        let Ok(samples) = self.samples.read_chunk(count) else {
            return;
        };
        let from = self.waiting.len();
        self.waiting.extend(samples);
        if let Some(processing) = phone {
            processing.process_all(&mut self.waiting[from..]);
        }
    }

    fn goes_on(&self, next: Read) -> bool {
        self.first.is_none_or(|Tapped { read, .. }| {
            read.run == next.run && read.frame + frames_of(&self.waiting) == next.frame
        })
    }

    fn send(&mut self, clock: Option<&Clock>, page: &dyn Page) {
        let first = self.first.take();
        let samples = self.waiting.drain(..);
        let (Some(Tapped { read, at }), Some(output)) = (first, clock) else {
            return;
        };
        let nanos = frames_to_f64(output.nanos) + (at - output.frame) * NANOS_PER_FRAME;
        let rate = f64::from(read.run.rate);
        let mut chunk = Vec::with_capacity(HEADER * 8 + samples.len() * 4);
        for value in [
            SESSION,
            nanos / NANOS_PER_MS,
            rate,
            frames_to_f64(read.frame),
        ] {
            chunk.extend_from_slice(&value.to_le_bytes());
        }
        for sample in samples {
            chunk.extend_from_slice(&sample.to_le_bytes());
        }
        page.heard(&chunk);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc::{self, Receiver};

    use super::{CHUNKS_PER_SECOND, HEADER, InputTap, TAPPED_FRAMES, TAPPED_READS};
    use crate::{
        calibration::Listening,
        capture::{CaptureOptions, Captured, Moment, Read, Reader, Run, capture},
        messenger::{Clock, Noted},
    };

    const CLOCK: Clock = Clock {
        frame: 48_000.0,
        nanos: 2_000_000_000,
        written: 48_000.0,
        read_nanos: 2_000_000_000,
        ahead: 0.0,
        xruns: 0,
        allocations: 0,
        buffer_frames: 0,
        burst_frames: 0,
        processed: false,
        stand: None,
        opening: 1,
    };
    const RUN: Run = Run::first(44_100);
    const CHUNK: usize = RUN.rate as usize / CHUNKS_PER_SECOND;

    const fn read(frame: i64, count: usize) -> Read {
        Read {
            run: RUN,
            frame,
            count,
        }
    }

    fn header(chunk: &[u8]) -> [f64; HEADER] {
        let mut values = [0.0; HEADER];
        for (value, bytes) in values.iter_mut().zip(chunk.as_chunks::<8>().0) {
            *value = f64::from_le_bytes(*bytes);
        }
        values
    }

    fn sent(page: Noted) -> Vec<(String, usize)> {
        page.chunks
            .into_inner()
            .expect("nothing panicked")
            .iter()
            .map(|chunk| {
                let first = header(chunk)[3].to_string();
                (first, (chunk.len() - HEADER * 8) / 4)
            })
            .collect()
    }

    #[test]
    fn sends_ten_milliseconds_at_the_rate_and_the_time_of_the_microphone() {
        let page = Noted::default();
        let (mut tap, mut tapping) = InputTap::open();
        tapping.tap(read(900, 200), 24_000.0, &[0.25; 200]);
        tap.step(Some(&CLOCK), None, &page);
        tapping.tap(read(1_100, 300), 24_217.7, &[0.25; 300]);
        tap.step(Some(&CLOCK), None, &page);
        let chunks = page.chunks.into_inner().expect("nothing panicked");
        assert_eq!(chunks.len(), 1);
        let [session, at_ms, rate, first] = header(&chunks[0]);
        assert!(session.abs() < 1e-9 && (at_ms - 1_500.0).abs() < 1e-6);
        assert!((rate - 44_100.0).abs() < 1e-9 && (first - 900.0).abs() < 1e-9);
        assert_eq!(chunks[0].len(), HEADER * 8 + 500 * 4);
        assert_eq!(chunks[0][HEADER * 8..][..4], 0.25_f32.to_le_bytes());
    }

    #[test]
    fn begins_another_chunk_after_a_gap_or_at_another_run() {
        let page = Noted::default();
        let (mut tap, mut tapping) = InputTap::open();
        tapping.tap(read(0, 100), 0.0, &[0.0; 100]);
        tapping.tap(read(150, 100), 0.0, &[0.0; 100]);
        let next = Read {
            run: Run {
                number: 1,
                rate: 48_000,
            },
            frame: 250,
            count: 100,
        };
        tapping.tap(next, 0.0, &[0.0; 100]);
        tap.step(Some(&CLOCK), None, &page);
        tap.step(Some(&CLOCK), None, &page);
        let each = ["0", "150", "250"].map(|first| (first.to_owned(), 100));
        assert_eq!(sent(page), each);
    }

    #[test]
    fn sends_what_is_left_once_the_microphone_gives_no_more() {
        let page = Noted::default();
        let (mut tap, mut tapping) = InputTap::open();
        tapping.tap(read(0, CHUNK + 10), 0.0, &[0.0; CHUNK + 10]);
        tapping.tap(read(451, 10), 0.0, &[0.0; 10]);
        tap.step(Some(&CLOCK), None, &page);
        tap.step(Some(&CLOCK), None, &page);
        tap.step(Some(&CLOCK), None, &page);
        let each = [("0".to_owned(), CHUNK + 10), ("451".to_owned(), 10)];
        assert_eq!(sent(page), each);
    }

    #[test]
    fn drops_and_counts_what_a_full_ring_cannot_take() {
        let page = Noted::default();
        let (mut tap, mut tapping) = InputTap::open();
        for _ in 0..TAPPED_FRAMES / 1_024 {
            tapping.tap(read(0, 1_024), 0.0, &[0.0; 1_024]);
        }
        assert_eq!(tap.dropped(), 0);
        tapping.tap(read(0, 300), 0.0, &[0.0; 300]);
        assert_eq!(tap.dropped(), 300);
        tap.step(Some(&CLOCK), None, &page);
        for _ in 0..=TAPPED_READS {
            tapping.tap(read(0, 1), 0.0, &[0.0]);
        }
        assert_eq!(tap.dropped(), 301);
    }

    struct Newest(Receiver<i64>);

    impl Reader for Newest {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            let Ok(frame) = self.0.try_recv() else {
                return read(0, 0);
            };
            samples[..CHUNK].fill(0.5);
            read(frame, CHUNK)
        }
    }

    #[test]
    fn hears_the_microphone_before_the_margin_of_the_take() {
        let page = Noted::default();
        let (mut tap, tapping) = InputTap::open();
        let (mut listening, _heard) = Listening::new(None, Some(tapping), false);
        let (given, newest) = mpsc::channel();
        let (mut heard, mut clock) = capture(CaptureOptions {
            reader: Box::new(Newest(newest)),
            run: RUN,
            latency_frames: 8_640.0,
            phone: None,
            built_in: false,
        });
        for reading in 0..15 {
            let frame = f64::from(reading);
            clock.follow(
                Moment {
                    frame: 38_400.0 + frame * 480.0,
                    nanos: i64::from(reading) * 10_000_000,
                },
                Captured {
                    run: RUN,
                    moment: Moment {
                        frame: frame * 441.0,
                        nanos: i64::from(reading) * 10_000_000,
                    },
                },
            );
        }
        heard.hear(48_000.0, 1.0, Some(&mut listening));
        tap.step(Some(&CLOCK), None, &page);
        assert!(page.chunks.lock().expect("nothing panicked").is_empty());
        given.send(8_379).expect("the capture reads");
        heard.hear(48_128.0, 1.0, Some(&mut listening));
        tap.step(Some(&CLOCK), None, &page);
        let chunks = page.chunks.into_inner().expect("nothing panicked");
        assert_eq!(chunks.len(), 1, "a read waits for no margin");
        let [_, at_ms, rate, first] = header(&chunks[0]);
        assert!((first - 8_379.0).abs() < 1e-9 && (rate - 44_100.0).abs() < 1e-9);
        assert!((at_ms - 1_990.0).abs() < 0.01, "captured at {at_ms} ms");
    }
}
