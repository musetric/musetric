use std::{mem, slice};

use super::{
    Event,
    event::{ChunkPlace, Outbox},
    range::Loop,
    turns::{Turn, Turns},
};
use crate::{render::js_round, seam::Seam};

pub const CHUNK_FRAMES: usize = 256;
pub const INPUT_CHANNELS: usize = 2;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PassState {
    Waiting,
    Writing,
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub playing: bool,
    pub frame: f64,
    pub pending_output: f64,
    pub tempo: f64,
    pub loop_span: Option<Loop>,
    pub input_latency: f64,
}

#[derive(Clone, Copy)]
enum Heard<'input> {
    Mono(&'input [f32]),
    Stereo(&'input [f32], &'input [f32]),
    Missing(usize),
}

#[derive(Clone, Copy)]
pub struct Input<'input>(Heard<'input>);

impl<'input> Input<'input> {
    #[must_use]
    pub const fn mono(left: &'input [f32]) -> Self {
        Self(Heard::Mono(left))
    }

    #[must_use]
    pub const fn stereo(left: &'input [f32], right: &'input [f32]) -> Option<Self> {
        if left.len() != right.len() {
            return None;
        }
        Some(Self(Heard::Stereo(left, right)))
    }

    #[must_use]
    pub const fn missing(frames: usize) -> Self {
        Self(Heard::Missing(frames))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Arm {
    pub take: f64,
    pub frame: f64,
    pub pass: bool,
}

struct Pass {
    from: f64,
    to: f64,
    shift: f64,
}

#[derive(Clone, Copy, Default)]
struct Run {
    start_frame: f64,
    lead_in: f64,
    end_offset: f64,
    shift: f64,
}

pub(super) struct Recording {
    chunk: [f32; CHUNK_FRAMES],
    offset: usize,
    run: Run,
    write_offset: f64,
    chunk_offset: f64,
    sequence: f64,
    active: bool,
    turns: Turns<Run>,
    seam: Seam,
    joins: bool,
    pass: bool,
    pass_state: PassState,
    drain_left: Option<f64>,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a captured sample is an f32, which the clamped mean of two rounds to"
)]
const fn to_sample(value: f64) -> f32 {
    value as f32
}

pub(super) fn round_trip(input_latency: f64, pending_output: f64) -> f64 {
    input_latency.floor() + pending_output.ceil()
}

fn find_pass(loop_span: Option<Loop>, frame: f64) -> Option<Pass> {
    let span = loop_span?;
    let length = span.to - span.from;
    if length <= 0.0 {
        return None;
    }
    let mut turns = ((frame - span.from) / length).ceil().max(0.0);
    if span.from + turns * length < frame {
        turns += 1.0;
    }
    if turns > 0.0 && span.from + (turns - 1.0) * length >= frame {
        turns -= 1.0;
    }
    let shift = turns * length;
    Some(Pass {
        from: span.from + shift,
        to: span.to + shift,
        shift,
    })
}

impl Recording {
    pub(super) fn new() -> Self {
        Self {
            chunk: [0.0; CHUNK_FRAMES],
            offset: 0,
            run: Run::default(),
            write_offset: 0.0,
            chunk_offset: 0.0,
            sequence: 0.0,
            active: false,
            turns: Turns::new(),
            seam: Seam::default(),
            joins: false,
            pass: false,
            pass_state: PassState::Waiting,
            drain_left: None,
        }
    }

    pub(super) const fn active(&self) -> bool {
        self.active
    }

    pub(super) const fn rolls(&self) -> bool {
        self.turns.rolls()
    }

    pub(super) fn follow(&mut self, rolls: bool, latency: f64) {
        if self.turns.roll(rolls) && self.active {
            self.turns.follow(latency);
        }
    }

    fn begin(&mut self, frame: f64, placement: &Placement) {
        let run = self.plan(frame, placement);
        let latency = round_trip(placement.input_latency, placement.pending_output);
        self.turns.begin(latency, run);
    }

    fn plan(&self, frame: f64, placement: &Placement) -> Run {
        let Placement {
            tempo,
            pending_output,
            ..
        } = *placement;
        let target = if self.pass {
            find_pass(placement.loop_span, frame)
        } else {
            None
        };
        let lead_in = target
            .as_ref()
            .map_or(0.0, |found| ((found.from - frame) / tempo).ceil().max(0.0));
        let silent = pending_output.ceil() - pending_output + lead_in;
        let start_frame = js_round(frame + silent * tempo);
        Run {
            start_frame,
            lead_in,
            end_offset: target.as_ref().map_or(f64::INFINITY, |found| {
                ((found.to - start_frame) / tempo).floor().max(0.0)
            }),
            shift: target.as_ref().map_or(0.0, |found| found.shift),
        }
    }

    fn turn(&mut self, turn: Turn<Run>, outbox: &mut Outbox) {
        self.flush_chunk(outbox);
        self.joins = true;
        if let Turn::Go(Some(run)) = turn {
            self.run = run;
            self.write_offset = 0.0;
            self.chunk_offset = 0.0;
            self.seam.break_off();
        }
    }

