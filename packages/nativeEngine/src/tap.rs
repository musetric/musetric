use std::mem;

use musetric_dsp::render::QUANTUM;
use rtrb::{Consumer, Producer, RingBuffer};

use crate::{
    messenger::{Clock, Page},
    output::{SAMPLE_RATE, frames_to_f64},
};

const TAPPED_QUANTA: usize = 512;
const CHUNK_FRAMES: usize = 8 * QUANTUM;
const HEADER: usize = 4;
const SESSION: f64 = 0.0;
const RATE: f64 = SAMPLE_RATE as f64;
const NANOS_PER_FRAME: f64 = 1e9 / RATE;
const NANOS_PER_MS: f64 = 1e6;
const SKIP_FRAMES: f64 = 0.5;

type Samples = [f32; QUANTUM];

struct Tapped {
    frame: f64,
    samples: Option<Samples>,
}

pub(crate) struct Tapping(Producer<Tapped>);

impl Tapping {
    pub(crate) fn tap(&mut self, frame: f64, samples: Option<&Samples>) {
        let tapped = Tapped {
            frame,
            samples: samples.copied(),
        };
        self.0.push(tapped).ok();
    }
}

pub(crate) struct Tap {
    tapped: Consumer<Tapped>,
    first: Option<f64>,
    samples: Vec<f32>,
}

impl Tap {
    pub(crate) fn open() -> (Self, Tapping) {
        let (sender, receiver) = RingBuffer::new(TAPPED_QUANTA);
        let tap = Self {
            tapped: receiver,
            first: None,
            samples: Vec::with_capacity(CHUNK_FRAMES),
        };
        (tap, Tapping(sender))
    }

    pub(crate) fn step(&mut self, clock: Option<&Clock>, page: &dyn Page) {
        while let Ok(tapped) = self.tapped.pop() {
            let Some(samples) = tapped.samples else {
                self.send(clock, page);
                continue;
            };
            if self
                .next()
                .is_some_and(|next| (next - tapped.frame).abs() > SKIP_FRAMES)
            {
                self.send(clock, page);
            }
            self.first.get_or_insert(tapped.frame);
            self.samples.extend_from_slice(&samples);
            if self.samples.len() >= CHUNK_FRAMES {
                self.send(clock, page);
            }
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a chunk is a few thousand frames, far below the f64 mantissa"
    )]
    fn next(&self) -> Option<f64> {
        self.first.map(|first| first + self.samples.len() as f64)
    }

    fn send(&mut self, clock: Option<&Clock>, page: &dyn Page) {
        let samples = mem::replace(&mut self.samples, Vec::with_capacity(CHUNK_FRAMES));
        let (Some(first), Some(output)) = (self.first.take(), clock) else {
            return;
        };
        let nanos = frames_to_f64(output.nanos) + (first - output.frame) * NANOS_PER_FRAME;
        let mut chunk = Vec::with_capacity(HEADER * 8 + samples.len() * 4);
        for value in [SESSION, nanos / NANOS_PER_MS, RATE, first] {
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
    use std::sync::Mutex;

    use musetric_dsp::render::QUANTUM;

    use super::{CHUNK_FRAMES, HEADER, Tap};
    use crate::{
        calibration::Notice,
        messenger::{Clock, Page},
    };

    #[derive(Default)]
    struct Heard(Mutex<Vec<Vec<u8>>>);

    impl Page for Heard {
        fn events(&self, _: &[f64]) {}

        fn failed(&self, _: &str) {}

        fn reopened(&self, _: &str) {}

        fn closed(&self, _: &str) {}

        fn clock(&self, _: &Clock) {}

        fn ask(&self, _: u64) {}

        fn input_level(&self, _: f64) {}

        fn calibrated(&self, _: &Notice) {}

        fn heard(&self, chunk: &[u8]) {
            self.0
                .lock()
                .expect("nothing panicked")
                .push(chunk.to_vec());
        }
    }

    const CLOCK: Clock = Clock {
        frame: 48_000.0,
        nanos: 2_000_000_000,
        written: 48_000.0,
        read_nanos: 2_000_000_000,
        xruns: 0,
        allocations: 0,
        buffer_frames: 0,
        burst_frames: 0,
    };

    fn header(chunk: &[u8]) -> [f64; HEADER] {
        let mut values = [0.0; HEADER];
        for (value, bytes) in values.iter_mut().zip(chunk.as_chunks::<8>().0) {
            *value = f64::from_le_bytes(*bytes);
        }
        values
    }

    #[test]
    fn sends_a_run_of_quanta_as_one_chunk_timed_by_the_output() {
        let page = Heard::default();
        let (mut tap, mut tapping) = Tap::open();
        let mut frame = 24_000.0;
        for _ in 0..CHUNK_FRAMES / QUANTUM {
            tapping.tap(frame, Some(&[0.25; QUANTUM]));
            frame += 128.0;
        }
        tap.step(Some(&CLOCK), &page);
        let sent = page.0.into_inner().expect("nothing panicked");
        assert_eq!(sent.len(), 1);
        let [session, at_ms, rate, first] = header(&sent[0]);
        assert!(session.abs() < 1e-9 && (at_ms - 1_500.0).abs() < 1e-6);
        assert!((rate - 48_000.0).abs() < 1e-9 && (first - 24_000.0).abs() < 1e-9);
        assert_eq!(sent[0].len(), HEADER * 8 + CHUNK_FRAMES * 4);
        let sample = &sent[0][HEADER * 8..][..4];
        assert_eq!(sample, 0.25_f32.to_le_bytes());
    }

    #[test]
    fn begins_another_chunk_after_a_silence_or_a_skip() {
        let page = Heard::default();
        let (mut tap, mut tapping) = Tap::open();
        tapping.tap(0.0, Some(&[0.0; QUANTUM]));
        tapping.tap(128.0, None);
        tapping.tap(256.0, Some(&[0.0; QUANTUM]));
        tapping.tap(1_000.0, Some(&[0.0; QUANTUM]));
        tap.step(Some(&CLOCK), &page);
        tap.step(None, &page);
        tapping.tap(1_128.0, Some(&[0.0; QUANTUM]));
        tapping.tap(1_256.0, None);
        tap.step(Some(&CLOCK), &page);
        let firsts: Vec<String> = page
            .0
            .into_inner()
            .expect("nothing panicked")
            .iter()
            .map(|chunk| header(chunk)[3].to_string())
            .collect();
        assert_eq!(firsts, ["0", "256", "1000"]);
    }
}
