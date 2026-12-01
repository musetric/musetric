mod command;
mod cut_fade;
mod event;
mod glide;
mod metronome;
mod motion;
mod playhead;
mod range;
mod timeline;
mod transport;

use std::collections::VecDeque;

pub use command::{Command, Latency, Transport};
pub use cut_fade::CutFade;
pub use event::{Ack, Event, RecordingView};
pub use metronome::{Metronome, Span};
pub use motion::Motion;
pub use playhead::{PlayheadLine, Shape};
pub use range::{Loop, PlayRange};

use crate::render::{CHANNELS, QUANTUM, Quantum, Renderer};
use glide::{Glide, Step};
use playhead::Publisher;
use timeline::{Played, Reading, Timeline};

const QUEUE_RESERVE: usize = 64;
const OUTBOX_RESERVE: usize = 64;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Input {
    Drain,
    Write,
}

#[derive(Clone, Copy, Default)]
struct RecordingState {
    active: bool,
    draining: bool,
}

#[derive(Clone, Copy)]
enum Stage {
    Idle,
    Gliding { at: f64 },
    Holding { at: f64, frames: usize },
    Rolling { frame: f64, at: f64, frames: usize },
}

pub struct Player {
    renderer: Renderer,
    fade: CutFade,
    metronome: Metronome,
    output: Vec<f32>,
    timeline: Timeline,
    glide: Glide,
    publisher: Publisher,
    motion: Motion,
    queue: VecDeque<Transport>,
    outbox: Vec<Event>,
    range: Option<PlayRange>,
    frame_count: f64,
    output_offset: Option<f64>,
    revision: f64,
    command: f64,
    playing: bool,
    frozen: bool,
    mounted: bool,
    recording: RecordingState,
    input_latency: f64,
    output_latency: f64,
    last_output_frame: f64,
    window: Option<f64>,
    now: f64,
    stage: Stage,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a song frame is far below i64::MAX, and the renderer reads whole frames"
)]
const fn whole_frame(frame: f64) -> i64 {
    frame as i64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

fn take_frame(range: Option<&PlayRange>, frame: f64, recording: bool) -> Option<f64> {
    let song = range::song_frame(range, frame);
    let past_end = range.is_some_and(|bounds| song >= bounds.end);
    (!recording && !past_end).then_some(song)
}

impl Player {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        Self {
            renderer: Renderer::new(sample_rate),
            fade: CutFade::new(),
            metronome: Metronome::new(sample_rate),
            output: Vec::with_capacity(CHANNELS * QUANTUM),
            timeline: Timeline::new(),
            glide: Glide::new(),
            publisher: Publisher::new(sample_rate),
            motion: Motion::Stopped,
            queue: VecDeque::with_capacity(QUEUE_RESERVE),
            outbox: Vec::with_capacity(OUTBOX_RESERVE),
            range: None,
            frame_count: 0.0,
            output_offset: None,
            revision: 0.0,
            command: 0.0,
            playing: false,
            frozen: false,
            mounted: false,
            recording: RecordingState::default(),
            input_latency: 0.0,
            output_latency: 0.0,
            last_output_frame: 0.0,
            window: None,
            now: 0.0,
            stage: Stage::Idle,
        }
    }

    pub const fn renderer(&mut self) -> &mut Renderer {
        &mut self.renderer
    }

    pub const fn metronome(&mut self) -> &mut Metronome {
        &mut self.metronome
    }

    pub fn set_metronome(&mut self, enabled: bool, volume: f64) {
        self.metronome.set(enabled, volume);
        self.metronome.seek(self.timeline.frame());
    }

    pub const fn set_recording(&mut self, active: bool, draining: bool) {
        self.recording = RecordingState { active, draining };
    }

    #[must_use]
    pub const fn input_latency(&self) -> f64 {
        self.input_latency
    }

    #[must_use]
    pub fn output(&self) -> &[f32] {
        &self.output
    }

    pub fn events(&mut self) -> std::vec::Drain<'_, Event> {
        self.outbox.drain(..)
    }

    pub fn apply(&mut self, at: f64, command: Command) {
        self.now = at;
        match command {
            Command::Transport(
                order @ (Transport::Play { .. }
                | Transport::SetRange { .. }
                | Transport::StartRecording { .. }
                | Transport::SetFrozen { frozen: false, .. }),
            ) => self.after(order),
            Command::Transport(
                order @ (Transport::Stop { .. }
                | Transport::Seek { .. }
                | Transport::SetFrozen { frozen: true, .. }),
            ) => self.cut(order),
            Command::SetLatency(latency) => self.apply_latency(latency),
            Command::SetOutputOffset(offset) => self.output_offset = Some(offset),
            Command::Mount { frame_count } => self.mount(frame_count),
            Command::Unmount => self.unmount(),
        }
    }

    pub fn begin_quantum(&mut self, at: f64, frames: usize) -> Input {
        self.now = at;
        self.settle();
        if !self.mounted || !self.playing {
            self.stage = Stage::Gliding { at };
            return Input::Drain;
        }
        self.last_output_frame = at;
        if self.frozen {
            self.stage = Stage::Holding { at, frames };
            return Input::Drain;
        }
        let frame = self.timeline.render_frame();
        self.request_window(frame, false);
        let ready = self.recording.active || self.renderer.ready(whole_frame(frame));
        if !ready && self.fade.silent() {
            self.move_to(Motion::Buffering);
            self.stage = Stage::Holding { at, frames };
            return Input::Drain;
        }
        self.move_to(Motion::Rolling);
        self.fade.rise(ready && self.queue.is_empty());
        self.stage = Stage::Rolling { frame, at, frames };
        Input::Write
    }

    pub fn end_quantum(&mut self) -> bool {
        match std::mem::replace(&mut self.stage, Stage::Idle) {
            Stage::Idle => false,
            Stage::Gliding { at } => {
                self.now = at;
                if let Some(step) = self.glide.advance(at) {
                    self.publish_glide(step, false);
                }
                false
            }
            Stage::Holding { at, frames } => {
                self.now = at;
                self.timeline.hold(at, frames, self.range.as_ref());
                self.publish_playing(at);
                false
            }
            Stage::Rolling { frame, at, frames } => {
                self.now = at;
                self.roll(frame, at, frames);
                true
            }
        }
    }

    fn roll(&mut self, frame: f64, at: f64, frames: usize) {
        let take = take_frame(self.range.as_ref(), frame, self.recording.active);
        let processed = self.render(frame, take, frames);
        let played = Played {
            output_frame: at,
            frames,
            processed,
        };
        self.timeline.advance(played, self.range.as_ref());
        let heard = self.timeline.frame();
        if let Some(bounds) = self
            .range
            .filter(|bounds| !bounds.cycle && heard >= bounds.end)
        {
            self.finish(bounds.span.from);
            return;
        }
        if heard >= self.frame_count {
            self.finish(0.0);
            return;
        }
        self.publish_playing(at);
    }

    fn render(&mut self, frame: f64, take_frame: Option<f64>, frames: usize) -> usize {
        self.output.resize(CHANNELS * frames, 0.0);
        let quantum = Quantum {
            frame: whole_frame(frame),
            take_frame,
        };
        let processed = self.renderer.render(quantum, &mut self.output);
        self.fade.apply(&mut self.output);
        let span = Span {
            from: frame,
            to: frame + frames_to_f64(processed),
            range: self.range,
        };
        self.metronome.process(&span, &mut self.output);
        processed
    }

    fn heard(&self) -> PlayheadLine {
        self.timeline.read(&Reading {
            revision: self.revision,
            output_offset: self.output_offset,
            frame_count: self.frame_count,
            range: self.range.as_ref(),
        })
    }

    fn publish_now(&mut self, line: PlayheadLine) {
        let published = self.publisher.now(line, self.now);
        self.outbox.push(Event::Playhead(published));
    }

    fn publish(&mut self, line: PlayheadLine) {
        if let Some(published) = self.publisher.next(line, self.now) {
            self.outbox.push(Event::Playhead(published));
        }
    }

    fn publish_held(&mut self) {
        self.publish_now(PlayheadLine::held(self.timeline.frame(), self.revision));
    }

    fn publish_heard(&mut self) {
        self.publish(self.heard());
    }

    fn publish_glide(&mut self, step: Step, playing: bool) {
        match step {
            Step::Moving(line) => self.publish(line),
            Step::Ended if playing => self.publish_heard(),
            Step::Ended => self.publish_held(),
        }
    }

    fn publish_playing(&mut self, at: f64) {
        match self.glide.advance(at) {
            Some(step) => self.publish_glide(step, true),
            None => self.publish_heard(),
        }
    }

    fn move_to(&mut self, motion: Motion) {
        if self.motion != motion {
            self.motion = motion;
            self.ack(false);
        }
    }

    fn ack(&mut self, ended: bool) {
        self.motion = self.motion.settle(self.playing, self.frozen, self.mounted);
        self.outbox.push(Event::Ack(Ack {
            command: self.command,
            playing: self.playing,
            motion: self.motion,
            frame: self.timeline.frame(),
            revision: self.revision,
            ended,
            glide: self.glide.active(),
        }));
    }

    fn view(&self) -> RecordingView {
        RecordingView {
            playing: self.playing,
            frame: self.timeline.frame(),
            pending_output: if self.playing {
                self.timeline.pending_output_frames()
            } else {
                self.output_latency
            },
            tempo: self.renderer.target().tempo,
            loop_span: self.range.as_ref().and_then(PlayRange::looped),
            input_latency: self.input_latency,
        }
    }

    fn request_window(&mut self, frame: f64, force: bool) {
        if !self.mounted {
            return;
        }
        if !force
            && self
                .window
                .is_some_and(|reported| (frame - reported).abs() < 12_000.0)
        {
            return;
        }
        self.window = Some(frame);
        self.outbox.push(Event::RequestWindow {
            frame,
            loop_span: self.range.as_ref().and_then(PlayRange::looped),
        });
    }
}
