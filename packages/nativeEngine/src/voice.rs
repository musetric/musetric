use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU64, Ordering},
};

use musetric_dsp::{render::CHANNELS, seam::Seam};

use crate::{
    capture::{Reader, Run, is_sound},
    output::SAMPLE_RATE,
};

const RING_FRAMES: usize = 8_192;
const READ_FRAMES: usize = 1_024;
const READS_PER_FILL: usize = 64;
const MONO_FRAMES: usize = 1_024;
const PATIENCE_FRAMES: usize = 4_800;
const MOST_EXCESS_FRAMES: usize = 2_400;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct VoiceCounts {
    pub played_frames: u64,
    pub held_frames: u64,
    pub gaps: u64,
    pub drops: u64,
    pub dropped_frames: u64,
    pub broken_frames: u64,
    pub refused: bool,
}

#[derive(Default)]
struct Shared {
    played_frames: AtomicU64,
    held_frames: AtomicU64,
    gaps: AtomicU64,
    drops: AtomicU64,
    dropped_frames: AtomicU64,
    broken_frames: AtomicU64,
    refused: AtomicBool,
}

pub struct VoiceWatch {
    shared: Arc<Shared>,
}

impl VoiceWatch {
    #[must_use]
    pub fn counts(&self) -> VoiceCounts {
        let shared = &self.shared;
        VoiceCounts {
            played_frames: shared.played_frames.load(Ordering::Relaxed),
            held_frames: shared.held_frames.load(Ordering::Relaxed),
            gaps: shared.gaps.load(Ordering::Relaxed),
            drops: shared.drops.load(Ordering::Relaxed),
            dropped_frames: shared.dropped_frames.load(Ordering::Relaxed),
            broken_frames: shared.broken_frames.load(Ordering::Relaxed),
            refused: shared.refused.load(Ordering::Relaxed),
        }
    }

    #[must_use]
    pub fn is_freed(&self) -> bool {
        Arc::strong_count(&self.shared) == 1
    }
}

pub struct VoiceOptions {
    pub reader: Box<dyn Reader>,
    pub run: Run,
    pub cushion_frames: usize,
}

#[must_use]
pub fn voice(options: VoiceOptions) -> (Box<Voice>, VoiceWatch) {
    let shared = Arc::new(Shared::default());
    let voice = Voice {
        reader: options.reader,
        run: options.run,
        cushion: options.cushion_frames.min(RING_FRAMES / 4),
        ring: vec![0.0; RING_FRAMES],
        written: 0,
        read: 0,
        next: None,
        primed: false,
        crossing: true,
        over: 0,
        seam: Seam::default(),
        level: None,
        scratch: vec![0.0; READ_FRAMES],
        mono: vec![0.0; MONO_FRAMES],
        shared: Arc::clone(&shared),
    };
    (Box::new(voice), VoiceWatch { shared })
}

pub struct Voice {
    reader: Box<dyn Reader>,
    run: Run,
    cushion: usize,
    ring: Vec<f32>,
    written: u64,
    read: u64,
    next: Option<i64>,
    primed: bool,
    crossing: bool,
    over: usize,
    seam: Seam,
    level: Option<f32>,
    scratch: Vec<f32>,
    mono: Vec<f32>,
    shared: Arc<Shared>,
}

impl Voice {
    pub(crate) fn mix(&mut self, output: &mut [f32], level: f32) {
        self.take_in();
        for part in output.chunks_mut(CHANNELS * MONO_FRAMES) {
            let frames = part.len() / CHANNELS;
            self.render(frames);
            self.add(part, frames, level);
        }
        self.shared
            .held_frames
            .store(self.held(), Ordering::Relaxed);
    }

    fn take_in(&mut self) {
        for _ in 0..READS_PER_FILL {
            let read = self.reader.read(&mut self.scratch);
            if read.count == 0 {
                return;
            }
            if read.run != self.run {
                self.run = read.run;
                self.break_off();
            }
            if self.run.rate != SAMPLE_RATE {
                self.shared.refused.store(true, Ordering::Relaxed);
                continue;
            }
            if self.next.is_some_and(|next| next != read.frame) {
                self.break_off();
            }
            self.next = read.frame.checked_add(frames_to_i64(read.count));
            self.store(read.count);
        }
    }

