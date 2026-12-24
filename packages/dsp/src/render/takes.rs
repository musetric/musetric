use std::mem;

use super::{
    CHANNELS, QUANTUM,
    pace::Pace,
    time_pitch::{Block, Start, TimePitch, frame_to_f64, frames_to_f64, js_round, whole_to_i64},
};
use crate::{
    join::{CrossedEdges, FADE},
    mix::{amplify, decibels_to_gain},
    page_mix::{FADE_FRAMES, LoopRange, PageMixer},
    stretch::{Queued, StretchStream},
};

const UNIT_RATIO_TOLERANCE: f64 = 1e-6;
const LANES: usize = 2;
const RESERVED_PARTS: usize = 16;
const CONTINUITY_FRAMES: f64 = 4.0;
const TOUCH_FRAMES: f64 = 1.0;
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
    pub moved: f64,
    pub tempo: f64,
    pub transpose: i32,
    pub octave: i32,
    pub gain_db: f64,
    pub correction_db: f64,
    pub take: usize,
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

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a gain of a few dozen decibels is far inside the f32 range"
    )]
    fn gain_before_correction(&self) -> f32 {
        decibels_to_gain(-self.correction_db) as f32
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

    #[expect(
        clippy::float_cmp,
        reason = "takes sung alike hold the same copy of a tempo"
    )]
    fn sung_as(&self, other: &Self) -> bool {
        self.tempo == other.tempo
            && self.transpose == other.transpose
            && self.octave == other.octave
    }

    fn frame_at(&self, song_frame: f64) -> i64 {
        whole_to_i64(js_round((song_frame - self.song_start) / self.tempo))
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
    index: usize,
    source: Source,
    before: Option<Source>,
    ends_in: Source,
    song_frame: f64,
    stretched: bool,
    sounding: bool,
    goes_on: bool,
}

impl Part {
    fn follows(&self, played: &Played) -> bool {
        (played.source == self.source || Some(played.source) == self.before)
            && (played.song_end - self.song_frame).abs() <= CONTINUITY_FRAMES
    }

    fn continues(&self, last: Option<Played>) -> bool {
        last.is_some_and(|played| played.stretched == self.stretched && self.follows(&played))
    }

    const fn joins(&self, earlier: &Self) -> bool {
        self.before.is_some() && self.stretched && earlier.stretched && earlier.to == self.from
    }

    const fn go_through(&mut self, later: &Self) {
        self.to = later.to;
        self.ends_in = later.ends_in;
        self.goes_on = later.goes_on;
    }

    fn played(&self, position: i64, tempo: f64) -> Played {
        let length = self.to - self.from;
        Played {
            source: self.ends_in,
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
    read: Option<Read>,
}

#[derive(Clone, Copy)]
struct Read {
    source: Source,
    gain: f32,
}

#[derive(Clone, Copy)]
struct Link {
    first: i64,
    shift: i64,
    gain: f32,
    before_correction: f32,
    edges: CrossedEdges,
    laid_over: CrossedEdges,
    freed: CrossedEdges,
    goes_on: bool,
}

fn link(pieces: &[Piece], segments: &mut [Segment]) -> Vec<Link> {
    let mut links: Vec<Link> = Vec::with_capacity(segments.len());
    for index in 0..segments.len() {
        let segment = segments[index];
        let piece = &pieces[segment.piece];
        let at = piece.frame_at(segment.start);
        let shift = whole_to_i64(js_round(piece.song_start / piece.tempo));
        let mut link = Link {
            first: shift + at,
            shift,
            gain: piece.gain(),
            before_correction: piece.gain_before_correction(),
            edges: CrossedEdges::default(),
            laid_over: CrossedEdges::default(),
            freed: CrossedEdges::default(),
            goes_on: false,
        };
        if let Some(before) = links.last_mut() {
            let last = index - 1;
            let sung = &pieces[segments[last].piece];
            let touches = segment.start - segments[last].end <= TOUCH_FRAMES + piece.tempo;
            if touches && piece.take != sung.take {
                let over = segment.piece > segments[last].piece;
                link.edges.rose = over && segment.start <= piece.song_start;
                before.edges.falls = !over && segments[last].end >= sung.song_end();
            }
            if touches && piece.sung_as(sung) {
                let apart = ((piece.song_start - sung.song_start) / piece.tempo).round();
                let end = before.shift + i64::try_from(sung.frame_count).unwrap_or(0);
                link.first = (before.shift + whole_to_i64(apart) + at).min(end);
                link.shift = link.first - at;
                link.goes_on = true;
                segments[last].end = segment.start;
            }
        }
        links.push(link);
    }
    links
}

fn open_edges(pieces: &[Piece], segments: &[Segment], links: &mut [Link]) {
    if pieces.iter().all(|piece| piece.moved == 0.0) {
        return;
    }
    let left_at = |song_frame: f64, end: fn(&Piece) -> f64| {
        pieces.iter().any(|piece| {
            piece.moved != 0.0
                && (end(piece) - piece.moved - song_frame).abs() <= TOUCH_FRAMES + piece.tempo
        })
    };
    for (index, segment) in segments.iter().enumerate() {
        let piece = &pieces[segment.piece];
        let moved = piece.moved != 0.0;
        let lies_over = |near: usize| {
            let other = &pieces[segments[near].piece];
            segment.piece > segments[near].piece
                && other.take != piece.take
                && other.moved.total_cmp(&piece.moved).is_ne()
        };
        let goes_on = links[index].goes_on;
        let next_goes_on = links.get(index + 1).is_some_and(|next| next.goes_on);
        links[index].laid_over = CrossedEdges {
            rose: goes_on && lies_over(index - 1),
            falls: next_goes_on && lies_over(index + 1),
        };
        links[index].freed = CrossedEdges {
            rose: !goes_on && (moved || left_at(segment.start, Piece::song_end)),
            falls: !next_goes_on && (moved || left_at(segment.end, |other| other.song_start)),
        };
    }
}

impl Link {
    #[expect(
        clippy::float_cmp,
        reason = "a take that was not corrected has a factor of exactly one"
    )]
    fn keep_edges(&self, (first, frame_count): (i64, usize), samples: &mut [f32]) {
        if !self.edges.any() || self.before_correction == 1.0 {
            return;
        }
        let length = i64::try_from(frame_count).unwrap_or(i64::MAX);
        for (sample, frame) in samples.iter_mut().zip(first..) {
            let own = self.edges.own_share(frame, length);
            *sample *= (1.0 - self.before_correction).mul_add(own, self.before_correction);
        }
    }
}

