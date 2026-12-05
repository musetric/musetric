use super::{
    Event,
    event::{ChunkPlace, Outbox},
    range::Loop,
};
use crate::render::js_round;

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

    const fn frames(&self) -> usize {
        match self.0 {
            Heard::Mono(samples) | Heard::Stereo(samples, _) => samples.len(),
            Heard::Missing(frames) => frames,
        }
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

pub(super) struct Recording {
    chunk: [f32; CHUNK_FRAMES],
    offset: usize,
    run_start_frame: f64,
    run_write_offset: f64,
    run_chunk_offset: f64,
    sequence: f64,
    active: bool,
    input_offset: f64,
    input_skip: f64,
    lead_in: f64,
    pass: bool,
    pass_shift: f64,
    pass_state: PassState,
    run_end_offset: f64,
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
    clippy::cast_sign_loss,
    reason = "the frames to skip are whole, as the latency of the input is, and lie between 0 and the frames of the input"
)]
const fn to_index(whole: f64) -> usize {
    whole as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a captured sample is an f32, which the clamped mean of two rounds to"
)]
const fn to_sample(value: f64) -> f32 {
    value as f32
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
    pub(super) const fn new() -> Self {
        Self {
            chunk: [0.0; CHUNK_FRAMES],
            offset: 0,
            run_start_frame: 0.0,
            run_write_offset: 0.0,
            run_chunk_offset: 0.0,
            sequence: 0.0,
            active: false,
            input_offset: 0.0,
            input_skip: 0.0,
            lead_in: 0.0,
            pass: false,
            pass_shift: 0.0,
            pass_state: PassState::Waiting,
            run_end_offset: f64::INFINITY,
            drain_left: None,
        }
    }

    pub(super) const fn active(&self) -> bool {
        self.active
    }

    pub(super) const fn reset_input(&mut self, input_latency: f64) {
        self.input_offset = 0.0;
        self.input_skip = input_latency;
    }

    fn start_run(&mut self, frame: f64, placement: &Placement) {
        let tempo = placement.tempo;
        let target = if self.pass {
            find_pass(placement.loop_span, frame)
        } else {
            None
        };
        let punch_in = target
            .as_ref()
            .map_or(0.0, |found| ((found.from - frame) / tempo).ceil().max(0.0));
        self.lead_in = placement.pending_output.ceil() + punch_in;
        self.run_start_frame = js_round(frame + (self.lead_in - placement.pending_output) * tempo);
        self.run_write_offset = 0.0;
        self.run_chunk_offset = 0.0;
        self.pass_shift = target.as_ref().map_or(0.0, |found| found.shift);
        self.run_end_offset = target.as_ref().map_or(f64::INFINITY, |found| {
            ((found.to - self.run_start_frame) / tempo).floor().max(0.0)
        });
    }

    fn flush_chunk(&mut self, outbox: &mut Outbox) -> f64 {
        if self.offset == 0 {
            return self.sequence;
        }
        self.sequence += 1.0;
        if self.active {
            let place = ChunkPlace {
                sequence: self.sequence,
                start_frame: self.run_start_frame - self.pass_shift,
                offset: self.run_chunk_offset,
            };
            outbox.push_chunk(place, &self.chunk[..self.offset]);
        }
        self.offset = 0;
        self.run_chunk_offset = self.run_write_offset;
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
        if self.lead_in > 0.0 {
            self.lead_in -= 1.0;
            return false;
        }
        if self.pass_state == PassState::Ended {
            return false;
        }
        if self.run_write_offset >= self.run_end_offset {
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
        self.run_write_offset += 1.0;
        self.run_chunk_offset = self.run_write_offset;
    }

    fn push_sample(&mut self, sample: f64, outbox: &mut Outbox) {
        if !self.enters_take(outbox) {
            return;
        }
        self.chunk[self.offset] = to_sample(sample.clamp(-1.0, 1.0));
        self.offset += 1;
        self.run_write_offset += 1.0;
        if self.offset == CHUNK_FRAMES {
            self.flush_chunk(outbox);
        }
    }

    fn write(&mut self, input: Option<Input<'_>>, outbox: &mut Outbox) {
        let Some(heard) = input else {
            return;
        };
        let frames = frames_to_f64(heard.frames());
        let skipped = to_index(frames.min((self.input_skip - self.input_offset).max(0.0)));
        self.input_offset += frames_to_f64(skipped);
        match heard.0 {
            Heard::Mono(samples) => {
                for value in &samples[skipped..] {
                    self.push_sample(f64::from(*value), outbox);
                }
            }
            Heard::Stereo(left, right) => {
                for (value, paired) in left[skipped..].iter().zip(&right[skipped..]) {
                    self.push_sample(f64::midpoint(f64::from(*value), f64::from(*paired)), outbox);
                }
            }
            Heard::Missing(missing) => {
                for _ in skipped..missing {
                    self.skip_sample(outbox);
                }
            }
        }
    }

    fn flush(&mut self, outbox: &mut Outbox) {
        let sequence = self.flush_chunk(outbox) + 1.0;
        self.sequence = sequence;
        let active = self.active;
        self.active = false;
        self.offset = 0;
        self.input_offset = 0.0;
        self.pass = false;
        self.pass_shift = 0.0;
        self.run_end_offset = f64::INFINITY;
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

    pub(super) fn write_input(
        &mut self,
        frames: usize,
        input: Option<Input<'_>>,
        outbox: &mut Outbox,
    ) {
        if !self.active {
            return;
        }
        self.write(input, outbox);
        self.count_drain(frames, outbox);
    }

    pub(super) fn drain_input(
        &mut self,
        frames: usize,
        input: Option<Input<'_>>,
        outbox: &mut Outbox,
    ) {
        if self.drain_left.is_none() {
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
        self.reset_input(placement.input_latency);
        self.pass = pass;
        self.pass_state = PassState::Waiting;
        let from = if placement.playing {
            placement.frame
        } else {
            frame
        };
        self.start_run(from, placement);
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
            self.flush(outbox);
            return;
        }
        if self.pass {
            self.end_pass(false, outbox);
            return;
        }
        self.flush_chunk(outbox);
        self.reset_input(placement.input_latency);
        self.start_run(frame, placement);
    }
}
