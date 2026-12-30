use std::ops::Range;

use super::pace::Pace;
use crate::stretch::{Planar, PlanarMut, Queued, StretchStream};

const CONTINUITY_FRAMES: i64 = 4;

pub struct Block<'block> {
    pub samples: &'block mut [f32],
    pub stride: usize,
    pub offset: i64,
    pub count: usize,
}

impl Block<'_> {
    pub(super) fn channels(&mut self) -> impl Iterator<Item = &mut [f32]> {
        let count = self.count;
        self.samples
            .chunks_exact_mut(self.stride)
            .map(move |channel| &mut channel[..count])
    }
}

pub type Fill<'fill> = &'fill mut dyn FnMut(Block<'_>);

#[must_use]
pub fn js_round(value: f64) -> f64 {
    let floor = value.floor();
    if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a block of frames is far below the f64 mantissa"
)]
pub(crate) const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of a song is far below the f64 mantissa"
)]
pub(crate) const fn frame_to_f64(frame: i64) -> f64 {
    frame as f64
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a rounded frame of a song is far below i64::MAX"
)]
pub(crate) const fn whole_to_i64(value: f64) -> i64 {
    value as i64
}

#[derive(Clone, Copy)]
struct Cursor {
    head: i64,
    next_input: i64,
}

#[derive(Clone, Copy, Eq, PartialEq)]
pub enum Start {
    AtOnce,
    NextInterval,
}

struct Stretcher {
    stream: StretchStream,
    start: Option<Start>,
    prepared: bool,
    channels: usize,
    length: usize,
    semitones: i32,
    formants: bool,
    input: Vec<f32>,
    output: Vec<f32>,
}

impl Stretcher {
    fn new(channels: usize, sample_rate: u32, frames: usize) -> Self {
        let stream = StretchStream::new(channels, sample_rate);
        let length = frames.max(stream.seek_length());
        Self {
            stream,
            start: Some(Start::AtOnce),
            prepared: false,
            channels,
            length,
            semitones: 0,
            formants: false,
            input: vec![0.0; channels * length],
            output: vec![0.0; channels * length],
        }
    }

    fn clear_input(&mut self, count: usize) {
        for channel in 0..self.channels {
            let start = channel * self.length;
            self.input[start..start + count].fill(0.0);
        }
    }

    fn reset(&mut self, start: Start) {
        self.stream.reset();
        self.start = Some(start);
        self.prepared = false;
    }

    fn head_offset(&self, pace: Pace) -> i64 {
        let ahead = frames_to_f64(self.stream.output_latency()) * pace.taken + pace.skew;
        whole_to_i64(js_round(ahead)) + i64::try_from(self.stream.input_latency()).unwrap_or(0)
    }

    const fn sounds(&self) -> bool {
        self.start.is_none() && !self.prepared
    }

    fn prime(&mut self, input_frame: i64, pace: Pace, fill: Fill<'_>) -> Cursor {
        let at_once = self.start.take() == Some(Start::AtOnce);
        if at_once {
            self.stream.catch_up();
        }
        let head_offset = self.head_offset(pace);
        let ahead = if at_once {
            js_round(frames_to_f64(self.stream.interval()) * pace.taken)
        } else {
            0.0
        };
        let sounding_head = head_offset - whole_to_i64(ahead);
        self.input.fill(0.0);
        let length = i64::try_from(self.length).unwrap_or(i64::MAX);
        fill(Block {
            samples: &mut self.input,
            stride: self.length,
            offset: sounding_head - length,
            count: self.length,
        });
        self.stream.seek(
            &Planar {
                samples: &self.input,
                stride: self.length,
                frames: self.length,
            },
            pace.taken,
        );
        if at_once {
            self.stream.sound_at_once();
            self.feed(sounding_head..head_offset, fill);
        }
        Cursor {
            head: input_frame + head_offset,
            next_input: input_frame,
        }
    }

    fn go_on_after_copy(&mut self, copied: i64, input_frame: i64, fill: Fill<'_>) -> Cursor {
        self.start = None;
        let count = self.stream.seek_length();
        let start = copied - i64::try_from(self.stream.interval()).unwrap_or(0);
        self.clear_input(count);
        fill(Block {
            samples: &mut self.input,
            stride: self.length,
            offset: start - input_frame,
            count,
        });
        self.stream.go_on_after_copy(&Planar {
            samples: &self.input,
            stride: self.length,
            frames: count,
        });
        Cursor {
            head: start + i64::try_from(count).unwrap_or(0),
            next_input: input_frame,
        }
    }

