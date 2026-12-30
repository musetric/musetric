use std::{
    mem,
    sync::{
        Arc, Mutex,
        atomic::Ordering,
        mpsc::{Receiver, Sender},
    },
    time::{Duration, Instant},
};

use musetric_dsp::{
    gap::silent_frames,
    player::{Command, Remote, Transport, words::Recorded},
};

use crate::{
    callback::Closing,
    capture::Losses,
    input::Microphone,
    messenger::{Page, Shared},
    output::{AudioThread, SAMPLE_RATE},
    pages::Data,
};

const WATCH_PERIOD: Duration = Duration::from_millis(100);
const ASK_PERIOD: Duration = Duration::from_secs(1);
const PAGE_LIMIT: Duration = Duration::from_secs(10);
const FLUSH_LIMIT: Duration = Duration::from_millis(1_500);
pub(crate) const END_LIMIT: Duration = Duration::from_secs(2);
const STORE_LIMIT_FRAMES: u64 = 10 * SAMPLE_RATE as u64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Cut {
    Microphone(String),
    Output,
    Engine,
    Page,
    Store,
    Host,
    Closing,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Gap {
    pub start_frame: u32,
    pub offset: u32,
    pub frames: u64,
    pub silent_frames: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tap {
    pub start_frame: u32,
    pub offset: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TakeReport {
    pub cut: Option<Cut>,
    pub gaps: Vec<Gap>,
    pub clamped_frames: u64,
    pub broken_frames: u64,
    pub tap: Option<Tap>,
}

impl TakeReport {
    #[must_use]
    pub fn lost_seconds(&self) -> f64 {
        let silent = self.gaps.iter().map(|gap| gap.silent_frames).sum();
        seconds_of(silent)
    }
}

pub trait TakeStore: Send {
    fn write(&self, start_frame: u32, offset: u32, samples: Vec<f32>);

    fn write_played(&self, _start_frame: u32, _offset: u32, _samples: Vec<f32>) {}

    fn unstored_frames(&self) -> u64;

    fn is_open(&self) -> bool;

    fn finish(self: Box<Self>, report: TakeReport);
}

pub(crate) enum TakeOrder {
    Start {
        take: f64,
        store: Box<dyn TakeStore>,
    },
    Refused {
        take: f64,
        reason: Cut,
    },
    Cut(Cut, Option<Sender<()>>),
    Asked,
}

struct Chunk {
    start_frame: u32,
    offset: u32,
    samples: Vec<f32>,
}

impl Chunk {
    fn read(start_frame: f64, offset: f64, samples: &[f64]) -> Option<Self> {
        Some(Self {
            start_frame: whole(start_frame)?,
            offset: whole(offset)?,
            samples: samples.iter().copied().map(to_sample).collect(),
        })
    }
}

#[derive(Clone, Copy, Default)]
struct Unheard {
    frames: u64,
    silent: u64,
}

impl Unheard {
    const fn lost(losses: Losses) -> Self {
        Self {
            frames: losses.lost_frames,
            silent: losses.silent_frames,
        }
    }

    fn absent(frames: u32) -> Self {
        Self {
            frames: u64::from(frames),
            silent: whole(silent_frames(f64::from(frames))).map_or(0, u64::from),
        }
    }

    const fn since(self, before: Self) -> Self {
        Self {
            frames: self.frames.saturating_sub(before.frames),
            silent: self.silent.saturating_sub(before.silent),
        }
    }

    const fn add(&mut self, more: Self) {
        self.frames += more.frames;
        self.silent += more.silent;
    }
}

#[derive(Clone, Copy, Default)]
struct Silence {
    absent: Unheard,
    lost: Unheard,
}

struct Running {
    take: f64,
    store: Box<dyn TakeStore>,
    started: bool,
    run: (u32, u32),
    losses: Losses,
    silence: Silence,
    report: TakeReport,
    cut_at: Option<Instant>,
    drained: u64,
    asked_at: Option<Instant>,
    closed: Option<usize>,
}

impl Running {
    fn tell_end(&self) {
        if self.closed.is_some() {
            self.tell_drain(&name_limit(FLUSH_LIMIT));
        } else {
            self.tell_drain("its drain");
        }
    }

    fn tell_drain(&self, closer: &str) {
        let (Some(cut), Some(cut_at)) = (&self.report.cut, self.cut_at) else {
            return;
        };
        let asked = match self.asked_at.map(|at| at.checked_duration_since(cut_at)) {
            None => String::new(),
            Some(None) => "; the page asked it to end before the cut".to_owned(),
            Some(Some(after)) => format!(
                "; the page asked it to end {} ms after the cut",
                after.as_millis()
            ),
        };
        let flushed = self.closed.map_or_else(String::new, |kept| {
            format!(" with {kept} kept frames flushed")
        });
        log::info!(
            "the take cut by {cut:?} drained {} frames in the {} ms after its cut, and {closer} closed it{flushed}{asked}",
            self.drained,
            cut_at.elapsed().as_millis()
        );
    }

    fn write(&mut self, chunk: Chunk, losses: Losses) {
        let Chunk {
            start_frame,
            offset,
            samples,
        } = chunk;
        let (run, written) = self.run;
        let reached = if run == start_frame { written } else { 0 };
        let before = mem::replace(&mut self.losses, losses);
        let silence = Silence {
            absent: Unheard::absent(offset.saturating_sub(reached)),
            lost: Unheard::lost(losses).since(Unheard::lost(before)),
        };
        let report = &mut self.report;
        report.clamped_frames += losses.clamped_frames.saturating_sub(before.clamped_frames);
        report.broken_frames += losses.broken_frames.saturating_sub(before.broken_frames);
        if silence.absent.frames > 0 || silence.lost.frames > 0 {
            self.note((start_frame, offset.min(reached)), silence);
        }
        let count = u32::try_from(samples.len()).unwrap_or(u32::MAX);
        self.run = (start_frame, offset.saturating_add(count));
        self.store.write(start_frame, offset, samples);
    }

    fn note(&mut self, (start_frame, offset): (u32, u32), silence: Silence) {
        let gaps = &mut self.report.gaps;
        let near = gaps.last().is_some_and(|last| {
            last.start_frame == start_frame && offset < last.offset + SAMPLE_RATE
        });
        if !near {
            self.silence = Silence::default();
            gaps.push(Gap {
                start_frame,
                offset,
                frames: 0,
                silent_frames: 0,
            });
        }
        let Silence { absent, lost } = &mut self.silence;
        absent.add(silence.absent);
        lost.add(silence.lost);
        if let Some(last) = gaps.last_mut() {
            last.frames = absent.frames.max(lost.frames);
            last.silent_frames = absent.silent.max(lost.silent);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Turn {
    Ask(u64),
    Wait,
    Silent,
}

#[derive(Default)]
struct Asking {
    asked: u64,
    asked_at: Option<Instant>,
}

impl Asking {
    const fn rest(&mut self) {
        self.asked_at = None;
    }

    fn step(&mut self, answered: u64) -> Turn {
        let waited = self.asked_at.map(|at| at.elapsed());
        match waited {
            Some(silence) if answered < self.asked => {
                if silence >= PAGE_LIMIT {
                    Turn::Silent
                } else {
                    Turn::Wait
                }
            }
            Some(pause) if pause < ASK_PERIOD => Turn::Wait,
            _ => {
                self.asked += 1;
                self.asked_at = Some(Instant::now());
                Turn::Ask(self.asked)
            }
        }
    }
}

pub(crate) struct Links {
    pub data: Arc<Mutex<Data>>,
    pub shared: Arc<Shared>,
    pub microphone: Arc<Microphone>,
    pub page: Arc<dyn Page>,
    pub audio: AudioThread,
}

pub(crate) struct Recorder {
    orders: Receiver<TakeOrder>,
    links: Links,
    takes: Vec<Running>,
    ending: Vec<Sender<()>>,
    asking: Asking,
    watched: Instant,
}

impl Recorder {
    pub(crate) fn new(orders: Receiver<TakeOrder>, links: Links) -> Self {
        Self {
            orders,
            links,
            takes: Vec::new(),
            ending: Vec::new(),
            asking: Asking::default(),
            watched: Instant::now(),
        }
    }

    pub(crate) fn hear(&mut self, recorded: Recorded<'_>) -> bool {
        match recorded {
            Recorded::Started { take } => self.start(take),
            Recorded::Chunk {
                start_frame,
                offset,
                samples,
            } => {
                let Some(chunk) = Chunk::read(start_frame, offset, samples) else {
                    return false;
                };
                self.write(chunk);
                true
            }
            Recorded::Played {
                start_frame,
                offset,
                samples,
            } => {
                let Some(chunk) = Chunk::read(start_frame, offset, samples) else {
                    return false;
                };
                if let Some(running) = self.takes.iter().find(|running| running.started) {
                    running
                        .store
                        .write_played(chunk.start_frame, chunk.offset, chunk.samples);
                }
                true
            }
            Recorded::Flushed { tap } => {
                let tapped = tap.and_then(|found| {
                    Some(Tap {
                        start_frame: whole(found.start_frame)?,
                        offset: whole(found.offset)?,
                    })
                });
                let stopped_by_the_singer = self
                    .takes
                    .iter_mut()
                    .filter(|running| running.started && running.report.cut.is_none());
                for running in stopped_by_the_singer {
                    running.report.tap = tapped;
                }
                for running in self.takes.iter().filter(|running| running.started) {
                    running.tell_end();
                }
                self.finish(|running| running.started);
                true
            }
        }
    }

    fn start(&mut self, take: f64) -> bool {
        self.follow_orders();
        self.finish(|running| running.started);
        let armed = self
            .takes
            .iter_mut()
            .find(|running| running.take.total_cmp(&take).is_eq());
        armed.map(|running| running.started = true).is_some()
    }

    fn write(&mut self, chunk: Chunk) {
        let losses = self.losses();
        if let Some(running) = self.takes.iter_mut().find(|running| running.started) {
            let count = chunk.samples.len() as u64;
            self.links
                .shared
                .take_frames
                .fetch_add(count, Ordering::Relaxed);
            if running.cut_at.is_some() {
                running.drained += count;
            }
            running.write(chunk, losses);
        }
    }

    fn losses(&self) -> Losses {
        self.links.microphone.counts().unwrap_or_default().losses
    }

    fn finish(&mut self, over: impl Fn(&Running) -> bool) {
        for running in self.takes.extract_if(.., |running| over(running)) {
            running.store.finish(running.report);
        }
        if self.takes.is_empty() {
            self.ending.clear();
        }
    }

    pub(crate) fn fail(&mut self) {
        self.break_off(&Cut::Engine, |_| true);
    }

    fn break_off(&mut self, reason: &Cut, over: impl Fn(&Running) -> bool) {
        for running in self.takes.iter_mut().filter(|running| over(running)) {
            running.report.cut.get_or_insert_with(|| reason.clone());
        }
        self.finish(over);
    }

    pub(crate) fn cut(&mut self, reason: Cut) {
        let Some(running) = self.takes.last_mut() else {
            return;
        };
        if running.cut_at.is_some() {
            return;
        }
        running.report.cut = Some(reason);
        running.cut_at = Some(Instant::now());
        if let Err(refused) = self.links.stop() {
            self.links.page.failed(&refused);
        }
    }

    pub(crate) fn step(&mut self) {
        self.follow_orders();
        if self.watched.elapsed() < WATCH_PERIOD {
            return;
        }
        self.watched = Instant::now();
        self.watch_take();
        self.watch_page();
    }

    fn follow_orders(&mut self) {
        while let Ok(order) = self.orders.try_recv() {
            match order {
                TakeOrder::Start { take, store } => self.arm(take, store),
                TakeOrder::Refused { take, reason } => {
                    self.break_off(&reason, |running| running.take.total_cmp(&take).is_eq());
                }
                TakeOrder::Cut(reason, ended) => self.end(reason, ended),
                TakeOrder::Asked => self.note_asked(),
            }
        }
    }

    fn arm(&mut self, take: f64, store: Box<dyn TakeStore>) {
        self.takes.push(Running {
            take,
            store,
            started: false,
            run: (0, 0),
            losses: self.losses(),
            silence: Silence::default(),
            report: TakeReport::default(),
            cut_at: None,
            drained: 0,
            asked_at: None,
            closed: None,
        });
    }

    fn end(&mut self, reason: Cut, ended: Option<Sender<()>>) {
        self.cut(reason);
        if !self.takes.is_empty() {
            self.ending.extend(ended);
        }
    }

    fn watch_take(&mut self) {
        let Some(running) = self.takes.last() else {
            return;
        };
        if let Some(at) = running.cut_at {
            let waited = at.elapsed();
            if running.closed.is_none() && waited >= FLUSH_LIMIT {
                self.close_at_limit();
            } else if waited >= END_LIMIT {
                self.end_at_limit(END_LIMIT);
            }
            return;
        }
        if !running.store.is_open() {
            self.cut(Cut::Host);
        } else if running.store.unstored_frames() > STORE_LIMIT_FRAMES {
            self.cut(Cut::Store);
        }
    }

    fn close_at_limit(&mut self) {
        match self.links.audio.close_take() {
            Closing::Idle => self.end_at_limit(FLUSH_LIMIT),
            Closing::Drained { passed } => tell_passed(passed),
            Closing::Closed { passed, kept } => {
                tell_passed(passed);
                if let Some(running) = self.takes.last_mut() {
                    running.closed = Some(kept);
                }
            }
        }
    }

    fn end_at_limit(&mut self, limit: Duration) {
        for running in &self.takes {
            running.tell_drain(&name_limit(limit));
        }
        self.finish(|_| true);
    }

    fn note_asked(&mut self) {
        if let Some(running) = self.takes.last_mut() {
            running.asked_at.get_or_insert_with(Instant::now);
        }
    }

    fn watch_page(&mut self) {
        if self.takes.is_empty() && !self.links.microphone.is_open() {
            self.asking.rest();
            return;
        }
        let answered = self.links.shared.answered.load(Ordering::Acquire);
        match self.asking.step(answered) {
            Turn::Ask(number) => self.links.page.ask(number),
            Turn::Wait => {}
            Turn::Silent if self.takes.is_empty() => self.links.close_microphone(),
            Turn::Silent => self.cut(Cut::Page),
        }
    }
}

impl Links {
    fn stop(&self) -> Result<(), String> {
        let mut data = self
            .data
            .lock()
            .map_err(|_| "the native engine's state is poisoned")?;
        data.control
            .apply(Command::Transport(Transport::Remote(Remote::Pause)))
            .and_then(|()| {
                data.control
                    .apply(Command::Transport(Transport::FlushRecording))
            })
            .map_err(|refused| refused.to_string())
    }

    fn close_microphone(&self) {
        if let Err(reason) = self.microphone.close_any() {
            self.page.failed(&reason);
        }
    }
}

fn name_limit(limit: Duration) -> String {
    format!("the limit of {} s", limit.as_secs_f64())
}

fn tell_passed(passed: usize) {
    if passed > 0 {
        let limit = name_limit(FLUSH_LIMIT);
        log::info!("{limit} passed {passed} frames that the microphone had given to the take");
    }
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a whole number within u32 is exact"
)]
fn whole(value: f64) -> Option<u32> {
    let fits = value.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&value);
    fits.then_some(value as u32)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a word of a chunk is an f32 that was widened"
)]
const fn to_sample(word: f64) -> f32 {
    word as f32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a take lasts hours at most, which an f64 counts exactly in frames"
)]
fn seconds_of(frames: u64) -> f64 {
    frames as f64 / f64::from(SAMPLE_RATE)
}

#[cfg(test)]
mod tests {
    use super::{Chunk, Gap, Running, Silence, TakeReport, TakeStore};
    use crate::capture::Losses;

    struct Nowhere;

    impl TakeStore for Nowhere {
        fn write(&self, _: u32, _: u32, _: Vec<f32>) {}

        fn unstored_frames(&self) -> u64 {
            0
        }

        fn is_open(&self) -> bool {
            true
        }

        fn finish(self: Box<Self>, _: TakeReport) {}
    }

    fn running(losses: Losses) -> Running {
        Running {
            take: 1.0,
            store: Box::new(Nowhere),
            started: true,
            run: (0, 0),
            losses,
            silence: Silence::default(),
            report: TakeReport::default(),
            cut_at: None,
            drained: 0,
            asked_at: None,
            closed: None,
        }
    }

    #[test]
    fn tells_a_silence_once_whether_it_is_lost_or_absent_or_both() {
        let mut running = running(Losses::default());
        for (start_frame, offset, lost_frames) in
            [(7, 0, 0), (7, 150, 0), (7, 250, 480), (8, 40, 490)]
        {
            let chunk = Chunk {
                start_frame,
                offset,
                samples: vec![0.0; 100],
            };
            let losses = Losses {
                lost_frames,
                ..Losses::default()
            };
            running.write(chunk, losses);
        }
        let told = [
            Gap {
                start_frame: 7,
                offset: 100,
                frames: 480,
                silent_frames: 0,
            },
            Gap {
                start_frame: 8,
                offset: 0,
                frames: 40,
                silent_frames: 0,
            },
        ];
        assert_eq!(running.report.gaps, told);
    }

    #[test]
    fn counts_the_samples_the_capture_clamped_or_silenced_during_the_take() {
        let before = Losses {
            clamped_frames: 3,
            broken_frames: 1,
            ..Losses::default()
        };
        let mut running = running(before);
        for (offset, clamped_frames, broken_frames) in [(0, 3, 1), (100, 5, 1), (200, 5, 4)] {
            let chunk = Chunk {
                start_frame: 7,
                offset,
                samples: vec![0.0; 100],
            };
            let losses = Losses {
                clamped_frames,
                broken_frames,
                ..Losses::default()
            };
            running.write(chunk, losses);
        }
        let report = running.report;
        assert_eq!((report.clamped_frames, report.broken_frames), (2, 3));
        assert_eq!(report.gaps, []);
    }
}