#[derive(Default)]
pub struct LaidPieces {
    pieces: Vec<Piece>,
    segments: Vec<Segment>,
    links: Vec<Link>,
}

impl LaidPieces {
    #[must_use]
    pub fn new(pieces: Vec<Piece>) -> Self {
        let mut segments = lay_out(&pieces.iter().collect::<Vec<_>>());
        let mut links = link(&pieces, &mut segments);
        open_edges(&pieces, &segments, &mut links);
        Self {
            pieces,
            segments,
            links,
        }
    }

    fn piece_of(&self, segment: usize) -> &Piece {
        &self.pieces[self.segments[segment].piece]
    }

    fn frame_at(&self, part: &Part) -> i64 {
        self.links[part.index].shift + self.piece_of(part.index).frame_at(part.song_frame)
    }

    fn goes_on(&self, segment: usize) -> bool {
        self.links.get(segment).is_some_and(|link| link.goes_on)
    }

    fn source_before(&self, segment: usize) -> Option<Source> {
        self.goes_on(segment)
            .then(|| self.piece_of(segment - 1).source())
    }

    fn read_piece(
        &self,
        mixer: &PageMixer,
        (segment, first, last): (usize, i64, Option<Read>),
        samples: &mut [f32],
    ) -> Read {
        let link = &self.links[segment];
        let gain = link.gain;
        let piece = self.piece_of(segment);
        let source = piece.source();
        mixer.read_track(piece.track, first - link.shift, samples);
        link.keep_edges((first - link.shift, piece.frame_count), samples);
        let from = last
            .filter(|read| read.source == source)
            .map_or(gain, |read| read.gain);
        glide(samples, from, gain);
        self.cross_over(mixer, (segment, first), samples);
        Read { source, gain }
    }

    fn length_of(&self, segment: usize) -> i64 {
        let link = &self.links[segment];
        let end = if self.goes_on(segment + 1) {
            self.links[segment + 1].first
        } else {
            link.shift + self.piece_of(segment).frame_at(self.segments[segment].end)
        };
        end - link.first
    }

