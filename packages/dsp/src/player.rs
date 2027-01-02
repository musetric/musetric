mod command;
mod cut_fade;
mod event;
mod glide;
mod kinds;
mod metronome;
mod motion;
mod played;
mod playhead;
mod range;
mod recording;
mod timeline;
mod transport;
mod turns;
pub mod words;
mod writing;

use std::collections::VecDeque;

pub use command::{Command, Latency, Remote, Setting, Transport};
pub use cut_fade::CutFade;
pub use event::{Ack, Event, Tap};
pub use kinds::{PlayerCommandKind, PlayerEventKind, PlayerMotionKind};
pub use metronome::{Beats, Metronome, Span};
pub use motion::Motion;
pub use playhead::{PlayheadLine, Shape};
pub use range::{Loop, PlayRange};
pub use recording::{Arm, CHUNK_FRAMES, INPUT_CHANNELS, Input, Placement};

use crate::{
    limiter::OutputLimiter,
    render::{CHANNELS, QUANTUM, Quantum, Renderer},
    stretch::Queued,
};
use event::Outbox;
use glide::{Glide, Step};
use playhead::Publisher;
use recording::round_trip;
use timeline::{Played, Reading, Timeline};
use writing::{Hearing, Writing};

const QUEUE_RESERVE: usize = 64;

