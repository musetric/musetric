use std::mem;

use super::{
    CHANNELS, QUANTUM,
    pace::Pace,
    time_pitch::{Block, Start, TimePitch, frame_to_f64, frames_to_f64, js_round, whole_to_i64},
};
use crate::{
    mix::{amplify, decibels_to_gain},
    page_mix::{LoopRange, PageMixer},
    stretch::{Queued, StretchStream},
};

const UNIT_RATIO_TOLERANCE: f64 = 1e-6;
const LANES: usize = 2;
const RESERVED_PARTS: usize = 16;
const CONTINUITY_FRAMES: f64 = 4.0;
const SEMITONES_PER_OCTAVE: i32 = 12;

#[derive(Clone, Copy, PartialEq)]
struct Source {
    track: usize,
    song_start: f64,
    tempo: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Piece {
    pub song_start: f64,
    pub tempo: f64,
    pub transpose: i32,
    pub octave: i32,
    pub gain_db: f64,
    pub track: usize,
    pub frame_count: usize,
}

impl Piece {
    #[must_use]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "a gain of a few dozen decibels is far inside the f32 range"
    )]
    pub fn gain(&self) -> f32 {
        decibels_to_gain(self.gain_db) as f32
    }

    fn song_end(&self) -> f64 {
        self.song_start + frames_to_f64(self.frame_count) * self.tempo
    }

    const fn source(&self) -> Source {
        Source {
            track: self.track,
            song_start: self.song_start,
            tempo: self.tempo,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TakeMix {
    pub song_frame: f64,
    pub target: Target,
    pub pace: Pace,
    pub volume: f32,
    pub looped: Option<LoopRange>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Target {
    pub tempo: f64,
    pub transpose: i32,
    pub voice_octave: i32,
    pub voice_shifted: bool,
}

impl Target {
    pub const ORIGINAL: Self = Self {
        tempo: 1.0,
        transpose: 0,
        voice_octave: 0,
        voice_shifted: false,
    };

    #[must_use]
    pub fn shift(self, piece: &Piece) -> (f64, i32) {
        let octaves = if self.voice_shifted {
            self.voice_octave - piece.octave
        } else {
            0
        };
        (
            self.tempo / piece.tempo,
            self.transpose - piece.transpose + SEMITONES_PER_OCTAVE * octaves,
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub piece: usize,
}

#[must_use]
pub fn lay_out(pieces: &[&Piece]) -> Vec<Segment> {
    let mut segments: Vec<Segment> = Vec::new();
    for (index, piece) in pieces.iter().enumerate() {
        let start = piece.song_start;
        let end = piece.song_end();
        if end <= start {
            continue;
        }
        let mut kept = Vec::with_capacity(segments.len() + 2);
        for segment in &segments {
            if segment.end <= start || segment.start >= end {
                kept.push(*segment);
                continue;
            }
            if segment.start < start {
                kept.push(Segment {
                    end: start,
                    ..*segment
                });
            }
            if segment.end > end {
                kept.push(Segment {
                    start: end,
                    ..*segment
                });
            }
        }
        kept.push(Segment {
            start,
            end,
            piece: index,
        });
        kept.sort_by(|left, right| left.start.total_cmp(&right.start));
        segments = kept;
    }
    segments
}

fn first_ending_after(segments: &[Segment], song_frame: f64) -> usize {
    segments.partition_point(|segment| segment.end <= song_frame)
}

#[derive(Clone, Copy, PartialEq)]
struct Played {
    source: Source,
    stretched: bool,
    song_end: f64,
    raw_end: i64,
}

#[derive(Clone, Copy)]
struct Part {
    from: usize,
    to: usize,
    segment: Segment,
    source: Source,
    song_frame: f64,
    stretched: bool,
    sounding: bool,
    goes_on: bool,
}

impl Part {
    fn follows(&self, played: &Played) -> bool {
        played.source == self.source
            && (played.song_end - self.song_frame).abs() <= CONTINUITY_FRAMES
    }

    fn continues(&self, last: Option<Played>) -> bool {
        last.is_some_and(|played| played.stretched == self.stretched && self.follows(&played))
    }

    fn played(&self, position: i64, tempo: f64) -> Played {
        let length = self.to - self.from;
        Played {
            source: self.source,
            stretched: self.stretched,
            song_end: self.song_frame + frames_to_f64(length) * tempo,
            raw_end: position + i64::try_from(length).unwrap_or(0),
        }
    }
}

#[derive(Clone, Copy)]
struct Routed {
    part: Part,
    lane: usize,
    continued: bool,
}

#[derive(Clone, Copy)]
enum Step {
    Raw,
    Stretched(Routed),
    Waits,
}

#[derive(Clone, Copy)]
struct Taken {
    last: [Option<Played>; LANES],
    busy: [bool; LANES],
}

impl Taken {
    fn lane_for(&self, part: &Part, later: &[Part]) -> Option<usize> {
        let reserved = |lane: usize| {
            later
                .iter()
                .any(|other| other.stretched && other.continues(self.last[lane]))
        };
        let free = (0..LANES)
            .filter(|lane| !reserved(*lane) && (part.sounding || !self.busy[*lane]))
            .min_by_key(|lane| self.last[*lane].is_some());
        if part.sounding {
            free.or(Some(0))
        } else {
            free
        }
    }
}

struct Lane {
    stretcher: TimePitch,
    previous: Option<Played>,
    current: Option<Played>,
}

pub struct LaidPieces {
    pieces: Vec<Piece>,
    gains: Vec<f32>,
    segments: Vec<Segment>,
}

impl LaidPieces {
    #[must_use]
    pub fn new(pieces: Vec<Piece>) -> Self {
        let segments = lay_out(&pieces.iter().collect::<Vec<_>>());
        let gains = pieces.iter().map(Piece::gain).collect();
        Self {
            pieces,
            gains,
            segments,
        }
    }
}

pub struct Takes {
    pieces: Vec<Piece>,
    gains: Vec<f32>,
    segments: Vec<Segment>,
    lanes: [Lane; LANES],
    raw_previous: Option<Played>,
    raw_current: Option<Played>,
    lead: usize,
    interval: usize,
    scratch: Vec<f32>,
    lead_scratch: Vec<f32>,
    parts: Vec<Part>,
    plan: Vec<Step>,
}

#[must_use]
#[expect(
    clippy::float_cmp,
    reason = "the song is stretched unless its tempo is exactly the original one, as the player bypasses it"
)]
pub fn stretches(target: Target, pieces: &[Piece]) -> bool {
    let shift = if target.voice_shifted {
        target.voice_octave
    } else {
        0
    };
    target.tempo != 1.0
        || target.transpose != 0
        || shift != 0
        || pieces.iter().any(|piece| is_stretched(target, piece))
}

fn is_stretched(target: Target, piece: &Piece) -> bool {
    let (ratio, semitones) = target.shift(piece);
    (ratio - 1.0).abs() >= UNIT_RATIO_TOLERANCE || semitones != 0
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an offset into a quantum is a small whole number that is not negative"
)]
const fn to_index(offset: f64) -> usize {
    offset as usize
}

type Put = fn(&mut [f32], &[f32], f32);

fn add_gained_into(channel: &mut [f32], take: &[f32], volume: f32) {
    for (sample, value) in channel.iter_mut().zip(take) {
        *sample += value * volume;
    }
}

fn write_gained_into(channel: &mut [f32], take: &[f32], volume: f32) {
    for (sample, value) in channel.iter_mut().zip(take) {
        *sample = value * volume;
    }
}

impl Takes {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        let lane = || {
            let mut stretcher = TimePitch::new(1, sample_rate);
            stretcher.reserve(QUANTUM);
            Lane {
                stretcher,
                previous: None,
                current: None,
            }
        };
        let stream = StretchStream::new(1, sample_rate);
        Self {
            pieces: Vec::new(),
            gains: Vec::new(),
            segments: Vec::new(),
            lanes: [lane(), lane()],
            raw_previous: None,
            raw_current: None,
            lead: stream.output_latency(),
            interval: stream.interval(),
            scratch: Vec::with_capacity(QUANTUM),
            lead_scratch: Vec::with_capacity(QUANTUM),
            parts: Vec::with_capacity(RESERVED_PARTS),
            plan: Vec::with_capacity(RESERVED_PARTS),
        }
    }

    pub fn install(&mut self, mut laid: LaidPieces) -> LaidPieces {
        mem::swap(&mut self.pieces, &mut laid.pieces);
        mem::swap(&mut self.gains, &mut laid.gains);
        mem::swap(&mut self.segments, &mut laid.segments);
        laid
    }

    #[must_use]
    pub fn pieces(&self) -> &[Piece] {
        &self.pieces
    }

    #[must_use]
    pub fn segments(&self) -> &[Segment] {
        &self.segments
    }

    fn stretched(&self, piece: usize, mix: &TakeMix) -> bool {
        self.pieces
            .get(piece)
            .is_some_and(|found| !mix.pace.settled || is_stretched(mix.target, found))
    }

    #[must_use]
    pub fn resident_near(&self, mixer: &PageMixer, song_frame: i64, until: i64) -> bool {
        let from = frame_to_f64(song_frame);
        let reach = frame_to_f64(until);
        self.segments[first_ending_after(&self.segments, from)..]
            .iter()
            .take_while(|segment| segment.start < reach)
            .all(|segment| {
                let piece = &self.pieces[segment.piece];
                let at = segment.start.max(from);
                mixer.track_resident(
                    piece.track,
                    whole_to_i64(((at - piece.song_start) / piece.tempo).floor()),
                )
            })
    }

    fn sounding_parts(&self, mix: TakeMix, frames: usize) -> impl Iterator<Item = Part> {
        let song_frame = mix.song_frame;
        let tempo = mix.target.tempo;
        let mut offset = 0.0_f64;
        let length = frames_to_f64(frames);
        self.segments[first_ending_after(&self.segments, song_frame)..]
            .iter()
            .map_while(move |segment| {
                let start = offset.max(((segment.start - song_frame) / tempo).ceil());
                let end = length.min(((segment.end - song_frame) / tempo).ceil());
                if start >= length {
                    return None;
                }
                offset = offset.max(end);
                Some((end > start).then(|| Part {
                    from: to_index(start),
                    to: to_index(end),
                    segment: *segment,
                    source: self.pieces[segment.piece].source(),
                    song_frame: song_frame + start * tempo,
                    stretched: self.stretched(segment.piece, &mix),
                    sounding: true,
                    goes_on: end >= length,
                }))
            })
            .flatten()
    }

    fn lead_ins(&self, mix: TakeMix, frames: usize) -> impl Iterator<Item = Part> {
        let song_frame = mix.song_frame;
        let tempo = mix.target.tempo;
        let length = frames_to_f64(frames);
        let span = frames_to_f64(self.lead) * tempo;
        let reach = song_frame + length * tempo + span;
        let first = self
            .segments
            .partition_point(|segment| segment.start <= song_frame);
        self.segments[first..]
            .iter()
            .take_while(move |segment| segment.start < reach)
            .filter(move |segment| self.stretched(segment.piece, &mix))
            .filter_map(move |segment| {
                let start = ((segment.start - span - song_frame) / tempo)
                    .ceil()
                    .max(0.0);
                let end = length.min(((segment.start - song_frame) / tempo).ceil());
                (end > start).then(|| Part {
                    from: to_index(start),
                    to: to_index(end),
                    segment: *segment,
                    source: self.pieces[segment.piece].source(),
                    song_frame: song_frame + start * tempo,
                    stretched: true,
                    sounding: false,
                    goes_on: end >= length,
                })
            })
    }

    fn lead_ins_past_the_turn(&self, mix: TakeMix, frames: usize) -> impl Iterator<Item = Part> {
        let TakeMix {
            song_frame,
            target,
            looped,
            ..
        } = mix;
        let tempo = target.tempo;
        let length = frames_to_f64(frames);
        let span = frames_to_f64(self.lead) * tempo;
        let reach = song_frame + length * tempo + span;
        let (from, to) = looped.map_or((0.0, 0.0), |bounds| {
            (frame_to_f64(bounds.from), frame_to_f64(bounds.to))
        });
        let turn = to - from;
        let near = if to > from && reach > to {
            &self.segments[first_ending_after(&self.segments, from)..]
        } else {
            &[]
        };
        near.iter()
            .map(move |segment| Segment {
                start: segment.start.max(from),
                ..*segment
            })
            .take_while(move |segment| segment.start < to && segment.start + turn < reach)
            .filter(move |segment| self.stretched(segment.piece, &mix))
            .filter_map(move |segment| {
                let start = ((segment.start + turn - span - song_frame) / tempo)
                    .ceil()
                    .max(0.0);
                (start < length).then(|| Part {
                    from: to_index(start),
                    to: frames,
                    segment,
                    source: self.pieces[segment.piece].source(),
                    song_frame: song_frame + start * tempo - turn,
                    stretched: true,
                    sounding: false,
                    goes_on: true,
                })
            })
    }

    fn route(&self, parts: &[Part], target: Target, planned: &mut Vec<Step>) {
        let mut taken = Taken {
            last: self.lanes.each_ref().map(|lane| lane.previous),
            busy: [false; LANES],
        };
        for (index, part) in parts.iter().enumerate() {
            if !part.stretched {
                planned.push(Step::Raw);
                continue;
            }
            let going = (0..LANES).find(|lane| part.continues(taken.last[*lane]));
            let Some(lane) = going.or_else(|| taken.lane_for(part, &parts[index + 1..])) else {
                planned.push(Step::Waits);
                continue;
            };
            taken.last[lane] = Some(part.played(0, target.tempo));
            taken.busy[lane] = part.goes_on;
            planned.push(Step::Stretched(Routed {
                part: *part,
                lane,
                continued: going.is_some(),
            }));
        }
    }

    fn render_stretched(
        &mut self,
        mixer: &PageMixer,
        block: &mut [f32],
        (routed, mix): (Routed, TakeMix),
    ) {
        let target = mix.target;
        let Routed {
            part,
            lane: chosen,
            continued,
        } = routed;
        let Some(piece) = self.pieces.get(part.segment.piece) else {
            return;
        };
        let (_, semitones) = target.shift(piece);
        let position = whole_to_i64(js_round((part.song_frame - piece.song_start) / piece.tempo));
        let silent = (part.segment.start - part.song_frame) / target.tempo;
        let lane = &mut self.lanes[chosen];
        lane.current = Some(part.played(position, target.tempo));
        if !continued {
            match self.raw_previous.filter(|last| part.follows(last)) {
                Some(last) => lane.stretcher.reset_after_copy(last.raw_end),
                None if silent >= frames_to_f64(self.interval) => {
                    lane.stretcher.reset(Start::NextInterval);
                }
                None => lane.stretcher.reset(Start::AtOnce),
            }
        }
        lane.stretcher
            .set_pace(mix.pace.after(part.from).over(piece.tempo));
        lane.stretcher.set_semitones(semitones);
        let track = piece.track;
        lane.stretcher
            .process(block, position, &mut |fill: Block<'_>| {
                mixer.read_track(
                    track,
                    position + fill.offset,
                    &mut fill.samples[..fill.count],
                );
            });
    }

    fn render_raw(&mut self, mixer: &PageMixer, block: &mut [f32], (part, target): (Part, Target)) {
        let Some(piece) = self.pieces.get(part.segment.piece) else {
            return;
        };
        let mapped = whole_to_i64(js_round((part.song_frame - piece.song_start) / piece.tempo));
        let position = match self.raw_previous {
            Some(previous) if part.continues(Some(previous)) => previous.raw_end,
            _ => mapped,
        };
        self.raw_current = Some(part.played(position, target.tempo));
        mixer.read_track(piece.track, position, block);
    }

    fn render(&mut self, mixer: &PageMixer, output: &mut [f32], mix: TakeMix) -> bool {
        let target = mix.target;
        for lane in &mut self.lanes {
            lane.previous = lane.current.take();
        }
        self.raw_previous = self.raw_current.take();
        output.fill(0.0);
        let frames = output.len();
        let mut parts = std::mem::take(&mut self.parts);
        parts.clear();
        parts.extend(self.sounding_parts(mix, frames));
        let written = !parts.is_empty();
        parts.extend(self.lead_ins_past_the_turn(mix, frames));
        parts.extend(self.lead_ins(mix, frames));
        parts.sort_by_key(|part| part.from);
        let mut plan = std::mem::take(&mut self.plan);
        plan.clear();
        self.route(&parts, target, &mut plan);
        let mut lead = std::mem::take(&mut self.lead_scratch);
        lead.resize(frames, 0.0);
        for (part, step) in parts.iter().zip(plan.iter().copied()) {
            let block = if part.sounding {
                &mut output[part.from..part.to]
            } else {
                &mut lead[part.from..part.to]
            };
            match step {
                Step::Raw => self.render_raw(mixer, block, (*part, target)),
                Step::Stretched(routed) => self.render_stretched(mixer, block, (routed, mix)),
                Step::Waits => {}
            }
            if let Some(gain) = self.gains.get(part.segment.piece) {
                amplify(block, *gain);
            }
        }
        self.lead_scratch = lead;
        self.parts = parts;
        self.plan = plan;
        written
    }

    pub fn work(&mut self, queued: Queued) {
        for lane in &mut self.lanes {
            lane.stretcher.work(queued);
        }
    }

    #[must_use]
    pub fn sounding(&self) -> bool {
        !self.segments.is_empty()
    }

    pub fn mix_into(&mut self, mixer: &PageMixer, output: &mut [f32], mix: TakeMix) {
        self.put_into(mixer, output, (mix, add_gained_into));
    }

    pub fn write_into(&mut self, mixer: &PageMixer, output: &mut [f32], mix: TakeMix) {
        self.put_into(mixer, output, (mix, write_gained_into));
    }

    fn put_into(&mut self, mixer: &PageMixer, output: &mut [f32], (mix, put): (TakeMix, Put)) {
        let frames = output.len() / CHANNELS;
        let mut scratch = std::mem::take(&mut self.scratch);
        scratch.resize(frames, 0.0);
        let taken = &mut scratch[..frames];
        self.render(mixer, taken, mix);
        for channel in output.chunks_exact_mut(frames) {
            put(channel, taken, mix.volume);
        }
        self.scratch = scratch;
    }
}