    fn cross_over(&self, mixer: &PageMixer, (segment, first): (usize, i64), samples: &mut [f32]) {
        let Link { laid_over, .. } = self.links[segment];
        if !laid_over.any() {
            return;
        }
        let length = self.length_of(segment);
        let start = first - self.links[segment].first;
        let count = i64::try_from(samples.len()).unwrap_or(i64::MAX);
        let index_of = |frame: i64| usize::try_from((frame - start).clamp(0, count)).unwrap_or(0);
        let share = |frame: i64| laid_over.own_share(frame.max(-1), length);
        for (sample, frame) in samples.iter_mut().zip(start..) {
            *sample *= share(frame);
        }
        let reach = length.min(FADE_FRAMES);
        for (near, from, to) in [
            laid_over.rose.then(|| (segment - 1, 0, reach)),
            laid_over
                .falls
                .then_some((segment + 1, length - reach, length)),
        ]
        .into_iter()
        .flatten()
        {
            let edge = index_of(from)..index_of(to);
            let link = &self.links[near];
            let mut near_samples = [0.0; FADE];
            let under = &mut near_samples[..edge.len()];
            let at = first + i64::try_from(edge.start).unwrap_or(0) - link.shift;
            mixer.read_track(self.piece_of(near).track, at, under);
            let frames = start + i64::try_from(edge.start).unwrap_or(0)..;
            for ((sample, value), frame) in samples[edge].iter_mut().zip(under).zip(frames) {
                *sample += *value * link.gain * (1.0 - share(frame));
            }
        }
    }

    fn read(
        &self,
        mixer: &PageMixer,
        (near, first, last): (usize, i64, Option<Read>),
        samples: &mut [f32],
    ) -> Option<Read> {
        let mut read = last;
        let mut segment = near;
        while self.goes_on(segment) && first < self.links[segment].first {
            segment -= 1;
        }
        let mut frame = first;
        let mut left = samples;
        while !left.is_empty() {
            let count = if self.goes_on(segment + 1) {
                usize::try_from(self.links[segment + 1].first - frame)
                    .unwrap_or(0)
                    .min(left.len())
            } else {
                left.len()
            };
            let (block, rest) = left.split_at_mut(count);
            if count > 0 {
                read = Some(self.read_piece(mixer, (segment, frame, read), block));
            }
            frame += i64::try_from(count).unwrap_or(0);
            left = rest;
            segment += 1;
        }
        read
    }
}

