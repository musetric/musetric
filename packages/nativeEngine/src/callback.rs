use std::{
    mem,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc,
        atomic::{AtomicU32, AtomicU64, Ordering},
    },
};

use musetric_dsp::{
    player::{CHUNK_FRAMES, Event, Player, words},
    render::{CHANNELS, QUANTUM},
};
use rtrb::{Consumer, Producer};

use crate::change::{Change, Returned};

const QUANTUM_SAMPLES: usize = CHANNELS * QUANTUM;
const EVENT_WORDS: usize = 2 * CHUNK_FRAMES;
pub(crate) const CHANGES_PER_QUANTUM: usize = 8;
pub(crate) const KEPT_WORDS: usize = 1 << 15;
const HELD_WORDS: usize = 1 << 15;

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

#[derive(Default)]
pub(crate) struct Shared {
    pub(crate) failures: AtomicU32,
    pub(crate) dropped_lines: AtomicU64,
}

pub(crate) struct Queues {
    pub(crate) changes: Consumer<Change>,
    pub(crate) returned: Producer<Returned>,
    pub(crate) words: Producer<f64>,
    pub(crate) shared: Arc<Shared>,
}

pub struct Callback {
    player: Box<Player>,
    queues: Queues,
    event: Vec<f64>,
    held: Vec<f64>,
    quantum: [f32; QUANTUM_SAMPLES],
    played: usize,
    frame: f64,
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
            queues,
            event: Vec::with_capacity(EVENT_WORDS),
            held: Vec::with_capacity(HELD_WORDS),
            quantum: [0.0; QUANTUM_SAMPLES],
            played: QUANTUM,
            frame: 0.0,
            gain: 1.0,
            #[cfg(feature = "measure")]
            fault: false,
            broken: false,
            failed: false,
        }
    }

    pub fn fill(&mut self, output: &mut [f32]) {
        let whole = output.len() - output.len() % CHANNELS;
        let (frames, rest) = output.split_at_mut(whole);
        rest.fill(0.0);
        let mut at = 0;
        while at < frames.len() {
            if self.played == QUANTUM {
                self.next_quantum();
            }
            let gain = self.gain;
            let from = self.played * CHANNELS;
            let count = (QUANTUM_SAMPLES - from).min(frames.len() - at);
            for (sample, value) in frames[at..at + count]
                .iter_mut()
                .zip(&self.quantum[from..from + count])
            {
                *sample = value * gain;
            }
            at += count;
            self.played += count / CHANNELS;
        }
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
        let roll = self.player.begin_quantum(at, QUANTUM, None);
        self.post();
        match roll {
            Some(rolled) => {
                self.player.end_quantum(rolled);
                interleave(self.player.output(), &mut self.quantum);
                self.post();
            }
            None => self.quantum.fill(0.0),
        }
    }

    fn apply_changes(&mut self, at: f64) {
        for _ in 0..CHANGES_PER_QUANTUM {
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
                self.player.apply(at, command);
                return None;
            }
            Change::Track { track, layout } => {
                match renderer.mixer().install_track(track, layout) {
                    Ok(replaced) => Returned::Track {
                        track,
                        layout: replaced,
                        refused: false,
                    },
                    Err(refused) => Returned::Track {
                        track,
                        layout: refused,
                        refused: true,
                    },
                }
            }
            Change::Takes(laid) => Returned::Takes(renderer.install_takes(laid)),
            Change::Room(room) => Returned::Room(renderer.mixer().grow(room)),
            Change::Page { shape, samples } => match renderer.mixer().put_page(shape, samples) {
                Ok(replaced) => Returned::Page {
                    shape,
                    samples: replaced,
                    refused: false,
                },
                Err(refused) => Returned::Page {
                    shape,
                    samples: refused,
                    refused: true,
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
            Change::Restart(player) => Returned::Player(mem::replace(&mut self.player, player)),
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
                    refused: true,
                }),
                Change::Takes(laid) => Some(Returned::Takes(laid)),
                Change::Room(room) => Some(Returned::Room(room)),
                Change::Page { shape, samples } => Some(Returned::Page {
                    shape,
                    samples,
                    refused: true,
                }),
                Change::Beats(beats) => Some(Returned::Beats(beats)),
                #[cfg(feature = "measure")]
                Change::Gain(gain) => {
                    self.gain = gain;
                    None
                }
                #[cfg(feature = "measure")]
                Change::Fault => None,
                Change::Command(_) | Change::DropPage { .. } | Change::Metronome { .. } => None,
            };
            if let Some(item) = back {
                self.give_back(item);
            }
        }
    }

    fn revive(&mut self, player: Box<Player>) {
        self.failed = false;
        self.broken = false;
        #[cfg(feature = "measure")]
        {
            self.fault = false;
        }
        let replaced = mem::replace(&mut self.player, player);
        self.give_back(Returned::Player(replaced));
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
            if matches!(posted, Event::Playhead(_)) {
                posting.line(event);
            } else {
                posting.kept(event);
            }
        });
    }

    fn fail(&mut self) {
        self.failed = true;
        self.quantum.fill(0.0);
        self.queues.shared.failures.fetch_add(1, Ordering::Release);
    }
}

#[cfg(feature = "measure")]
#[expect(
    clippy::panic,
    reason = "the measure build injects a fault into the audio thread, as the browser engine's worklet throws one"
)]
fn inject_fault() {
    panic!("a fault injected into the native engine's audio thread");
}