#[derive(Clone, Copy, Debug)]
pub struct Roll {
    frame: f64,
    at: f64,
    frames: usize,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Load {
    #[default]
    Idle,
    Plain,
    Stretched,
}

#[derive(Clone, Copy)]
struct Heard {
    revision: f64,
    span: Loop,
    frame: f64,
}

#[derive(Clone, Copy, Default)]
struct Held {
    frozen: bool,
    lost: bool,
}

impl Held {
    const fn any(self) -> bool {
        self.frozen || self.lost
    }
}

pub struct Player {
    renderer: Renderer,
    fade: CutFade,
    metronome: Metronome,
    limiter: OutputLimiter,
    output: Vec<f32>,
    timeline: Timeline,
    glide: Glide,
    publisher: Publisher,
    motion: Motion,
    queue: VecDeque<Transport>,
    outbox: Outbox,
    range: Option<PlayRange>,
    frame_count: f64,
    output_offset: Option<f64>,
    revision: f64,
    command: f64,
    pauses: f64,
    playing: bool,
    held: Held,
    own_place: bool,
    waiting: Option<Remote>,
    mounted: bool,
    recording: Writing,
    input_latency: f64,
    output_latency: f64,
    last_output_frame: f64,
    window: Option<f64>,
    heard_in_loop: Option<Heard>,
    now: f64,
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
            limiter: OutputLimiter::new(sample_rate),
            output: Vec::with_capacity(CHANNELS * QUANTUM),
            timeline: Timeline::new(),
            glide: Glide::new(),
            publisher: Publisher::new(sample_rate),
            motion: Motion::Stopped,
            queue: VecDeque::with_capacity(QUEUE_RESERVE),
            outbox: Outbox::new(),
            range: None,
            frame_count: 0.0,
            output_offset: None,
            revision: 0.0,
            command: 0.0,
            pauses: 0.0,
            playing: false,
            held: Held::default(),
            own_place: false,
            waiting: None,
            mounted: false,
            recording: Writing::new(sample_rate),
            input_latency: 0.0,
            output_latency: 0.0,
            last_output_frame: 0.0,
            window: None,
            heard_in_loop: None,
            now: 0.0,
        }
    }

    pub const fn renderer(&mut self) -> &mut Renderer {
        &mut self.renderer
    }

    pub const fn metronome(&mut self) -> &mut Metronome {
        &mut self.metronome
    }

    pub fn turn_system_volume(&mut self, at: Option<f64>, gain: f32) {
        self.recording.turn_volume(at.unwrap_or(self.now), gain);
    }

    pub fn set_metronome(&mut self, enabled: bool, volume: f64) {
        self.metronome.set(enabled, volume);
        self.metronome.seek(self.timeline.frame());
    }

    #[must_use]
    pub fn output(&self) -> &[f32] {
        &self.output
    }

    pub fn played_beside(&mut self, at: f64, frames: usize) -> [&[f32]; CHANNELS] {
        self.recording.played_beside(at, frames)
    }

    pub fn drain_events(&mut self, post: impl FnMut(&Event, &[f32])) {
        self.outbox.drain(post);
    }

    pub fn apply(&mut self, at: f64, command: Command) {
        self.now = at;
        match command {
            Command::Transport(order @ Transport::Remote(Remote::Toggle)) => {
                if self.playing {
                    self.recording.tap(self.input_latency);
                    self.cut(order);
                } else {
                    self.after(order);
                }
            }
            Command::Transport(
                order @ (Transport::Play { .. }
                | Transport::SetRange { .. }
                | Transport::StartRecording { .. }
                | Transport::FlushRecording
                | Transport::Set(_)
                | Transport::SetFrozen { frozen: false, .. }
                | Transport::Remote(Remote::Play)),
            ) => self.after(order),
            Command::Transport(
                order @ (Transport::Stop { .. } | Transport::Remote(Remote::Pause)),
            ) => {
                self.recording.tap(self.input_latency);
                self.cut(order);
            }
            Command::Transport(
                order @ (Transport::Remote(Remote::Seek { .. })
                | Transport::Seek { .. }
                | Transport::SetFrozen { frozen: true, .. }),
            ) => self.cut(order),
            Command::SetLatency(latency) => self.apply_latency(latency),
            Command::SetOutputOffset(offset) => self.output_offset = Some(offset),
            Command::Mount { frame_count } => self.mount(frame_count),
            Command::Unmount => self.unmount(),
            Command::MoveRun { run, shift } => {
                self.recording.move_run(run, shift);
            }
        }
    }

    fn rest(&mut self) {
        let frame = whole_frame(self.timeline.frame());
        if self.mounted && self.renderer.ready(frame) {
            self.renderer.rest(frame);
        }
    }

    #[must_use]
    pub fn begin_quantum(
        &mut self,
        at: f64,
        frames: usize,
        input: Option<Input<'_>>,
    ) -> Option<Roll> {
        self.now = at;
        self.settle();
        if !self.mounted || !self.playing {
            self.heard_in_loop = None;
            self.follow_recording(false);
            self.recording
                .hear(Hearing { at, frames }, input, &mut self.outbox);
            self.recording.keep_silence(at, frames);
            self.end_waiting();
            if let Some(step) = self.glide.advance(at) {
                self.publish_glide(step, false);
            }
            self.rest();
            return None;
        }
        self.last_output_frame = at;
        if self.held.any() {
            self.hold(at, frames, input);
            return None;
        }
        let frame = self.timeline.render_frame();
        self.request_window(frame, false);
        let ready = self.recording.active() || self.renderer.ready(whole_frame(frame));
        if !ready && self.fade.silent() {
            self.move_to(Motion::Buffering);
            self.hold(at, frames, input);
            return None;
        }
        self.move_to(Motion::Rolling);
        self.fade.rise(ready && self.queue.is_empty());
        self.follow_recording(true);
        self.recording
            .hear(Hearing { at, frames }, input, &mut self.outbox);
        Some(Roll { frame, at, frames })
    }

    pub fn end_quantum(&mut self, roll: Roll) {
        let Roll { frame, at, frames } = roll;
        self.roll(frame, at, frames);
    }

    #[must_use]
    pub const fn playing(&self) -> bool {
        self.playing
    }

    #[must_use]
    pub const fn lost(&self) -> bool {
        self.held.lost
    }

    #[must_use]
    pub const fn records(&self) -> bool {
        self.recording.active()
    }

    #[must_use]
    pub const fn closes_take(&self) -> bool {
        self.recording.drains()
    }

    pub fn close_recording(&mut self) -> usize {
        let kept = self.recording.close(&mut self.outbox);
        self.end_waiting();
        kept
    }

    pub fn stand_at(&mut self, output_frame: f64) {
        if self.playing {
            self.timeline
                .stand(output_frame, self.range.as_ref(), self.recording.active());
        }
    }

    pub const fn lose_output(&mut self) {
        self.held.lost = true;
        self.fade.mute();
    }

    pub fn lose_output_and_end_take(&mut self, stand: Option<f64>) {
        if self.playing && self.recording.active() {
            if let Some(frame) = stand {
                self.stand_at(frame);
            }
            self.recording.stop_at_loss(self.timeline.unheard_frames());
        }
        self.lose_output();
    }

    pub fn take_output(&mut self, later: f64) {
        self.held.lost = false;
        self.fade.mute();
        let total = self.input_latency + self.output_latency;
        self.output_latency = (self.output_latency + later).max(0.0);
        self.input_latency = (total - self.output_latency).max(0.0);
        self.timeline.set_output_latency(self.output_latency);
        if self.playing {
            self.timeline.begin(self.timeline.render_frame());
        }
    }

    #[must_use]
    pub fn load(&self) -> Load {
        if !self.playing {
            Load::Idle
        } else if self.renderer.stretches() {
            Load::Stretched
        } else {
            Load::Plain
        }
    }

    pub fn work(&mut self, queued: Queued) {
        if self.playing {
            self.renderer.work(queued);
        }
    }

    fn follow_recording(&mut self, rolls: bool) {
        let latency = round_trip(self.input_latency, self.output_latency);
        if rolls && !self.recording.rolls() {
            let placement = self.placement();
            self.recording.resume(placement.frame, &placement);
        }
        self.recording.follow(rolls, latency);
    }

    fn hold(&mut self, at: f64, frames: usize, input: Option<Input<'_>>) {
        self.follow_recording(false);
        self.recording
            .hear(Hearing { at, frames }, input, &mut self.outbox);
        self.recording.keep_silence(at, frames);
        self.timeline.hold(at, frames);
        if !self.held.lost || !self.recording.active() {
            self.timeline.refresh(self.range.as_ref());
        }
        self.publish_playing(at);
    }

    fn roll(&mut self, frame: f64, at: f64, frames: usize) {
        let take = take_frame(self.range.as_ref(), frame, self.recording.active());
        let processed = self.render(frame, take, frames);
        self.recording.keep_played(at, &self.output);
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
            self.end_playback(bounds.span.from);
            return;
        }
        if heard >= self.frame_count {
            self.end_playback(0.0);
            return;
        }
        self.watch_turn();
        self.publish_playing(at);
    }

    fn watch_turn(&mut self) {
        let line = self.heard();
        let heard = line.loop_span.map(|span| Heard {
            revision: line.revision,
            span,
            frame: line.frame,
        });
        let last = std::mem::replace(&mut self.heard_in_loop, heard);
        let (Some(before), Some(now)) = (last, heard) else {
            return;
        };
        let length = now.span.to - now.span.from;
        let turned = before.revision.to_bits() == now.revision.to_bits()
            && before.span == now.span
            && before.frame - now.frame > length / 2.0;
        if !turned {
            return;
        }
        let since = if line.rate > 0.0 {
            (now.frame - now.span.from) / line.rate
        } else {
            0.0
        };
        self.outbox.push(Event::LoopTurned {
            revision: now.revision,
            from: now.span.from,
            to: now.span.to,
            output_frame: line.output_frame - since,
        });
    }

    fn render(&mut self, frame: f64, take_frame: Option<f64>, frames: usize) -> usize {
        self.output.resize(CHANNELS * frames, 0.0);
        let quantum = Quantum {
            frame: whole_frame(frame),
            take_frame,
        };
        let processed = self.renderer.render(quantum, &mut self.output);
        let take_sounded = self.renderer.take_sounded();
        let span = Span {
            from: frame,
            to: frame + frames_to_f64(processed),
            range: self.range,
        };
        self.metronome.process(&span, &mut self.output);
        self.fade.apply(&mut self.output);
        self.limiter.apply(&mut self.output, take_sounded);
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
        self.tell(published);
    }

    fn tell(&mut self, line: PlayheadLine) {
        self.outbox.push(Event::Playhead {
            line,
            command: self.command,
        });
    }

    fn publish(&mut self, line: PlayheadLine) {
        if let Some(published) = self.publisher.next(line, self.now) {
            self.tell(published);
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
        self.motion = self
            .motion
            .settle(self.playing, self.held.frozen, self.mounted);
        self.outbox.push(Event::Ack(Ack {
            command: self.command,
            playing: self.playing,
            motion: self.motion,
            frame: self.timeline.frame(),
            revision: self.revision,
            ended,
            glide: self.glide.active(),
            pauses: self.pauses,
        }));
    }

    fn placement(&self) -> Placement {
        let (frame, pending_output) = if self.playing && self.recording.rolls() {
            (self.timeline.frame(), self.timeline.pending_output_frames())
        } else {
            (self.timeline.render_frame(), self.output_latency)
        };
        Placement {
            playing: self.playing,
            frame,
            pending_output,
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

#[cfg(test)]
mod tests {
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::{
        CHANNELS, Command, Event, Latency, Loop, PlayRange, Player, QUANTUM, Remote, Setting,
        Transport,
    };
    use crate::{
        page_mix::PageShape,
        render::{Piece, STEM_COUNT},
        stretch::{Queued, schedule::spent},
    };

    const SONG_FRAMES: usize = 96_000;
    const QUANTA: usize = 400;

    fn lay_silence(player: &mut Player, track: usize, channels: usize) {
        let mixer = player.renderer().mixer();
        mixer
            .set_track(track, 96_000, &[0])
            .expect("the track should be laid out");
        mixer
            .page_input(PageShape {
                track,
                index: 0,
                frames: SONG_FRAMES,
                channels,
            })
            .expect("the page should fit its slot")
            .fill(0.0);
    }

    fn open() -> Player {
        let mut player = Player::new(48_000);
        for stem in 0..STEM_COUNT {
            lay_silence(&mut player, stem, CHANNELS);
        }
        lay_silence(&mut player, STEM_COUNT, 1);
        let sung = Piece {
            song_start: 0.0,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: STEM_COUNT,
            frame_count: SONG_FRAMES,
        };
        player
            .renderer()
            .set_takes(vec![sung])
            .expect("the take should lie on a track of its own");
        player
    }

    #[test]
    fn keeps_the_revision_of_a_seek_by_the_system_when_a_take_starts() {
        let mut player = Player::new(48_000);
        let seek = Transport::Remote(Remote::Seek { frame: 4_800.0 });
        let take = Transport::StartRecording {
            take: 1.0,
            revision: 0.0,
            latency: Latency::new(0.0, 0.0).expect("no latency is a latency"),
            frame: 0.0,
            pass: false,
            played: false,
        };
        player.apply(
            0.0,
            Command::Mount {
                frame_count: 96_000.0,
            },
        );
        player.apply(0.0, Command::Transport(seek));
        let sought = player.revision.to_bits();
        player.apply(0.0, Command::Transport(take));
        assert_ne!(sought, 0.0_f64.to_bits());
        assert_eq!(player.revision.to_bits(), sought);
    }

    #[test]
    fn tells_each_turn_of_the_loop_at_the_output_frame_it_is_heard() {
        let mut player = open();
        let span = Loop {
            from: 0.0,
            to: 9_600.0,
        };
        let commands = [
            Command::Mount {
                frame_count: 96_000.0,
            },
            Command::Transport(Transport::SetRange {
                command: 1.0,
                range: PlayRange::new(span, true, None),
            }),
            Command::Transport(Transport::Play {
                pauses: 0.0,
                command: 2.0,
                revision: 1.0,
                latency: Latency::new(0.0, 0.0).expect("no latency is a latency"),
            }),
        ];
        for command in commands {
            player.apply(0.0, command);
        }
        let mut events = Vec::new();
        let mut at = 0.0;
        for _ in 0..QUANTA {
            if let Some(roll) = player.begin_quantum(at, QUANTUM, None) {
                player.end_quantum(roll);
            }
            player.work(Queued::default());
            player.drain_events(|event, _| events.push(*event));
            at += 128.0;
        }
        let turns: Vec<_> = events
            .into_iter()
            .filter(|event| matches!(event, Event::LoopTurned { .. }))
            .collect();
        let expected: Vec<_> = (1..=5)
            .map(|turn| Event::LoopTurned {
                revision: 1.0,
                from: 0.0,
                to: 9_600.0,
                output_frame: f64::from(turn) * 9_600.0,
            })
            .collect();
        assert_eq!(turns, expected);
    }

    #[test]
    fn spreads_the_work_of_the_stretch_over_the_quanta() {
        let mut player = open();
        let commands = [
            Command::Mount {
                frame_count: 96_000.0,
            },
            Command::Transport(Transport::Set(Setting::Tempo(0.75))),
            Command::Transport(Transport::Set(Setting::Transpose(3))),
            Command::Transport(Transport::Set(Setting::Voice {
                octave: 1,
                shifted: true,
            })),
            Command::Transport(Transport::Play {
                pauses: 0.0,
                command: 1.0,
                revision: 1.0,
                latency: Latency::new(0.0, 0.0).expect("no latency is a latency"),
            }),
        ];
        for command in commands {
            player.apply(0.0, command);
        }
        let mut spent = Vec::with_capacity(QUANTA);
        let mut at = 0.0;
        for _ in 0..QUANTA {
            let roll = player
                .begin_quantum(at, QUANTUM, None)
                .expect("the song should play");
            player.end_quantum(roll);
            player.work(Queued::default());
            spent.push(spent::take());
            at += 128.0;
        }
        let steady = &spent[QUANTA / 4..];
        let mean = steady.iter().sum::<usize>() / steady.len();
        let most = spent[1..].iter().copied().max().unwrap_or_default();
        assert!(mean > 0 && most < 3 * mean, "{most} against {mean}");
    }
}
