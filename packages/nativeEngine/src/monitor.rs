use std::{
    fmt,
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use musetric_dsp::{
    feedback::LONG_PROBE_FRAMES,
    microphone::MicrophoneCurve,
    render::CHANNELS,
    reverb::{Choice, Ears, Reverb},
    seam::Seam,
};
use rtrb::{Consumer, Producer, RingBuffer};

use crate::{
    capture::{Reader, Run, Tamed},
    messenger,
    output::SAMPLE_RATE,
};

#[cfg(feature = "measure")]
mod levels;

#[cfg(feature = "measure")]
pub use levels::{Loudness, VoiceLevels};

const RING_FRAMES: usize = 8_192;
const MOST_CUSHION_FRAMES: usize = RING_FRAMES / 4;
const READ_FRAMES: usize = 1_024;
const READS_PER_FILL: usize = 64;
const MONO_FRAMES: usize = 1_024;
const PATIENCE_FRAMES: usize = 4_800;
const MOST_EXCESS_FRAMES: usize = 2_400;
const FULL_SCALE: f32 = 1.0;
const RELEASE: f32 = 1.0 / 2_400.0;
const SETTLED: f32 = 1.0e-4;
const LISTENED_FRAMES: usize = 24_000;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct MonitorCounts {
    pub played_frames: u64,
    pub held_frames: u64,
    pub gaps: u64,
    pub drops: u64,
    pub dropped_frames: u64,
    pub clamped_frames: u64,
    pub broken_frames: u64,
    pub long_calls: u64,
    pub refused: bool,
    pub failed: bool,
}

#[derive(Default)]
struct Shared {
    played_frames: AtomicU64,
    held_frames: AtomicU64,
    gaps: AtomicU64,
    drops: AtomicU64,
    dropped_frames: AtomicU64,
    clamped_frames: AtomicU64,
    broken_frames: AtomicU64,
    long_calls: AtomicU64,
    refused: AtomicBool,
    failed: AtomicBool,
    #[cfg(feature = "measure")]
    meters: levels::Meters,
    listening: AtomicBool,
    unheard_frames: AtomicU64,
    taking: AtomicBool,
    probe_cut: AtomicBool,
}

pub struct MonitorWatch {
    shared: Arc<Shared>,
    heard: Consumer<f32>,
    probe: Producer<f32>,
}

impl MonitorWatch {
    #[must_use]
    pub fn counts(&self) -> MonitorCounts {
        let shared = &self.shared;
        MonitorCounts {
            played_frames: shared.played_frames.load(Ordering::Relaxed),
            held_frames: shared.held_frames.load(Ordering::Relaxed),
            gaps: shared.gaps.load(Ordering::Relaxed),
            drops: shared.drops.load(Ordering::Relaxed),
            dropped_frames: shared.dropped_frames.load(Ordering::Relaxed),
            clamped_frames: shared.clamped_frames.load(Ordering::Relaxed),
            broken_frames: shared.broken_frames.load(Ordering::Relaxed),
            long_calls: shared.long_calls.load(Ordering::Relaxed),
            refused: shared.refused.load(Ordering::Relaxed),
            failed: shared.failed.load(Ordering::Relaxed),
        }
    }

    #[cfg(feature = "measure")]
    #[must_use]
    pub fn take_levels(&self) -> VoiceLevels {
        self.shared.meters.take()
    }

    pub fn listen(&self, listening: bool) {
        self.shared.listening.store(listening, Ordering::Release);
    }

    pub fn take_listened(&mut self, mut hear: impl FnMut(&[f32])) -> u64 {
        let slots = self.heard.slots();
        if let Ok(chunk) = self.heard.read_chunk(slots) {
            let (first, second) = chunk.as_slices();
            hear(first);
            hear(second);
            chunk.commit_all();
        }
        self.shared.unheard_frames.swap(0, Ordering::Relaxed)
    }

    #[must_use]
    pub fn probe(&mut self, samples: &[f32]) -> usize {
        self.shared.probe_cut.store(false, Ordering::Release);
        let count = self.probe.slots().min(samples.len());
        let Ok(mut chunk) = self.probe.write_chunk(count) else {
            return 0;
        };
        let (first, second) = chunk.as_mut_slices();
        let split = first.len();
        first.copy_from_slice(&samples[..split]);
        second.copy_from_slice(&samples[split..count]);
        chunk.commit_all();
        count
    }

    #[must_use]
    pub fn probes(&self) -> bool {
        self.probe.slots() < self.probe.buffer().capacity()
    }

    #[must_use]
    pub fn is_taking(&self) -> bool {
        self.shared.taking.load(Ordering::Acquire)
    }

    #[must_use]
    pub fn is_probe_cut(&self) -> bool {
        self.shared.probe_cut.load(Ordering::Acquire)
    }

    pub(crate) fn is_freed(&self) -> bool {
        Arc::strong_count(&self.shared) == 1
    }
}

pub struct Gate {
    engine: Arc<messenger::Shared>,
    checked: AtomicU64,
}

impl Gate {
    pub(crate) const fn new(engine: Arc<messenger::Shared>) -> Self {
        Self {
            engine,
            checked: AtomicU64::new(0),
        }
    }

    pub(crate) fn open_for(&self, opening: u64) {
        self.checked.store(opening, Ordering::Release);
    }

    pub(crate) fn close(&self) {
        self.checked.store(0, Ordering::Release);
    }

    fn heard_on(&self) -> (u64, bool) {
        let opening = self.engine.openings.load(Ordering::Acquire);
        let checked = self.checked.load(Ordering::Acquire);
        (opening, checked != 0 && checked == opening)
    }
}

pub struct MonitorOptions {
    pub reader: Box<dyn Reader>,
    pub run: Run,
    pub cushion_frames: usize,
    pub gate: Option<Arc<Gate>>,
    pub curve: Option<MicrophoneCurve>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MonitorError {
    Cushion(usize),
}

impl fmt::Display for MonitorError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cushion(frames) => write!(
                formatter,
                "a cushion of {frames} frames is outside 1 to {MOST_CUSHION_FRAMES}"
            ),
        }
    }
}

