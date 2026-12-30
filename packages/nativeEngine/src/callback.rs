#[cfg(feature = "measure")]
use std::time::Instant;
use std::{
    mem,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
    },
};

use musetric_dsp::{
    player::{Command, Event, Input, Load, Player, Remote, Transport, words},
    render::{CHANNELS, QUANTUM},
    reverb::Choice,
    stretch::Queued,
};
use rtrb::{Consumer, Producer};

#[cfg(feature = "measure")]
use crate::times::CallbackTimes;
use crate::{
    calibration::Listening,
    capture::Capture,
    change::{Change, Fate, Returned},
    monitor::Monitor,
};

const QUANTUM_SAMPLES: usize = CHANNELS * QUANTUM;
pub(crate) const COMMANDS_PER_QUANTUM: usize = 8;
pub(crate) const CHANGES_PER_QUANTUM: usize = 1_024;
pub(crate) const KEPT_WORDS: usize = 1 << 15;
const HELD_WORDS: usize = 1 << 15;

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames played of a quantum are at most 128"
)]
const fn frames_of(played: usize) -> f64 {
    played as f64
}

#[derive(Default)]
pub(crate) struct Shared {
    pub(crate) failures: AtomicU32,
    pub(crate) dropped_lines: AtomicU64,
    pub(crate) lost_words: AtomicU64,
}

pub(crate) struct Queues {
    pub(crate) changes: Consumer<Change>,
    pub(crate) returned: Producer<Returned>,
    pub(crate) words: Producer<f64>,
    pub(crate) shared: Arc<Shared>,
    pub(crate) busy: Arc<AtomicBool>,
    #[cfg(feature = "measure")]
    pub(crate) times: Arc<CallbackTimes>,
}

pub struct Callback {
    player: Box<Player>,
    capture: Option<Box<Capture>>,
    input_gain: f32,
    listening: Option<Box<Listening>>,
    monitor: Option<Box<Monitor>>,
    leaving: Option<Box<Monitor>>,
    monitor_level: f32,
    monitor_reverb: Choice,
    queues: Queues,
    event: Vec<f64>,
    held: Vec<f64>,
    quantum: [f32; QUANTUM_SAMPLES],
    played: usize,
    frame: f64,
    #[cfg(feature = "measure")]
    gain: f32,
    #[cfg(feature = "measure")]
    fault: bool,
    broken: bool,
    failed: bool,
}

fn interleave(planar: &[f32], interleaved: &mut [f32]) {
    let frames = planar.len() / CHANNELS;
    for (channel, samples) in planar.chunks_exact(frames).enumerate() {
        for (frame, sample) in samples.iter().enumerate() {
            interleaved[frame * CHANNELS + channel] = *sample;
        }
    }
}

pub(crate) enum Closing {
    Idle,
    Drained { passed: usize },
    Closed { passed: usize, kept: usize },
}

struct Posting<'posted> {
    words: &'posted mut Producer<f64>,
    held: &'posted mut Vec<f64>,
    shared: &'posted Shared,
    broken: &'posted mut bool,
}

impl Posting<'_> {
    fn line(&mut self, words: &[f64]) {
        if self.held.is_empty() && self.words.slots() >= KEPT_WORDS + words.len() {
            *self.broken |= self.words.push_entire_slice(words).is_err();
        } else {
            self.shared.dropped_lines.fetch_add(1, Ordering::Relaxed);
        }
    }

    fn kept(&mut self, words: &[f64]) {
        if self.held.is_empty() && self.words.push_entire_slice(words).is_ok() {
            return;
        }
        if self.held.len() + words.len() <= self.held.capacity() {
            self.held.extend_from_slice(words);
        } else {
            *self.broken = true;
        }
    }
}