    fn flush_chunk(&mut self, outbox: &mut Outbox) -> f64 {
        if self.offset == 0 {
            return self.sequence;
        }
        self.sequence += 1.0;
        if self.active {
            let place = ChunkPlace {
                sequence: self.sequence,
                start_frame: self.run.start_frame - self.run.shift,
                offset: self.chunk_offset,
            };
            outbox.push_chunk(place, &self.chunk[..self.offset]);
        }
        self.offset = 0;
        self.chunk_offset = self.write_offset;
        self.sequence
    }

    fn end_pass(&mut self, complete: bool, outbox: &mut Outbox) {
        if !self.pass || self.pass_state == PassState::Ended {
            return;
        }
        self.pass_state = PassState::Ended;
        self.flush_chunk(outbox);
        outbox.push(Event::RecordingPassEnded { complete });
    }

    fn enters_take(&mut self, outbox: &mut Outbox) -> bool {
        if !self.hears(outbox) {
            return false;
        }
        if self.run.lead_in > 0.0 {
            self.run.lead_in -= 1.0;
            return false;
        }
        if self.pass_state == PassState::Ended {
            return false;
        }
        if self.write_offset >= self.run.end_offset {
            self.end_pass(true, outbox);
            return false;
        }
        if self.pass && self.pass_state == PassState::Waiting {
            self.pass_state = PassState::Writing;
            outbox.push(Event::RecordingPassStarted);
        }
        true
    }

    fn skip_sample(&mut self, outbox: &mut Outbox) {
        if !self.enters_take(outbox) {
            return;
        }
        self.flush_chunk(outbox);
        self.seam.break_off();
        self.write_offset += 1.0;
        self.chunk_offset = self.write_offset;
    }

    fn hears(&mut self, outbox: &mut Outbox) -> bool {
        while let Some(turn) = self.turns.take() {
            self.turn(turn, outbox);
        }
        self.turns.hear()
    }

    fn push_sample(&mut self, sample: f64, outbox: &mut Outbox) {
        if !self.enters_take(outbox) {
            return;
        }
        let mut written = to_sample(sample.clamp(-1.0, 1.0));
        if mem::take(&mut self.joins) {
            self.seam.cross(slice::from_mut(&mut written));
        } else {
            self.seam.go_on(slice::from_mut(&mut written));
        }
        self.chunk[self.offset] = written.clamp(-1.0, 1.0);
        self.offset += 1;
        self.write_offset += 1.0;
        if self.offset == CHUNK_FRAMES {
            self.flush_chunk(outbox);
        }
    }

    fn write(&mut self, input: Option<Input<'_>>, outbox: &mut Outbox) {
        match input.map(|given| given.0) {
            Some(Heard::Mono(samples)) => {
                for value in samples {
                    self.push_sample(f64::from(*value), outbox);
                }
            }
            Some(Heard::Stereo(left, right)) => {
                for (value, paired) in left.iter().zip(right) {
                    self.push_sample(f64::midpoint(f64::from(*value), f64::from(*paired)), outbox);
                }
            }
            Some(Heard::Missing(frames)) => {
                for _ in 0..frames {
                    self.skip_sample(outbox);
                }
            }
            None => {}
        }
    }

    fn flush(&mut self, outbox: &mut Outbox) {
        let sequence = self.flush_chunk(outbox) + 1.0;
        self.sequence = sequence;
        let active = self.active;
        self.active = false;
        self.offset = 0;
        self.pass = false;
        self.drain_left = None;
        outbox.push(Event::RecordingFlushed { sequence, active });
    }

    fn count_drain(&mut self, frames: usize, outbox: &mut Outbox) {
        let Some(left) = self.drain_left else {
            return;
        };
        let remaining = left - frames_to_f64(frames);
        self.drain_left = Some(remaining);
        if remaining <= 0.0 {
            self.flush(outbox);
        }
    }

    pub(super) fn hear(&mut self, frames: usize, input: Option<Input<'_>>, outbox: &mut Outbox) {
        if !self.active {
            return;
        }
        self.write(input, outbox);
        self.count_drain(frames, outbox);
    }

    pub(super) fn start(&mut self, arm: Arm, placement: &Placement, outbox: &mut Outbox) {
        let Arm { take, frame, pass } = arm;
        if self.drain_left.is_some() {
            self.flush(outbox);
        }
        self.flush_chunk(outbox);
        self.active = true;
        outbox.push(Event::RecordingStarted { take });
        self.offset = 0;
        self.sequence = 0.0;
        self.turns.restart();
        self.pass = pass;
        self.pass_state = PassState::Waiting;
        let from = if placement.playing {
            placement.frame
        } else {
            frame
        };
        self.begin(from, placement);
    }

    pub(super) fn flush_after_drain(&mut self, input_latency: f64, outbox: &mut Outbox) {
        if !self.active {
            self.flush(outbox);
            return;
        }
        let left = *self.drain_left.get_or_insert(input_latency);
        if left <= 0.0 {
            self.flush(outbox);
        }
    }

    pub(super) fn seek(&mut self, frame: f64, placement: &Placement, outbox: &mut Outbox) {
        if self.drain_left.is_some() {
            return;
        }
        if self.pass {
            self.end_pass(false, outbox);
            return;
        }
        self.begin(frame, placement);
    }

    pub(super) fn go_on(&mut self, frame: f64, placement: &Placement, outbox: &mut Outbox) {
        if !self.turns.waits() {
            self.seek(frame, placement, outbox);
        }
    }
}