    fn feed(&mut self, span: Range<i64>, fill: Fill<'_>) {
        for offset in span.clone().step_by(self.length) {
            let count = usize::try_from(span.end - offset)
                .unwrap_or(0)
                .min(self.length);
            self.clear_input(count);
            fill(Block {
                samples: &mut self.input,
                stride: self.length,
                offset,
                count,
            });
            self.stream.feed(&Planar {
                samples: &self.input,
                stride: self.length,
                frames: count,
            });
        }
    }
}

#[derive(Clone, Copy)]
struct Share(f64);

impl Share {
    fn count(&mut self, frames: usize, tempo: f64) -> i64 {
        let raw = frames_to_f64(frames) * tempo;
        let count = (raw + self.0).floor();
        self.0 += raw - count;
        whole_to_i64(count)
    }

    fn after(mut self, frames: usize, tempo: f64) -> usize {
        usize::try_from(self.count(frames, tempo)).unwrap_or(0)
    }
}

pub struct TimePitch {
    sample_rate: u32,
    channels: usize,
    stretcher: Option<Stretcher>,
    cursor: Option<Cursor>,
    copied: Option<i64>,
    taken: Share,
    heard: Share,
    semitones: i32,
    pace: Pace,
    formants: bool,
}

impl TimePitch {
    #[must_use]
    pub const fn new(channels: usize, sample_rate: u32) -> Self {
        Self {
            sample_rate,
            channels,
            stretcher: None,
            cursor: None,
            copied: None,
            taken: Share(0.0),
            heard: Share(0.0),
            semitones: 0,
            pace: Pace::steady(1.0),
            formants: false,
        }
    }

    pub fn reset(&mut self, start: Start) {
        if let Some(stretcher) = &mut self.stretcher {
            stretcher.reset(start);
        }
        self.cursor = None;
        self.copied = None;
        self.taken = Share(0.0);
        self.heard = Share(0.0);
    }

    pub fn reset_after_copy(&mut self, copied: i64) {
        self.reset(Start::AtOnce);
        self.copied = Some(copied);
    }

    pub const fn refill(&mut self) {
        self.cursor = None;
    }

    pub const fn set_semitones(&mut self, semitones: i32) {
        self.semitones = semitones;
    }

    pub const fn set_pace(&mut self, pace: Pace) {
        self.pace = pace;
    }

    pub const fn set_formants(&mut self, formants: bool) {
        self.formants = formants;
    }

    #[must_use]
    pub fn bypassed(&self) -> bool {
        self.semitones == 0 && self.pace == Pace::steady(1.0)
    }

    #[must_use]
    pub fn sounding_latency(&self) -> Option<usize> {
        let goes_on = self.copied.is_some();
        self.stretcher
            .as_ref()
            .filter(|stretcher| goes_on || stretcher.sounds() && !self.bypassed())
            .map(|stretcher| stretcher.stream.output_latency())
    }

    #[must_use]
    pub fn catches_up(&self) -> bool {
        self.stretcher
            .as_ref()
            .is_some_and(|stretcher| stretcher.stream.catches_up())
    }

    #[must_use]
    pub fn next_block(&self) -> Range<usize> {
        let block = self
            .stretcher
            .as_ref()
            .map_or(0..0, |stretcher| stretcher.stream.next_block());
        if self.bypassed() {
            return 0..block.len();
        }
        block
    }

    pub fn reserve(&mut self, frames: usize) {
        self.prepare(frames);
    }

    fn prepare(&mut self, frames: usize) {
        if self
            .stretcher
            .as_ref()
            .is_none_or(|stretcher| stretcher.length < frames)
        {
            self.cursor = None;
            self.stretcher = Some(Stretcher::new(self.channels, self.sample_rate, frames));
        }
        let (semitones, formants) = (self.semitones, self.formants);
        if let Some(stretcher) = self.stretcher.as_mut() {
            if stretcher.prepared
                && (stretcher.semitones != semitones || stretcher.formants != formants)
            {
                self.cursor = None;
            }
            if stretcher.semitones != semitones {
                stretcher.stream.set_semitones(semitones);
                stretcher.semitones = semitones;
            }
            if stretcher.formants != formants {
                stretcher.stream.set_keep_formants(formants);
                stretcher.formants = formants;
            }
        }
    }

    fn goes_on(&self, input_frame: i64) -> Option<Cursor> {
        let head_offset = self.stretcher.as_ref()?.head_offset(self.pace);
        self.cursor.filter(|cursor| {
            (input_frame - cursor.next_input).abs() <= CONTINUITY_FRAMES
                && (input_frame + head_offset - cursor.head).abs() <= CONTINUITY_FRAMES
        })
    }

