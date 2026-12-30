use std::{mem, slice};

use super::{
    Event,
    event::{ChunkPlace, Outbox, Tap},
    range::Loop,
    turns::{Turn, Turns},
};
use crate::{
    join::{self, FADE, TAIL_FRAMES},
    limiter::{LIMIT, Limiter},
    render::js_round,
    seam::Seam,
};

pub const CHUNK_FRAMES: usize = 256;
pub const INPUT_CHANNELS: usize = 2;
const KEPT_FRAMES: usize = CHUNK_FRAMES + FADE;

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

fn digital_silence(channel: &[f32]) -> bool {
    channel.iter().all(|sample| *sample == 0.0)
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
    pub fn stereo(left: &'input [f32], right: &'input [f32]) -> Option<Self> {
        if left.len() != right.len() {
            return None;
        }
        let heard = match (digital_silence(left), digital_silence(right)) {
            (false, true) => Heard::Mono(left),
            (true, false) => Heard::Mono(right),
            _ => Heard::Stereo(left, right),
        };
        Some(Self(heard))
    }

    #[must_use]
    pub const fn missing(frames: usize) -> Self {
        Self(Heard::Missing(frames))
    }

    pub(super) const fn frames(&self) -> usize {
        match self.0 {
            Heard::Mono(samples) | Heard::Stereo(samples, _) => samples.len(),
            Heard::Missing(frames) => frames,
        }
    }

    pub(super) const fn is_missing(&self) -> bool {
        matches!(self.0, Heard::Missing(_))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Arm {
    pub take: f64,
    pub frame: f64,
    pub pass: bool,
    pub played: bool,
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
    tempo: f64,
}

impl Run {
    fn place(&self, offset: f64) -> f64 {
        self.start_frame - self.shift + offset * self.tempo
    }
}

#[derive(Clone, Copy)]
struct Held {
    stop: f64,
    catching: bool,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Join {
    Held,
    Rolled,
}

impl Join {
    const fn frames(self) -> usize {
        match self {
            Self::Held => TAIL_FRAMES,
            Self::Rolled => FADE,
        }
    }
}

#[derive(Clone, Copy)]
struct Gather {
    run: Run,
    join: Join,
    ahead: f64,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Lane {
    Take,
    Played,
}

pub(super) struct Recording {
    lane: Lane,
    limiter: Limiter,
    kept: Vec<f32>,
    tail: Vec<f32>,
    head: Vec<f32>,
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
    held: Option<Held>,
    gather: Option<Gather>,
    rising: usize,
    ahead: f64,
    sent_runs: f64,
    sent_start: f64,
    chain_run: Option<f64>,
    moved: f64,
    tap_due: Option<f64>,
    tap: Option<Tap>,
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
    reason = "a captured sample is an f32, and so is the mean of two"
)]
const fn to_sample(value: f64) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a run lies within half a period of where it was sung"
)]
fn to_shift(frames: f64) -> isize {
    js_round(frames) as isize
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a shift lasts a few hundred frames"
)]
const fn shift_to_f64(shift: isize) -> f64 {
    shift as f64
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
    pub(super) fn new(sample_rate: u32) -> Self {
        Self::writing(sample_rate, Lane::Take)
    }

    pub(super) fn played(sample_rate: u32) -> Self {
        Self::writing(sample_rate, Lane::Played)
    }

    fn writing(sample_rate: u32, lane: Lane) -> Self {
        Self {
            lane,
            limiter: Limiter::new(sample_rate, LIMIT),
            kept: Vec::with_capacity(KEPT_FRAMES),
            tail: Vec::with_capacity(TAIL_FRAMES),
            head: Vec::with_capacity(TAIL_FRAMES),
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
            held: None,
            gather: None,
            rising: 0,
            ahead: 0.0,
            sent_runs: 0.0,
            sent_start: f64::NAN,
            chain_run: None,
            moved: 0.0,
            tap_due: None,
            tap: None,
        }
    }

    pub(super) const fn active(&self) -> bool {
        self.active
    }

    pub(super) const fn drains(&self) -> bool {
        self.drain_left.is_some()
    }

    pub(super) const fn rolls(&self) -> bool {
        self.turns.rolls()
    }

    pub(super) fn follow(&mut self, rolls: bool, latency: f64) {
        if self.turns.roll(rolls) && self.active {
            self.turns.follow(latency);
        }
    }

    pub(super) fn stop_after(&mut self, mut frames: f64) {
        if !self.active {
            return;
        }
        let remaining = frames_to_f64(self.kept.len()) + frames;
        if frames < 0.0
            && self.turns.rolls()
            && self.held.is_none()
            && self.gather.is_none()
            && !self.pass
            && remaining >= 0.0
            && (self.chunk_offset == 0.0 || remaining >= frames_to_f64(FADE))
        {
            while frames < 0.0 {
                self.kept.pop();
                self.write_offset -= 1.0;
                frames += 1.0;
            }
        }
        self.turns.stop_after(frames.max(0.0));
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
            tempo,
        }
    }

    fn turn(&mut self, turn: Turn<Run>, outbox: &mut Outbox) {
        self.settle(outbox);
        match turn {
            Turn::Hold => self.hold(),
            Turn::Go(None) => {
                self.forget_tail();
                self.joins = true;
            }
            Turn::Go(Some(run)) => self.go(run, outbox),
        }
    }

    fn hold(&mut self) {
        self.tail.clear();
        self.held = (self.write_offset > 0.0 && !self.pass).then(|| Held {
            stop: self.run.place(self.write_offset),
            catching: true,
        });
    }

    fn forget_tail(&mut self) {
        self.held = None;
        self.tail.clear();
    }

    fn go(&mut self, run: Run, outbox: &mut Outbox) {
        let held = self.held.take();
        if self.write_offset <= 0.0 || self.pass {
            self.tail.clear();
            self.close_run(outbox);
            self.begin_run(run);
            return;
        }
        self.gather = Some(match held {
            None => Gather {
                run,
                join: Join::Rolled,
                ahead: 0.0,
            },
            Some(Held { stop, .. }) if (run.place(0.0) + self.ahead - stop).abs() <= 1.0 => {
                let start_frame = js_round(stop);
                Gather {
                    run: Run { start_frame, ..run },
                    join: Join::Held,
                    ahead: start_frame - run.start_frame,
                }
            }
            Some(_) => {
                self.write_tail(outbox);
                self.tail.clear();
                self.move_on(run, outbox);
                return;
            }
        });
    }

    fn settle(&mut self, outbox: &mut Outbox) {
        let Some(Gather { run, join, ahead }) = self.gather.take() else {
            return;
        };
        match join {
            Join::Rolled => {
                self.write_head(outbox);
                self.move_on(run, outbox);
                self.write_head(outbox);
            }
            Join::Held if !self.head.is_empty() && !self.tail.is_empty() => {
                self.cross_into(run, ahead, outbox);
            }
            Join::Held => {
                self.write_tail(outbox);
                self.move_on(run, outbox);
                self.ahead = ahead;
                self.write_head(outbox);
            }
        }
        self.head.clear();
        self.tail.clear();
    }

    fn cross_into(&mut self, run: Run, ahead: f64, outbox: &mut Outbox) {
        self.emit_all(outbox);
        self.begin_run(run);
        self.rising = FADE;
        let tail = mem::take(&mut self.tail);
        let head = mem::take(&mut self.head);
        let wanted = -to_shift((ahead + self.moved) / run.tempo);
        let lag = join::find_lag(&tail, &head, wanted);
        self.ahead = ahead + shift_to_f64(lag.shift()) * run.tempo;
        for sample in join::blend(&tail, &head, lag) {
            self.write(sample, outbox);
        }
        self.tail = tail;
        self.head = head;
    }

    fn write_tail(&mut self, outbox: &mut Outbox) {
        for index in 0..self.tail.len().min(FADE) {
            let sample = self.tail[index];
            self.write(sample, outbox);
        }
    }

    fn write_head(&mut self, outbox: &mut Outbox) {
        for index in 0..self.head.len() {
            let sample = self.head[index];
            self.write(sample, outbox);
        }
    }

    fn move_on(&mut self, run: Run, outbox: &mut Outbox) {
        self.close_run(outbox);
        self.begin_run(run);
        self.rising = 0;
    }

    fn begin_run(&mut self, run: Run) {
        let ended = self.run.place(self.write_offset);
        let begins = run.place(0.0);
        if self.write_offset <= 0.0 || (begins - ended).abs() >= 1.0 {
            self.chain_run = None;
            self.moved = 0.0;
        }
        self.run = run;
        self.ahead = 0.0;
        self.write_offset = 0.0;
        self.chunk_offset = 0.0;
        self.seam.break_off();
    }

    fn close_run(&mut self, outbox: &mut Outbox) {
        let start = self.kept.len().saturating_sub(FADE);
        join::fall(&mut self.kept[start..]);
        self.emit_all(outbox);
    }

    fn emit(&mut self, frames: usize, outbox: &mut Outbox) {
        self.sequence += 1.0;
        if self.active {
            let start_frame = self.run.start_frame - self.run.shift;
            if self.chunk_offset <= 0.0 || start_frame.to_bits() != self.sent_start.to_bits() {
                self.chain_run.get_or_insert(self.sent_runs);
                self.sent_runs += 1.0;
                self.sent_start = start_frame;
            }
            let place = ChunkPlace {
                sequence: self.sequence,
                start_frame,
                offset: self.chunk_offset,
            };
            outbox.push_chunk(place, &self.kept[..frames]);
        }
        self.kept.drain(..frames);
        self.chunk_offset += frames_to_f64(frames);
    }

    fn emit_all(&mut self, outbox: &mut Outbox) {
        while !self.kept.is_empty() {
            self.emit(self.kept.len().min(CHUNK_FRAMES), outbox);
        }
    }

    fn end_pass(&mut self, complete: bool, outbox: &mut Outbox) {
        if !self.pass || self.pass_state == PassState::Ended {
            return;
        }
        self.pass_state = PassState::Ended;
        self.close_run(outbox);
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
            if let Some(held) = &mut self.held {
                held.catching = false;
            }
            return;
        }
        self.settle(outbox);
        self.close_run(outbox);
        self.rising = 0;
        self.seam.break_off();
        self.write_offset += 1.0;
        self.chunk_offset = self.write_offset;
    }

    fn hears(&mut self, outbox: &mut Outbox) -> bool {
        while let Some(turn) = self.turns.take() {
            self.turn(turn, outbox);
        }
        if self.tap_due.is_some_and(|due| self.turns.heard() >= due) {
            self.tap_due = None;
            let gathered = self.gather.map_or(0, |_| self.head.len());
            self.tap = Some(Tap {
                start_frame: self.run.start_frame - self.run.shift,
                offset: self.write_offset + frames_to_f64(gathered),
            });
        }
        self.turns.hear()
    }

    pub(super) fn tap(&mut self, input_latency: f64) {
        if self.active
            && !self.pass
            && self.drain_left.is_none()
            && self.turns.rolls()
            && self.tap_due.is_none()
            && self.tap.is_none()
        {
            self.tap_due = Some(self.turns.heard() + input_latency.floor());
        }
    }

    fn catch(&mut self, sample: f32) {
        let catching = self.held.is_some_and(|held| held.catching);
        if catching && self.tail.len() < TAIL_FRAMES {
            self.tail.push(sample);
        }
    }

    fn write(&mut self, sample: f32, outbox: &mut Outbox) {
        let mut written = sample * join::rise(self.rising);
        self.rising = (self.rising + 1).min(FADE);
        let joins = mem::take(&mut self.joins);
        if self.lane == Lane::Take {
            let one = slice::from_mut(&mut written);
            if joins {
                self.seam.cross(one);
            } else {
                self.seam.go_on(one);
            }
        }
        self.kept.push(written.clamp(-1.0, 1.0));
        self.write_offset += 1.0;
        if self.kept.len() == KEPT_FRAMES {
            self.emit(CHUNK_FRAMES, outbox);
        }
    }

    fn push_sample(&mut self, sample: f64, outbox: &mut Outbox) {
        let heard = match self.lane {
            Lane::Take => self.limiter.process(to_sample(sample)),
            Lane::Played => to_sample(sample),
        };
        if !self.enters_take(outbox) {
            self.catch(heard);
            return;
        }
        let Some(gather) = self.gather else {
            self.write(heard, outbox);
            return;
        };
        self.head.push(heard);
        if self.head.len() >= gather.join.frames() {
            self.settle(outbox);
        }
    }

    fn listen(&mut self, input: Option<Input<'_>>, outbox: &mut Outbox) {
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
        self.settle(outbox);
        self.close_run(outbox);
        self.forget_tail();
        let sequence = self.sequence + 1.0;
        self.sequence = sequence;
        let active = self.active;
        self.active = false;
        self.pass = false;
        self.drain_left = None;
        self.tap_due = None;
        let tap = self.tap.take();
        outbox.push(Event::RecordingFlushed {
            sequence,
            active,
            tap,
        });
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
        self.listen(input, outbox);
        self.count_drain(frames, outbox);
    }

    pub(super) fn start(&mut self, arm: Arm, placement: &Placement, outbox: &mut Outbox) {
        let Arm {
            take, frame, pass, ..
        } = arm;
        if self.drain_left.is_some() {
            self.flush(outbox);
        }
        self.settle(outbox);
        self.close_run(outbox);
        self.forget_tail();
        self.active = true;
        outbox.push(Event::RecordingStarted { take });
        self.sequence = 0.0;
        self.sent_runs = 0.0;
        self.sent_start = f64::NAN;
        self.write_offset = 0.0;
        self.rising = 0;
        self.limiter.reset();
        self.tap_due = None;
        self.tap = None;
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

    pub(super) fn close(&mut self, outbox: &mut Outbox) -> usize {
        self.settle(outbox);
        let kept = self.kept.len();
        self.flush(outbox);
        kept
    }

    pub(super) fn flush_after_drain(&mut self, latency: f64, outbox: &mut Outbox) {
        if !self.active {
            self.flush(outbox);
            return;
        }
        let left = *self.drain_left.get_or_insert(latency);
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

    pub(super) fn resume(&mut self, frame: f64, placement: &Placement) {
        if self.active && !self.pass && self.drain_left.is_none() && !self.turns.waits() {
            self.begin(frame, placement);
        }
    }

    pub(super) fn move_run(&mut self, run: f64, shift: f64) {
        if self.active
            && self
                .chain_run
                .is_some_and(|chain| (run - chain).abs() < 0.5)
        {
            self.moved = shift;
        }
    }

    pub(super) fn go_on(&mut self, frame: f64, placement: &Placement, outbox: &mut Outbox) {
        if !self.turns.waits() {
            self.seek(frame, placement, outbox);
        }
    }
}