impl std::error::Error for MonitorError {}

pub fn monitor(options: MonitorOptions) -> Result<(Box<Monitor>, MonitorWatch), MonitorError> {
    let cushion = options.cushion_frames;
    if !(1..=MOST_CUSHION_FRAMES).contains(&cushion) {
        return Err(MonitorError::Cushion(cushion));
    }
    let shared = Arc::new(Shared::default());
    let refused = options.run.rate != SAMPLE_RATE;
    shared.refused.store(refused, Ordering::Relaxed);
    let (listener, heard) = RingBuffer::new(LISTENED_FRAMES);
    let (probe, probed) = RingBuffer::new(LONG_PROBE_FRAMES);
    let monitor = Monitor {
        reader: options.reader,
        gate: options.gate,
        curve: options.curve,
        run: options.run,
        refused,
        cushion,
        ring: vec![0.0; RING_FRAMES],
        written: 0,
        read: 0,
        next: None,
        primed: false,
        crossing: true,
        over: 0,
        seam: Seam::default(),
        level: None,
        opening: 0,
        reverb: Reverb::new(),
        ceiling: FULL_SCALE,
        scratch: vec![0.0; READ_FRAMES],
        mono: vec![0.0; MONO_FRAMES],
        wet: vec![[0.0; CHANNELS]; MONO_FRAMES],
        listener,
        probed,
        shared: Arc::clone(&shared),
    };
    Ok((
        Box::new(monitor),
        MonitorWatch {
            shared,
            heard,
            probe,
        },
    ))
}

pub struct Monitor {
    reader: Box<dyn Reader>,
    gate: Option<Arc<Gate>>,
    curve: Option<MicrophoneCurve>,
    run: Run,
    refused: bool,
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
    opening: u64,
    reverb: Reverb,
    ceiling: f32,
    scratch: Vec<f32>,
    mono: Vec<f32>,
    wet: Vec<Ears>,
    listener: Producer<f32>,
    probed: Consumer<f32>,
    shared: Arc<Shared>,
}

impl Monitor {
    pub(crate) fn mix(&mut self, output: &mut [f32], level: f32, reverb: Choice) {
        let (opening, heard) = self.gate.as_ref().map_or((0, true), |gate| gate.heard_on());
        if opening != self.opening {
            self.opening = opening;
            self.level = Some(0.0);
        }
        let target = if heard { level } else { 0.0 };
        self.take_in();
        let frames = output.len() / CHANNELS;
        let (playing, mut short) = self.ready(frames);
        let from = self.level.replace(target).unwrap_or(target);
        let step = (target - from) / frames_to_f32(frames.max(1));
        let mut gain = from;
        let mut done = 0;
        for part in output.chunks_mut(CHANNELS * MONO_FRAMES) {
            let count = part.len() / CHANNELS;
            let sounding = playing.saturating_sub(done).min(count);
            self.consume(sounding);
            if sounding < count && short {
                short = false;
                self.crossing = true;
            }
            self.silence(sounding, count);
            self.reverb
                .process(&self.mono[..count], &mut self.wet[..count], reverb);
            gain = self.add(part, gain, step);
            done += count;
        }
        self.shared
            .held_frames
            .store(self.held(), Ordering::Relaxed);
    }

    pub(crate) fn follow_take(&mut self, takes: bool) {
        self.shared.taking.store(takes, Ordering::Release);
        let queued = self.probed.slots();
        if !takes || queued == 0 {
            return;
        }
        if let Ok(chunk) = self.probed.read_chunk(queued) {
            self.shared.probe_cut.store(true, Ordering::Release);
            chunk.commit_all();
        }
    }