impl Callback {
    pub(crate) fn new(player: Box<Player>, queues: Queues) -> Self {
        Self {
            player,
            capture: None,
            input_gain: 1.0,
            listening: None,
            monitor: None,
            leaving: None,
            monitor_level: 1.0,
            monitor_reverb: Choice::default(),
            queues,
            event: Vec::with_capacity(words::PLAYER_EVENT_CAPACITY_WORDS),
            held: Vec::with_capacity(HELD_WORDS),
            quantum: [0.0; QUANTUM_SAMPLES],
            played: QUANTUM,
            frame: 0.0,
            #[cfg(feature = "measure")]
            gain: 1.0,
            #[cfg(feature = "measure")]
            fault: false,
            broken: false,
            failed: false,
        }
    }

    #[must_use]
    pub fn delivered(&self) -> f64 {
        self.frame - QUANTUM_FRAMES + frames_of(self.played)
    }

    pub fn fill(&mut self, output: &mut [f32]) {
        #[cfg(feature = "measure")]
        let started = Instant::now();
        let whole = output.len() - output.len() % CHANNELS;
        let (frames, rest) = output.split_at_mut(whole);
        rest.fill(0.0);
        let mut at = 0;
        while at < frames.len() {
            if self.played == QUANTUM {
                self.next_quantum();
            }
            let from = self.played * CHANNELS;
            let count = (QUANTUM_SAMPLES - from).min(frames.len() - at);
            self.deliver(&mut frames[at..at + count], from);
            at += count;
            self.played += count / CHANNELS;
        }
        self.mix_monitors(frames);
        self.work();
        #[cfg(feature = "measure")]
        self.queues.times.record(started.elapsed());
    }

    #[must_use]
    pub fn load(&self) -> Load {
        if self.failed {
            Load::Idle
        } else {
            self.player.load()
        }
    }

    pub(crate) fn lose_output(&mut self, stand: Option<f64>) {
        if self.player.records()
            && let Some(capture) = &mut self.capture
        {
            capture.keep_place(true);
        }
        self.player.lose_output_and_end_take(stand);
    }

    pub(crate) fn take_output(&mut self, later: f64) {
        self.player.take_output(later);
    }

    pub(crate) const fn plays(&self) -> bool {
        !self.failed && self.player.playing()
    }

    pub(crate) const fn records(&self) -> bool {
        self.player.records()
    }

    pub(crate) const fn closes_take(&self) -> bool {
        self.player.closes_take()
    }

    pub(crate) fn microphone_had_take(&self) -> bool {
        self.capture
            .as_ref()
            .is_some_and(|capture| capture.had_take())
    }

    pub(crate) fn pause(&mut self, stand: Option<f64>) {
        if let Some(frame) = stand {
            self.player.stand_at(frame);
        }
        let order = Transport::Remote(Remote::Pause);
        self.player.apply(self.frame, Command::Transport(order));
    }

    pub(crate) fn skip_until(&mut self, until: f64) {
        let quanta = ((until - self.delivered()) / QUANTUM_FRAMES).floor();
        self.frame += (quanta - 1.0).max(0.0) * QUANTUM_FRAMES;
    }

    pub(crate) fn has_changes(&self) -> bool {
        !self.queues.changes.is_empty()
    }

    pub(crate) fn take_changes(&mut self) {
        self.pass(QUANTUM);
        while !self.queues.changes.is_empty() {
            self.pass(QUANTUM);
        }
    }

    pub(crate) fn close_take(&mut self, most: usize) -> Closing {
        if !self.records() {
            return Closing::Idle;
        }
        let mut passed = 0;
        if self.player.lost() {
            passed = self.pass_heard(most);
            if self.records() && self.holds(0) {
                self.pass(QUANTUM);
                passed += QUANTUM;
            }
        }
        if !self.records() {
            return Closing::Drained { passed };
        }
        let kept = self.player.close_recording();
        self.post();
        Closing::Closed { passed, kept }
    }

    fn pass_heard(&mut self, most: usize) -> usize {
        let mut passed = 0;
        while passed < most && self.records() && self.holds(QUANTUM) {
            self.pass(QUANTUM);
            passed += QUANTUM;
        }
        passed
    }

