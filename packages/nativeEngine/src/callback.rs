use std::{
    mem,
    panic::{self, AssertUnwindSafe},
    sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    },
};

use musetric_dsp::{
    player::{CHUNK_FRAMES, Command, Player, words},
    render::{CHANNELS, QUANTUM},
};
use rtrb::{Consumer, Producer};

use crate::change::{Change, Returned};

const QUANTUM_SAMPLES: usize = CHANNELS * QUANTUM;
const EVENT_WORDS: usize = 2 * CHUNK_FRAMES;

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

#[derive(Default)]
pub(crate) struct Shared {
    pub(crate) failures: AtomicU32,
}

pub(crate) struct Queues {
    pub(crate) commands: Consumer<Command>,
    pub(crate) changes: Consumer<Change>,
    pub(crate) returned: Producer<Returned>,
    pub(crate) words: Producer<f64>,
    pub(crate) shared: Arc<Shared>,
}

pub struct Callback {
    player: Box<Player>,
    queues: Queues,
    event: Vec<f64>,
    quantum: [f32; QUANTUM_SAMPLES],
    played: usize,
    frame: f64,
    gain: f32,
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

impl Callback {
    pub(crate) fn new(player: Box<Player>, queues: Queues) -> Self {
        Self {
            player,
            queues,
            event: Vec::with_capacity(EVENT_WORDS),
            quantum: [0.0; QUANTUM_SAMPLES],
            played: QUANTUM,
            frame: 0.0,
            gain: 1.0,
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
            let from = self.played * CHANNELS;
            let count = (QUANTUM_SAMPLES - from).min(frames.len() - at);
            for (sample, value) in frames[at..at + count]
                .iter_mut()
                .zip(&self.quantum[from..from + count])
            {
                *sample = value * self.gain;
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
        while let Ok(command) = self.queues.commands.pop() {
            self.player.apply(at, command);
        }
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
        while let Ok(change) = self.queues.changes.pop() {
            let back = self.apply_change(at, change);
            if let Some(item) = back {
                self.give_back(item);
            }
        }
    }

    fn apply_change(&mut self, at: f64, change: Change) -> Option<Returned> {
        let renderer = self.player.renderer();
        match change {
            Change::Command(command) => self.player.apply(at, command),
            Change::Track { track, layout } => {
                let installed = renderer.mixer().install_track(track, layout);
                self.broken |= installed.is_err();
                return Some(Returned::Track(installed.unwrap_or_else(|refused| refused)));
            }
            Change::Takes(laid) => return Some(Returned::Takes(renderer.install_takes(laid))),
            Change::Room(room) => return Some(Returned::Room(renderer.mixer().grow(room))),
            Change::Page { shape, samples } => {
                let returned = match renderer.mixer().put_page(shape, samples) {
                    Ok(replaced) => Returned::Page {
                        samples: replaced,
                        refused: false,
                    },
                    Err(refused) => Returned::Page {
                        samples: refused,
                        refused: true,
                    },
                };
                return Some(returned);
            }
            Change::DropPage { track, index } => {
                let mixer = renderer.mixer();
                if mixer.page_frames(track, index).is_some() {
                    self.broken |= mixer.drop_page(track, index).is_err();
                }
            }
            Change::Beats(beats) => {
                return Some(Returned::Beats(
                    self.player.metronome().install_beats(beats),
                ));
            }
            Change::Metronome { enabled, volume } => self.player.set_metronome(enabled, volume),
            Change::Gain(gain) => self.gain = gain,
            Change::Fault => self.fault = true,
            Change::Restart(player) => {
                return Some(Returned::Player(mem::replace(&mut self.player, player)));
            }
        }
        None
    }

    fn recover(&mut self) {
        while self.queues.commands.pop().is_ok() {}
        while let Ok(change) = self.queues.changes.pop() {
            let back = match change {
                Change::Restart(player) => {
                    self.failed = false;
                    self.broken = false;
                    self.fault = false;
                    let replaced = mem::replace(&mut self.player, player);
                    self.give_back(Returned::Player(replaced));
                    return;
                }
                Change::Track { layout, .. } => Some(Returned::Track(layout)),
                Change::Takes(laid) => Some(Returned::Takes(laid)),
                Change::Room(room) => Some(Returned::Room(room)),
                Change::Page { samples, .. } => Some(Returned::Page {
                    samples,
                    refused: true,
                }),
                Change::Beats(beats) => Some(Returned::Beats(beats)),
                Change::Gain(gain) => {
                    self.gain = gain;
                    None
                }
                Change::Command(_)
                | Change::DropPage { .. }
                | Change::Metronome { .. }
                | Change::Fault => None,
            };
            if let Some(item) = back {
                self.give_back(item);
            }
        }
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
            broken,
            ..
        } = self;
        player.drain_events(|posted, samples| {
            event.clear();
            words::event(event, posted, samples);
            *broken |= queues.words.push_entire_slice(event).is_err();
        });
    }

    fn fail(&mut self) {
        self.failed = true;
        self.quantum.fill(0.0);
        self.queues.shared.failures.fetch_add(1, Ordering::Release);
    }
}

#[expect(
    clippy::panic,
    reason = "the measure build injects a fault into the audio thread, as the browser engine's worklet throws one"
)]
fn inject_fault() {
    panic!("a fault injected into the native engine's audio thread");
}
