use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};

use crate::capture::{Read, Reader, Run};

const HELD_FRAMES: usize = 16_384;
const PULLED_FRAMES: usize = 1_024;

#[derive(Default)]
struct Lag {
    asked: AtomicU64,
    held: AtomicU64,
}

#[derive(Clone)]
pub(super) struct Stall(Arc<Lag>);

impl Stall {
    pub(super) fn lag(&self, frames: u64) {
        let most = u64::try_from(HELD_FRAMES - PULLED_FRAMES).unwrap_or(u64::MAX);
        self.0.asked.store(frames.min(most), Ordering::Release);
    }

    pub(super) fn held_frames(&self) -> i64 {
        i64::try_from(self.0.held.load(Ordering::Acquire)).unwrap_or(i64::MAX)
    }
}

struct Stalled {
    reader: Box<dyn Reader>,
    lag: Arc<Lag>,
    ring: Vec<f32>,
    pulled: Vec<f32>,
    first: usize,
    count: usize,
    run: Option<Run>,
    frame: i64,
}

pub(super) fn stalled(reader: Box<dyn Reader>) -> (Box<dyn Reader>, Stall) {
    let lag = Arc::new(Lag::default());
    let stalled = Stalled {
        reader,
        lag: Arc::clone(&lag),
        ring: vec![0.0; HELD_FRAMES],
        pulled: vec![0.0; PULLED_FRAMES],
        first: 0,
        count: 0,
        run: None,
        frame: 0,
    };
    (Box::new(stalled), Stall(lag))
}

impl Stalled {
    fn pull(&mut self) {
        while self.count + PULLED_FRAMES <= HELD_FRAMES {
            let read = self.reader.read(&mut self.pulled);
            if read.count == 0 {
                return;
            }
            let next = self
                .frame
                .checked_add(i64::try_from(self.count).unwrap_or(i64::MAX));
            if self.run != Some(read.run) || next != Some(read.frame) {
                self.run = Some(read.run);
                self.frame = read.frame;
                self.first = 0;
                self.count = 0;
            }
            for &sample in &self.pulled[..read.count] {
                self.ring[(self.first + self.count) % HELD_FRAMES] = sample;
                self.count += 1;
            }
        }
    }
}

impl Reader for Stalled {
    fn read(&mut self, samples: &mut [f32]) -> Read {
        let asked = usize::try_from(self.lag.asked.load(Ordering::Acquire)).unwrap_or(usize::MAX);
        if asked == 0 && self.count == 0 {
            return self.reader.read(samples);
        }
        self.pull();
        let given = self.count.saturating_sub(asked).min(samples.len());
        for sample in &mut samples[..given] {
            *sample = self.ring[self.first];
            self.first = (self.first + 1) % HELD_FRAMES;
        }
        self.count -= given;
        let read = Read {
            run: self.run.unwrap_or(Run::first(0)),
            frame: self.frame,
            count: given,
        };
        self.frame += i64::try_from(given).unwrap_or(i64::MAX);
        self.lag.held.store(
            u64::try_from(self.count).unwrap_or(u64::MAX),
            Ordering::Release,
        );
        read
    }
}