    fn holds(&mut self, frames: usize) -> bool {
        let listening = self.listening.as_deref_mut();
        self.capture
            .as_mut()
            .is_some_and(|capture| capture.holds(frames, listening))
    }

    pub(crate) fn pass(&mut self, frames: usize) {
        let mut left = frames;
        while left > 0 {
            if self.played == QUANTUM {
                self.next_quantum();
            }
            let count = (QUANTUM - self.played).min(left);
            self.played += count;
            left -= count;
        }
    }

    fn mix_monitors(&mut self, frames: &mut [f32]) {
        let reverb = self.monitor_reverb;
        if let Some(mut leaving) = self.leaving.take() {
            let faded = panic::catch_unwind(AssertUnwindSafe(|| leaving.mix(frames, 0.0, reverb)));
            if faded.is_err() {
                leaving.fail();
            }
            self.give_back(Returned::Monitor(Some(leaving)));
        }
        #[cfg(feature = "measure")]
        let loudness = if self.failed { 0.0 } else { self.gain };
        #[cfg(not(feature = "measure"))]
        let loudness = if self.failed { 0.0 } else { 1.0 };
        let level = self.monitor_level * loudness;
        let takes = self.player.records();
        let Some(monitor) = &mut self.monitor else {
            return;
        };
        let mixed = panic::catch_unwind(AssertUnwindSafe(|| {
            monitor.follow_take(takes);
            monitor.play_probe(frames, loudness);
            monitor.mix(frames, level, reverb);
        }));
        if mixed.is_err() {
            monitor.fail();
            let spent = self.monitor.take();
            self.give_back(Returned::Monitor(spent));
        }
    }

    fn replace_monitor(&mut self, monitor: Option<Box<Monitor>>) -> Returned {
        let left = mem::replace(&mut self.monitor, monitor);
        Returned::Monitor(mem::replace(&mut self.leaving, left))
    }

    fn work(&mut self) {
        if self.failed {
            return;
        }
        let queued = Queued {
            frames: QUANTUM - self.played,
            most: QUANTUM,
        };
        let worked = panic::catch_unwind(AssertUnwindSafe(|| self.player.work(queued)));
        if worked.is_err() {
            self.fail();
        }
    }

    #[cfg(feature = "measure")]
    fn deliver(&self, target: &mut [f32], from: usize) {
        for (sample, value) in target.iter_mut().zip(&self.quantum[from..]) {
            *sample = value * self.gain;
        }
    }

    #[cfg(not(feature = "measure"))]
    fn deliver(&self, target: &mut [f32], from: usize) {
        target.copy_from_slice(&self.quantum[from..from + target.len()]);
    }

    fn next_quantum(&mut self) {
        let at = self.frame;
        self.frame += QUANTUM_FRAMES;
        self.played = 0;
        if self.failed {
            self.quantum.fill(0.0);
            self.recover();
            return;
        }
        let rendered = panic::catch_unwind(AssertUnwindSafe(|| self.render(at)));
        if rendered.is_err() || self.broken {
            self.fail();
        }
    }

    fn render(&mut self, at: f64) {
        self.apply_changes(at);
        #[cfg(feature = "measure")]
        if mem::take(&mut self.fault) {
            inject_fault();
        }
        let gain = self.input_gain;
        let records = self.player.records();
        let busy =
            records || self.player.playing() || self.listening.is_some() || self.monitor.is_some();
        self.queues.busy.store(busy, Ordering::Relaxed);
        if let Some(listener) = self.listening.as_deref_mut()
            && listener.keeps_played()
        {
            listener.keep_played(self.player.played_beside(at, QUANTUM));
        }
        let listening = self.listening.as_deref_mut();
        let heard = if let Some(capture) = &mut self.capture {
            if !records {
                capture.keep_place(false);
            }
            capture.hear(at, gain, listening)
        } else {
            if let Some(listener) = listening {
                listener.hear(at, None, None);
            }
            Input::missing(QUANTUM)
        };
        let roll = self.player.begin_quantum(at, QUANTUM, Some(heard));
        self.post();
        match roll {
            Some(rolled) => {
                self.player.end_quantum(rolled);
                interleave(self.player.output(), &mut self.quantum);
                self.post();
            }
            None => self.quantum.fill(0.0),
        }
        if let Some(clicks) = &mut self.listening {
            clicks.play(at, &mut self.quantum);
        }
    }