    pub fn follow_turn(&mut self, input_frame: i64, span: i64) {
        let turned = |next: i64| {
            let jump = next - input_frame;
            jump.abs() > CONTINUITY_FRAMES && (jump - span).abs() <= CONTINUITY_FRAMES
        };
        if self.copied.is_some_and(turned) {
            self.copied = Some(input_frame);
        }
        if let Some(cursor) = self.cursor.filter(|cursor| turned(cursor.next_input)) {
            self.cursor = Some(Cursor {
                head: cursor.head - (cursor.next_input - input_frame),
                next_input: input_frame,
            });
        }
    }

    pub fn leave(&mut self) {
        self.cursor = None;
        self.copied = None;
        if self
            .stretcher
            .as_ref()
            .is_some_and(|stretcher| stretcher.start.is_none())
        {
            self.reset(Start::AtOnce);
        }
    }

    pub fn rest(&mut self, input_frame: i64, fill: Fill<'_>) {
        if self.bypassed() {
            self.leave();
            return;
        }
        let going = self.goes_on(input_frame).is_some();
        let (semitones, formants) = (self.semitones, self.formants);
        if let Some(stretcher) = self.stretcher.as_mut().filter(|stretcher| {
            going && stretcher.semitones == semitones && stretcher.formants == formants
        }) {
            stretcher.stream.work_ahead();
            return;
        }
        self.reset(Start::AtOnce);
        self.prepare(0);
        let pace = self.pace;
        self.cursor = self.stretcher.as_mut().map(|stretcher| {
            let cursor = stretcher.prime(input_frame, pace, fill);
            stretcher.prepared = true;
            cursor
        });
    }

    pub fn work(&mut self, queued: Queued) {
        if let Some(stretcher) = &mut self.stretcher {
            stretcher.stream.work(queued);
        }
    }

    pub fn advance(&mut self, frames: usize) -> usize {
        if self.bypassed() {
            self.leave();
            return frames;
        }
        usize::try_from(self.heard.count(frames, self.pace.heard)).unwrap_or(0)
    }

    pub fn process(&mut self, output: &mut [f32], input_frame: i64, fill: Fill<'_>) -> usize {
        let frames = output.len() / self.channels;
        if self.bypassed() {
            self.leave();
            fill(Block {
                samples: output,
                stride: frames,
                offset: 0,
                count: frames,
            });
            self.copied = Some(input_frame + i64::try_from(frames).unwrap_or(0));
            return frames;
        }
        let copied = self
            .copied
            .take()
            .filter(|next| (next - input_frame).abs() <= CONTINUITY_FRAMES);
        let pace = self.pace;
        let heard = self.heard.count(frames, pace.heard);
        let passed = usize::try_from(heard).unwrap_or(0);
        let most = self
            .taken
            .after(StretchStream::most_input(frames), pace.taken);
        self.prepare(frames.max(most));
        let going = self.goes_on(input_frame);
        let Some(stretcher) = self.stretcher.as_mut() else {
            return passed;
        };
        if going.is_none() && stretcher.prepared {
            stretcher.reset(Start::AtOnce);
        }
        stretcher.prepared = false;
        let cursor = match (going, copied) {
            (Some(cursor), _) => cursor,
            (None, Some(next)) => stretcher.go_on_after_copy(next, input_frame, fill),
            (None, None) => stretcher.prime(input_frame, pace, fill),
        };
        let taken = self
            .taken
            .count(stretcher.stream.input_frames(frames), pace.taken);
        let count = usize::try_from(taken).unwrap_or(0);
        stretcher.clear_input(count);
        fill(Block {
            samples: &mut stretcher.input,
            stride: stretcher.length,
            offset: cursor.head - input_frame,
            count,
        });
        stretcher.stream.set_rate(pace.taken);
        stretcher.stream.process(
            &Planar {
                samples: &stretcher.input,
                stride: stretcher.length,
                frames: count,
            },
            &mut PlanarMut {
                samples: &mut stretcher.output,
                stride: stretcher.length,
                frames,
            },
        );
        self.cursor = Some(Cursor {
            head: cursor.head + taken,
            next_input: input_frame + heard,
        });
        for channel in 0..self.channels {
            let from = channel * stretcher.length;
            output[channel * frames..(channel + 1) * frames]
                .copy_from_slice(&stretcher.output[from..from + frames]);
        }
        passed
    }
}