pub struct Takes {
    laid: LaidPieces,
    lanes: [Lane; LANES],
    raw_previous: Option<Played>,
    raw_current: Option<Played>,
    raw_read: Option<Read>,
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

fn glide(samples: &mut [f32], from: f32, to: f32) {
    amplify(samples, to);
    if from.to_bits() == to.to_bits() {
        return;
    }
    #[expect(
        clippy::cast_precision_loss,
        reason = "a quantum is far below the f32 mantissa"
    )]
    let step = 1.0 / samples.len() as f32;
    let mut left = 1.0;
    for sample in samples {
        *sample *= (from / to - 1.0).mul_add(left, 1.0);
        left -= step;
    }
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
                read: None,
            }
        };
        let stream = StretchStream::new(1, sample_rate);
        Self {
            laid: LaidPieces::default(),
            lanes: [lane(), lane()],
            raw_previous: None,
            raw_current: None,
            raw_read: None,
            lead: stream.output_latency(),
            interval: stream.interval(),
            scratch: Vec::with_capacity(QUANTUM),
            lead_scratch: Vec::with_capacity(QUANTUM),
            parts: Vec::with_capacity(RESERVED_PARTS),
            plan: Vec::with_capacity(RESERVED_PARTS),
        }
    }

    pub const fn install(&mut self, laid: LaidPieces) -> LaidPieces {
        mem::replace(&mut self.laid, laid)
    }

    #[must_use]
    pub fn pieces(&self) -> &[Piece] {
        &self.laid.pieces
    }

    fn stretched(&self, segment: usize, mix: &TakeMix) -> bool {
        !mix.pace.settled || is_stretched(mix.target, self.laid.piece_of(segment))
    }

    #[must_use]
    pub fn resident_near(&self, mixer: &PageMixer, song_frame: i64, until: i64) -> bool {
        let from = frame_to_f64(song_frame);
        let reach = frame_to_f64(until);
        let LaidPieces {
            pieces, segments, ..
        } = &self.laid;
        segments[first_ending_after(segments, from)..]
            .iter()
            .take_while(|segment| segment.start < reach)
            .all(|segment| {
                let piece = &pieces[segment.piece];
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
        let segments = &self.laid.segments;
        (first_ending_after(segments, song_frame)..segments.len())
            .map_while(move |index| {
                let segment = segments[index];
                let start = offset.max(((segment.start - song_frame) / tempo).ceil());
                let end = length.min(((segment.end - song_frame) / tempo).ceil());
                if start >= length {
                    return None;
                }
                offset = offset.max(end);
                Some((end > start).then(|| Part {
                    from: to_index(start),
                    to: to_index(end),
                    segment,
                    index,
                    source: self.laid.piece_of(index).source(),
                    before: self.laid.source_before(index),
                    ends_in: self.laid.piece_of(index).source(),
                    song_frame: song_frame + start * tempo,
                    stretched: self.stretched(index, &mix),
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
        let segments = &self.laid.segments;
        let first = segments.partition_point(|segment| segment.start <= song_frame);
        (first..segments.len())
            .take_while(move |index| segments[*index].start < reach)
            .filter(move |index| !self.laid.goes_on(*index) && self.stretched(*index, &mix))
            .filter_map(move |index| {
                let segment = segments[index];
                let start = ((segment.start - span - song_frame) / tempo)
                    .ceil()
                    .max(0.0);
                let end = length.min(((segment.start - song_frame) / tempo).ceil());
                (end > start).then(|| Part {
                    from: to_index(start),
                    to: to_index(end),
                    segment,
                    index,
                    source: self.laid.piece_of(index).source(),
                    before: None,
                    ends_in: self.laid.piece_of(index).source(),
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
        let segments = &self.laid.segments;
        let first = if to > from && reach > to {
            first_ending_after(segments, from)
        } else {
            segments.len()
        };
        (first..segments.len())
            .map(move |index| {
                let segment = Segment {
                    start: segments[index].start.max(from),
                    ..segments[index]
                };
                (index, segment)
            })
            .take_while(move |(_, segment)| segment.start < to && segment.start + turn < reach)
            .filter(move |(index, _)| *index == first || !self.laid.goes_on(*index))
            .filter(move |(index, _)| self.stretched(*index, &mix))
            .filter_map(move |(index, segment)| {
                let start = ((segment.start + turn - span - song_frame) / tempo)
                    .ceil()
                    .max(0.0);
                (start < length).then(|| Part {
                    from: to_index(start),
                    to: frames,
                    segment,
                    index,
                    source: self.laid.piece_of(index).source(),
                    before: None,
                    ends_in: self.laid.piece_of(index).source(),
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
        let piece = self.laid.piece_of(part.index);
        let (_, semitones) = target.shift(piece);
        let pace = mix.pace.after(part.from).over(piece.tempo);
        let position = self.laid.frame_at(&part);
        let silent = (part.segment.start - part.song_frame) / target.tempo;
        let lane = &mut self.lanes[chosen];
        lane.current = Some(part.played(position, target.tempo));
        let mut read = lane.read.filter(|_| continued);
        if !continued {
            match self.raw_previous.filter(|last| part.follows(last)) {
                Some(last) => lane.stretcher.reset_after_copy(last.raw_end),
                None if silent >= frames_to_f64(self.interval) => {
                    lane.stretcher.reset(Start::NextInterval);
                }
                None => lane.stretcher.reset(Start::AtOnce),
            }
        }
        lane.stretcher.set_pace(pace);
        lane.stretcher.set_semitones(semitones);
        let laid = &self.laid;
        lane.stretcher
            .process(block, position, &mut |fill: Block<'_>| {
                read = laid.read(
                    mixer,
                    (part.index, position + fill.offset, read),
                    &mut fill.samples[..fill.count],
                );
            });
        lane.read = read;
    }

    fn render_raw(&mut self, mixer: &PageMixer, block: &mut [f32], (part, target): (Part, Target)) {
        let going = self
            .raw_current
            .or(self.raw_previous)
            .filter(|last| part.continues(Some(*last)));
        let position = going.map_or_else(|| self.laid.frame_at(&part), |last| last.raw_end);
        self.raw_current = Some(part.played(position, target.tempo));
        let last = self.raw_read.filter(|_| going.is_some());
        self.raw_read = self.laid.read(mixer, (part.index, position, last), block);
    }

    fn soften_freed_edges(&self, output: &mut [f32], mix: TakeMix) {
        let tempo = mix.target.tempo;
        for part in self.sounding_parts(mix, output.len()) {
            let Link { freed, .. } = self.laid.links[part.index];
            if !freed.any() {
                continue;
            }
            let frames_from_start =
                |song_frame: f64| whole_to_i64(((song_frame - part.segment.start) / tempo).ceil());
            let length = frames_from_start(part.segment.end);
            let first = frames_from_start(part.song_frame);
            for (sample, frame) in output[part.from..part.to].iter_mut().zip(first..) {
                *sample *= freed.own_share(frame, length);
            }
        }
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
        for part in self.sounding_parts(mix, frames) {
            match parts.last_mut() {
                Some(earlier) if part.joins(earlier) => earlier.go_through(&part),
                _ => parts.push(part),
            }
        }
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
        }
        self.soften_freed_edges(output, mix);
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
        !self.laid.segments.is_empty()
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