    fn apply_changes(&mut self, at: f64) {
        let mut commands = 0;
        for _ in 0..CHANGES_PER_QUANTUM {
            let Ok(next) = self.queues.changes.peek() else {
                return;
            };
            let command = matches!(next, Change::Command(_));
            if command && commands == COMMANDS_PER_QUANTUM {
                return;
            }
            commands += usize::from(command);
            let Ok(change) = self.queues.changes.pop() else {
                return;
            };
            if let Some(item) = self.apply_change(at, change) {
                self.give_back(item);
            }
        }
    }

    fn apply_change(&mut self, at: f64, change: Change) -> Option<Returned> {
        let renderer = self.player.renderer();
        let back = match change {
            Change::Command(command) => {
                if let Command::Transport(Transport::StartRecording { .. }) = command
                    && let Some(capture) = &mut self.capture
                {
                    capture.start_take();
                }
                self.player.apply(at, command);
                return None;
            }
            Change::Track { track, layout } => {
                match renderer.mixer().install_track(track, layout) {
                    Ok(replaced) => Returned::Track {
                        track,
                        layout: replaced,
                        fate: Fate::Taken,
                    },
                    Err(refused) => Returned::Track {
                        track,
                        layout: refused,
                        fate: Fate::Refused,
                    },
                }
            }
            Change::Takes(laid) => Returned::Takes(renderer.install_takes(laid)),
            Change::Room(room) => Returned::Room(renderer.mixer().grow(room)),
            Change::Page { shape, samples } => match renderer.mixer().put_page(shape, samples) {
                Ok(replaced) => Returned::Page {
                    shape,
                    samples: replaced,
                    fate: Fate::Taken,
                },
                Err(refused) => Returned::Page {
                    shape,
                    samples: refused,
                    fate: Fate::Refused,
                },
            },
            Change::DropPage { track, index } => {
                let mixer = renderer.mixer();
                if mixer.page_frames(track, index).is_some() {
                    self.broken |= mixer.drop_page(track, index).is_err();
                }
                return None;
            }
            Change::Beats(beats) => Returned::Beats(self.player.metronome().install_beats(beats)),
            Change::Metronome { enabled, volume } => {
                self.player.set_metronome(enabled, volume);
                return None;
            }
            Change::Capture(capture) => Returned::Capture(mem::replace(&mut self.capture, capture)),
            Change::Listening(listening) => {
                Returned::Listening(mem::replace(&mut self.listening, listening))
            }
            Change::InputGain(gain) => {
                self.input_gain = gain;
                return None;
            }
            Change::SystemVolume {
                at: turned_at,
                gain,
            } => {
                self.player.turn_system_volume(turned_at, gain);
                return None;
            }
            Change::Monitor(monitor) => self.replace_monitor(monitor),
            Change::MonitorLevel(level) => {
                self.monitor_level = level;
                return None;
            }
            Change::MonitorReverb(choice) => {
                self.monitor_reverb = choice;
                return None;
            }
            #[cfg(feature = "measure")]
            Change::Gain(gain) => {
                self.gain = gain;
                return None;
            }
            #[cfg(feature = "measure")]
            Change::Fault => {
                self.fault = true;
                return None;
            }
            Change::Restart(player) => {
                self.post();
                Returned::Player(self.replace_player(player))
            }
        };
        Some(back)
    }

