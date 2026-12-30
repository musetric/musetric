mod clock;
mod section;

use std::{
    collections::VecDeque,
    mem,
    sync::{
        Arc, Weak,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
};

use musetric_dsp::{
    gap::silent_frames, microphone::MicrophoneCurve, player::Input, render::QUANTUM, seam::Seam,
};

pub use self::clock::{CaptureClock, Captured, Moment};
use self::{
    clock::{Link, Posted},
    section::{Section, count_to_f64},
};
use crate::{calibration::Listening, output::SAMPLE_RATE, place::DOUBT_FRAMES};

const READ_FRAMES: usize = 1_024;
const READS_PER_QUANTUM: usize = 64;
const SECTIONS: usize = 4;
const LOUDEST: f32 = 4.0;
const GAIN_STEP: f32 = 1.0 / 128.0;
const _: () = assert!(QUANTUM == 128);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Run {
    pub number: u32,
    pub rate: u32,
}

impl Run {
    #[must_use]
    pub const fn first(rate: u32) -> Self {
        Self { number: 0, rate }
    }

    fn step(self) -> f64 {
        f64::from(self.rate) / f64::from(SAMPLE_RATE)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Read {
    pub run: Run,
    pub frame: i64,
    pub count: usize,
}

pub trait Reader: Send {
    fn read(&mut self, samples: &mut [f32]) -> Read;
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Losses {
    pub lost_frames: u64,
    pub silent_frames: u64,
    pub late_frames: u64,
    pub jumps: u64,
    pub clamped_frames: u64,
    pub broken_frames: u64,
}

#[derive(Default)]
struct Shared {
    latency_frames: AtomicU64,
    ready: AtomicBool,
    sounding: AtomicBool,
    lost_frames: AtomicU64,
    silent_frames: AtomicU64,
    late_frames: AtomicU64,
    jumps: AtomicU64,
    clamped_frames: AtomicU64,
    broken_frames: AtomicU64,
}

pub struct CaptureOptions {
    pub reader: Box<dyn Reader>,
    pub run: Run,
    pub latency_frames: f64,
    pub phone: Option<MicrophoneCurve>,
    pub built_in: bool,
}

#[must_use]
pub fn capture(options: CaptureOptions) -> (Box<Capture>, CaptureClock) {
    let shared = Arc::new(Shared {
        latency_frames: AtomicU64::new(options.latency_frames.to_bits()),
        ..Shared::default()
    });
    let mut sections = VecDeque::with_capacity(SECTIONS);
    sections.push_back(Box::new(Section::new(options.run)));
    let (clock, link) = CaptureClock::open(options.run, Arc::clone(&shared));
    let capture = Capture {
        reader: options.reader,
        phone: options.phone,
        built_in: options.built_in,
        shared,
        link,
        sections,
        waiting: None,
        ended: None,
        passed: 0.0,
        lost: 0.0,
        silent: 0.0,
        late: 0.0,
        jumps: 0,
        tamed: Tamed::default(),
        seam: Seam::default(),
        gain: None,
        read: vec![0.0; READ_FRAMES],
        quantum: [0.0; QUANTUM],
        keeps_place: false,
        had_take: false,
    };
    (Box::new(capture), clock)
}

pub(crate) struct Readiness(Weak<Shared>);

impl Readiness {
    pub(crate) fn is_ready(&self) -> bool {
        self.0
            .upgrade()
            .is_some_and(|shared| shared.ready.load(Ordering::Acquire))
    }
}

enum Reach {
    Here,
    NotYet,
    Never,
}

pub struct Capture {
    reader: Box<dyn Reader>,
    phone: Option<MicrophoneCurve>,
    built_in: bool,
    shared: Arc<Shared>,
    link: Link,
    sections: VecDeque<Box<Section>>,
    waiting: Option<Read>,
    ended: Option<f64>,
    passed: f64,
    lost: f64,
    silent: f64,
    late: f64,
    jumps: u64,
    tamed: Tamed,
    seam: Seam,
    gain: Option<f32>,
    read: Vec<f32>,
    quantum: [f32; QUANTUM],
    keeps_place: bool,
    had_take: bool,
}

impl Capture {
    pub(crate) fn readiness(&self) -> Readiness {
        Readiness(Arc::downgrade(&self.shared))
    }

    pub(crate) const fn is_built_in(&self) -> bool {
        self.built_in
    }

    pub(crate) const fn start_take(&mut self) {
        self.keep_place(false);
        self.had_take = true;
    }

    pub(crate) const fn had_take(&self) -> bool {
        self.had_take
    }

    pub(crate) const fn keep_place(&mut self, keeps: bool) {
        self.keeps_place = keeps;
    }

    pub(crate) fn holds(&mut self, frames: usize, listening: Option<&mut Listening>) -> bool {
        self.listen(listening);
        self.sections
            .front()
            .is_some_and(|section| section.holds(frames))
    }

    pub(crate) fn hear(
        &mut self,
        at: f64,
        gain: f32,
        mut listening: Option<&mut Listening>,
    ) -> Input<'_> {
        self.listen(listening.as_deref_mut());
        let latency_frames = f64::from_bits(self.shared.latency_frames.load(Ordering::Acquire));
        let heard = at - latency_frames;
        self.take_places(heard);
        if let Some(oldest) = self.sections.front_mut() {
            self.jumps += u64::from(oldest.leave_far(heard));
        }
        let sounding = self.sound(heard);
        self.shared.sounding.store(sounding > 0, Ordering::Relaxed);
        tell(&self.shared.lost_frames, self.lost);
        tell(&self.shared.silent_frames, self.silent);
        tell(&self.shared.late_frames, self.late);
        self.shared.jumps.store(self.jumps, Ordering::Relaxed);
        let Tamed { clamped, broken } = self.tamed;
        self.shared.clamped_frames.store(clamped, Ordering::Relaxed);
        self.shared.broken_frames.store(broken, Ordering::Relaxed);
        if sounding == 0 {
            self.seam.break_off();
            if let Some(listener) = listening {
                listener.hear(at, Some(latency_frames), None);
            }
            return Input::missing(QUANTUM);
        }
        if sounding == QUANTUM {
            self.shared.ready.store(true, Ordering::Release);
        }
        self.process_phone();
        if let Some(listener) = listening {
            listener.hear(at, Some(latency_frames), Some(&self.quantum));
        }
        self.raise_to(gain);
        Input::mono(&self.quantum)
    }

    fn process_phone(&mut self) {
        if let Some(phone) = &mut self.phone {
            phone.process_all(&mut self.quantum);
        }
    }

    fn listen(&mut self, mut listening: Option<&mut Listening>) {
        for _ in 0..READS_PER_QUANTUM {
            let waiting = self.waiting.take();
            let read = waiting.unwrap_or_else(|| self.reader.read(&mut self.read));
            if read.count == 0 {
                return;
            }
            match self.reach(&read) {
                Reach::Here => self.store(read, listening.as_deref_mut()),
                Reach::Never => self.passed += count_to_f64(read.count) / read.run.step(),
                Reach::NotYet => {
                    self.waiting = Some(read);
                    return;
                }
            }
        }
    }

    fn reach(&mut self, read: &Read) -> Reach {
        let run = read.run;
        if self.sections.back().is_some_and(|newest| newest.run == run) {
            return Reach::Here;
        }
        while let Some(next) = self.next_run().filter(|next| next.number <= run.number) {
            let Ok(section) = self.link.opened.pop() else {
                break;
            };
            if next == run {
                self.begin(section, read.frame);
                return Reach::Here;
            }
            self.link.spent.push(section).ok();
        }
        self.next_run().map_or(Reach::NotYet, |_| Reach::Never)
    }

    fn next_run(&self) -> Option<Run> {
        self.link.opened.peek().ok().map(|section| section.run)
    }

    fn begin(&mut self, mut section: Box<Section>, first: i64) {
        if let Some(newest) = self.sections.back_mut() {
            newest.is_closed = true;
            section.follow_on(newest, first);
        }
        self.sections.push_back(section);
    }

    fn store(&mut self, read: Read, listening: Option<&mut Listening>) {
        let Some(section) = self.sections.back_mut() else {
            return;
        };
        let heard = &mut self.read[..read.count];
        for sample in &mut *heard {
            *sample = self.tamed.tame(*sample);
        }
        if let Some(listener) = listening
            && let Some(at) = section.lies_at(read.frame)
        {
            listener.tap(read, at, heard);
        }
        let stored = section.store(read.frame, heard);
        self.lost += stored.lost;
        self.silent += stored.silent;
        self.late += stored.late;
        self.jumps += u64::from(stored.restarted);
    }

    fn take_places(&mut self, heard: f64) {
        while let Some(Posted { run, place }) = self.next_place(heard) {
            self.link.places.pop().ok();
            let mut sections = self.sections.iter_mut();
            if let Some(section) = sections.find(|section| section.run.number == run)
                && !(self.keeps_place && section.is_measured())
            {
                self.jumps += u64::from(section.move_to(place));
            }
        }
    }

    fn next_place(&self, heard: f64) -> Option<Posted> {
        let next = *self.link.places.peek().ok()?;
        let mut later = self
            .sections
            .iter()
            .skip_while(|section| section.run.number < next.run);
        later
            .next()
            .is_some_and(|section| {
                section.run.number > next.run || section.can_move_to(next.place, heard)
            })
            .then_some(next)
    }

    fn sound(&mut self, heard: f64) -> usize {
        self.quantum.fill(0.0);
        let (mut at, mut sounding) = (0, 0);
        while at < QUANTUM {
            let from = heard + count_to_f64(at);
            self.leave_ended(from);
            let Some(section) = self.sections.front_mut() else {
                break;
            };
            let is_new = !section.is_heard;
            let Some(part) = section.render(&mut self.quantum[at..], from) else {
                break;
            };
            let is_closed = section.is_closed;
            let begins = section.begins().filter(|_| is_new);
            let (silent, sung) =
                self.quantum[at..][..part.silent + part.sounding].split_at_mut(part.silent);
            self.seam.cross(silent);
            if part.goes_on {
                self.seam.go_on(sung);
            } else {
                self.seam.cross(sung);
            }
            if let Some(first) = begins {
                self.count_silence(first, from + count_to_f64(part.silent));
            }
            at += part.silent + part.sounding;
            sounding += part.sounding;
            if !is_closed {
                break;
            }
        }
        if sounding > 0 {
            self.seam.cross(&mut self.quantum[at..]);
        }
        sounding
    }

    fn leave_ended(&mut self, heard: f64) {
        while let Some(oldest) = self.sections.front() {
            let ended = oldest.ended(heard);
            let is_waited =
                oldest.is_placed() || !self.sections.iter().any(|next| next.is_placed());
            if ended.is_none() && is_waited {
                return;
            }
            if oldest.is_heard {
                self.ended = ended;
            }
            if let Some(section) = self.sections.pop_front() {
                self.link.spent.push(section).ok();
            }
        }
    }

    fn raise_to(&mut self, gain: f32) {
        let from = self.gain.replace(gain).unwrap_or(gain);
        let step = (gain - from) * GAIN_STEP;
        let mut level = from;
        for sample in &mut self.quantum {
            level += step;
            *sample *= level;
        }
    }

    fn count_silence(&mut self, begins: f64, from: f64) {
        let passed = mem::take(&mut self.passed);
        let Some(ended) = self.ended.take() else {
            return;
        };
        let silence = (from - ended).max(0.0);
        let late = (passed + (from - begins).floor()).clamp(0.0, silence);
        let lost = silence - late;
        self.late += late;
        self.lost += lost;
        self.silent += silent_frames(lost);
        self.jumps += u64::from(ended - begins > DOUBT_FRAMES);
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a count of frames is not negative and far below u64::MAX"
)]
fn tell(count: &AtomicU64, frames: f64) {
    count.store(frames.round() as u64, Ordering::Relaxed);
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Tamed {
    pub(crate) clamped: u64,
    pub(crate) broken: u64,
}

impl Tamed {
    pub(crate) fn tame(&mut self, sample: f32) -> f32 {
        if !sample.is_finite() {
            self.broken += 1;
            return 0.0;
        }
        if sample.abs() > LOUDEST {
            self.clamped += 1;
            return sample.clamp(-LOUDEST, LOUDEST);
        }
        sample
    }
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "samples held in memory are far fewer than i64::MAX"
)]
pub(crate) const fn frames_of(samples: &[f32]) -> i64 {
    samples.len() as i64
}