    fn store(&mut self, count: usize) {
        let mut broken = 0;
        for at in 0..count.min(READ_FRAMES) {
            let sample = self.scratch[at];
            let sound = if is_sound(sample) {
                sample
            } else {
                broken += 1;
                0.0
            };
            self.ring[ring_index(self.written)] = sound;
            self.written += 1;
        }
        self.shared
            .broken_frames
            .fetch_add(broken, Ordering::Relaxed);
        let overflow = self.held().saturating_sub(frames_to_u64(RING_FRAMES));
        if overflow > 0 {
            self.skip(overflow);
            self.crossing = true;
        }
    }

    fn break_off(&mut self) {
        let held = self.held();
        self.skip(held);
        self.next = None;
        if self.primed {
            self.primed = false;
            self.shared.gaps.fetch_add(1, Ordering::Relaxed);
        }
        self.crossing = true;
    }

    fn render(&mut self, frames: usize) {
        if self.primed {
            self.steer(frames);
        } else if !self.prime(frames) {
            self.silence(0, frames);
            return;
        }
        let held = u64_to_frames(self.held());
        if held < frames {
            self.consume(0, held);
            self.primed = false;
            self.crossing = true;
            self.shared.gaps.fetch_add(1, Ordering::Relaxed);
            self.silence(held, frames);
            return;
        }
        self.consume(0, frames);
    }

    fn prime(&mut self, frames: usize) -> bool {
        let held = u64_to_frames(self.held());
        let wanted = frames + self.cushion;
        if self.shared.refused.load(Ordering::Relaxed) || held < wanted {
            return false;
        }
        self.drop_excess(held - wanted, false);
        self.primed = true;
        self.crossing = true;
        self.over = 0;
        true
    }

    fn steer(&mut self, frames: usize) {
        let held = u64_to_frames(self.held());
        let excess = held.saturating_sub(frames + self.cushion);
        if excess > MOST_EXCESS_FRAMES {
            self.drop_excess(excess, true);
            return;
        }
        if excess <= self.cushion {
            self.over = 0;
            return;
        }
        self.over += frames;
        if self.over >= PATIENCE_FRAMES {
            self.drop_excess(excess, true);
        }
    }

    fn drop_excess(&mut self, excess: usize, counted: bool) {
        self.over = 0;
        if excess == 0 {
            return;
        }
        self.skip(frames_to_u64(excess));
        if counted {
            self.crossing = true;
            self.shared.drops.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn skip(&mut self, frames: u64) {
        self.read += frames;
        self.shared
            .dropped_frames
            .fetch_add(frames, Ordering::Relaxed);
    }

    fn consume(&mut self, at: usize, frames: usize) {
        if frames == 0 {
            return;
        }
        for sample in &mut self.mono[at..at + frames] {
            *sample = self.ring[ring_index(self.read)];
            self.read += 1;
        }
        self.join(at, frames);
        self.shared
            .played_frames
            .fetch_add(frames_to_u64(frames), Ordering::Relaxed);
    }

    fn silence(&mut self, from: usize, frames: usize) {
        if from >= frames {
            return;
        }
        self.mono[from..frames].fill(0.0);
        self.join(from, frames - from);
    }

    fn join(&mut self, at: usize, frames: usize) {
        let stretch = &mut self.mono[at..at + frames];
        if self.crossing {
            self.seam.cross(stretch);
            self.crossing = false;
        } else {
            self.seam.go_on(stretch);
        }
    }

    fn add(&mut self, part: &mut [f32], frames: usize, level: f32) {
        let from = self.level.replace(level).unwrap_or(level);
        let step = (level - from) / frames_to_f32(frames.max(1));
        let mut gain = from;
        let (whole, _) = part.as_chunks_mut::<CHANNELS>();
        for (frame, sample) in whole.iter_mut().zip(&self.mono) {
            gain += step;
            let sung = sample * gain;
            for channel in frame {
                *channel += sung;
            }
        }
    }

    const fn held(&self) -> u64 {
        self.written - self.read
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the ring has 8192 frames, so the index of one fits usize"
)]
const fn ring_index(frame: u64) -> usize {
    (frame % RING_FRAMES as u64) as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "what the voice holds is at most the 8192 frames of its ring"
)]
const fn u64_to_frames(frames: u64) -> usize {
    frames as usize
}

const fn frames_to_u64(frames: usize) -> u64 {
    frames as u64
}

#[expect(clippy::cast_possible_wrap, reason = "a read is at most 1024 frames")]
const fn frames_to_i64(frames: usize) -> i64 {
    frames as i64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a part of a fill is at most 1024 frames"
)]
const fn frames_to_f32(frames: usize) -> f32 {
    frames as f32
}