    fn recover(&mut self) {
        for _ in 0..CHANGES_PER_QUANTUM {
            let Ok(change) = self.queues.changes.pop() else {
                return;
            };
            let back = match change {
                Change::Restart(player) => {
                    self.revive(player);
                    return;
                }
                Change::Track { track, layout } => Some(Returned::Track {
                    track,
                    layout,
                    fate: Fate::Failed,
                }),
                Change::Takes(laid) => Some(Returned::Takes(laid)),
                Change::Room(room) => Some(Returned::Room(room)),
                Change::Page { shape, samples } => Some(Returned::Page {
                    shape,
                    samples,
                    fate: Fate::Failed,
                }),
                Change::Beats(beats) => Some(Returned::Beats(beats)),
                Change::Capture(capture) => {
                    Some(Returned::Capture(mem::replace(&mut self.capture, capture)))
                }
                Change::Listening(listening) => Some(Returned::Listening(mem::replace(
                    &mut self.listening,
                    listening,
                ))),
                Change::InputGain(gain) => {
                    self.input_gain = gain;
                    None
                }
                Change::Monitor(monitor) => Some(self.replace_monitor(monitor)),
                Change::MonitorLevel(level) => {
                    self.monitor_level = level;
                    None
                }
                Change::MonitorReverb(choice) => {
                    self.monitor_reverb = choice;
                    None
                }
                #[cfg(feature = "measure")]
                Change::Gain(gain) => {
                    self.gain = gain;
                    None
                }
                #[cfg(feature = "measure")]
                Change::Fault => None,
                Change::Command(_)
                | Change::DropPage { .. }
                | Change::Metronome { .. }
                | Change::SystemVolume { .. } => None,
            };
            if let Some(item) = back {
                self.give_back(item);
            }
        }
    }

    fn revive(&mut self, player: Box<Player>) {
        self.failed = false;
        self.broken = false;
        self.held.clear();
        #[cfg(feature = "measure")]
        {
            self.fault = false;
        }
        let replaced = self.replace_player(player);
        self.give_back(Returned::Player(replaced));
    }

    fn replace_player(&mut self, player: Box<Player>) -> Box<Player> {
        let lost = self.player.lost();
        let replaced = mem::replace(&mut self.player, player);
        if lost {
            self.player.lose_output();
        }
        replaced
    }

    fn give_back(&mut self, item: Returned) {
        if self.queues.returned.push(item).is_err() {
            self.broken = true;
        }
    }

    fn post(&mut self) {
        let Self {
            player,
            queues,
            event,
            held,
            broken,
            ..
        } = self;
        if !held.is_empty() && queues.words.push_entire_slice(held).is_ok() {
            held.clear();
        }
        let mut posting = Posting {
            words: &mut queues.words,
            held,
            shared: &queues.shared,
            broken,
        };
        player.drain_events(|posted, samples| {
            event.clear();
            words::event(event, posted, samples);
            match posted {
                Event::Playhead { line, .. } if line.rate.abs() > 0.0 => posting.line(event),
                _ => posting.kept(event),
            }
        });
    }

    fn fail(&mut self) {
        self.failed = true;
        self.quantum.fill(0.0);
        let shared = &self.queues.shared;
        if !self.held.is_empty() && self.queues.words.push_entire_slice(&self.held).is_err() {
            let lost = u64::try_from(self.held.len()).unwrap_or(u64::MAX);
            shared.lost_words.fetch_add(lost, Ordering::Relaxed);
        }
        self.held.clear();
        shared.failures.fetch_add(1, Ordering::Release);
    }
}

#[cfg(feature = "measure")]
#[expect(
    clippy::panic,
    reason = "the measure build injects a fault into the audio thread, as the browser engine's worklet throws one"
)]
fn raise_fault() {
    panic!("a fault injected into the native engine's audio thread");
}

#[cfg(feature = "measure")]
fn inject_fault() {
    assert_no_alloc::permit_alloc(raise_fault);
}