    pub(crate) fn play_probe(&mut self, output: &mut [f32], loudness: f32) {
        let frames = output.len() / CHANNELS;
        let count = self.probed.slots().min(frames);
        let Ok(chunk) = self.probed.read_chunk(count) else {
            return;
        };
        let (first, second) = chunk.as_slices();
        let (whole, _) = output.as_chunks_mut::<CHANNELS>();
        for (frame, sample) in whole.iter_mut().zip(first.iter().chain(second)) {
            for channel in frame {
                *channel += sample * loudness;
            }
        }
        chunk.commit_all();
    }

    pub(crate) fn fail(&self) {
        self.shared.failed.store(true, Ordering::Relaxed);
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
                self.refused = read.run.rate != SAMPLE_RATE;
                self.shared.refused.store(self.refused, Ordering::Relaxed);
            }
            if self.refused {
                continue;
            }
            if let Some(next) = self.next
                && next != read.frame
            {
                self.shared
                    .unheard_frames
                    .fetch_add(read.frame.abs_diff(next), Ordering::Relaxed);
                self.break_off();
            }
            self.store(read.count);
            self.next = read.frame.checked_add(frames_to_i64(read.count));
        }
    }

    fn store(&mut self, count: usize) {
        let listening = self.shared.listening.load(Ordering::Acquire);
        let mut tamed = Tamed::default();
        #[cfg(feature = "measure")]
        let mut input = levels::Heard::default();
        let mut unheard = 0;
        for &sample in &self.scratch[..count] {
            let sound = tamed.tame(sample);
            #[cfg(feature = "measure")]
            input.hear(sound);
            let voice = self
                .curve
                .as_mut()
                .map_or(sound, |curve| curve.process(sound));
            self.ring[ring_index(self.written)] = voice;
            self.written += 1;
            if listening && self.listener.push(voice).is_err() {
                unheard += 1;
            }
        }
        self.shared
            .clamped_frames
            .fetch_add(tamed.clamped, Ordering::Relaxed);
        self.shared
            .broken_frames
            .fetch_add(tamed.broken, Ordering::Relaxed);
        self.shared
            .unheard_frames
            .fetch_add(unheard, Ordering::Relaxed);
        #[cfg(feature = "measure")]
        self.shared.meters.hear_input(&input);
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

    fn ready(&mut self, frames: usize) -> (usize, bool) {
        if frames + self.cushion + MOST_EXCESS_FRAMES > RING_FRAMES {
            self.shared.long_calls.fetch_add(1, Ordering::Relaxed);
            self.break_off();
            return (0, false);
        }
        if self.primed {
            self.steer(frames);
        } else if !self.prime(frames) {
            return (0, false);
        }
        let held = u64_to_frames(self.held());
        if held >= frames {
            return (frames, false);
        }
        self.primed = false;
        self.shared.gaps.fetch_add(1, Ordering::Relaxed);
        (held, true)
    }

    fn prime(&mut self, frames: usize) -> bool {
        let held = u64_to_frames(self.held());
        let wanted = frames + self.cushion;
        if self.refused || held < wanted {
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

    fn consume(&mut self, frames: usize) {
        if frames == 0 {
            return;
        }
        for sample in &mut self.mono[..frames] {
            *sample = self.ring[ring_index(self.read)];
            self.read += 1;
        }
        self.join(0, frames);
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

    fn add(&mut self, part: &mut [f32], from: f32, step: f32) -> f32 {
        let mut gain = from;
        #[cfg(feature = "measure")]
        let mut mixed = levels::Heard::default();
        let (whole, _) = part.as_chunks_mut::<CHANNELS>();
        for ((frame, sample), wet) in whole.iter_mut().zip(&self.mono).zip(&self.wet) {
            gain += step;
            let heard = wet.map(|ear| (sample + ear) * gain);
            let loudest = frame
                .iter()
                .zip(heard)
                .fold(0.0_f32, |loudest, (song, voice)| {
                    loudest.max((song + voice).abs())
                });
            let cut = loudest * self.ceiling > FULL_SCALE;
            if cut {
                self.ceiling = FULL_SCALE / loudest;
            }
            #[cfg(feature = "measure")]
            {
                mixed.hear(heard[0].abs().max(heard[1].abs()) * self.ceiling);
                mixed.limit(self.ceiling, cut);
            }
            for (channel, voice) in frame.iter_mut().zip(heard) {
                *channel = (*channel + voice) * self.ceiling;
            }
            self.ceiling += (FULL_SCALE - self.ceiling) * RELEASE;
            if FULL_SCALE - self.ceiling < SETTLED {
                self.ceiling = FULL_SCALE;
            }
        }
        #[cfg(feature = "measure")]
        self.shared.meters.hear_mixed(&mixed);
        gain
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
    reason = "the monitor holds at most its ring and the 65536 frames of one fill"
)]
const fn u64_to_frames(frames: u64) -> usize {
    frames as usize
}

const fn frames_to_u64(frames: usize) -> u64 {
    frames as u64
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "a read is at most the 1024 frames of the scratch"
)]
const fn frames_to_i64(frames: usize) -> i64 {
    frames as i64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a call of the output is far below 2^24 frames"
)]
const fn frames_to_f32(frames: usize) -> f32 {
    frames as f32
}
