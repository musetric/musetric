use std::f64::consts::PI;

use crate::{
    page_mix::LoopRange,
    render::{CHANNELS, js_round},
};

const REGULAR_FREQUENCY: f64 = 880.0;
const ACCENT_FREQUENCY: f64 = 1_320.0;
const CLICK_SECONDS: f64 = 0.05;
const ENVELOPE_TAU_SECONDS: f64 = 0.015;
const TICK_LIMIT: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Span {
    pub from: f64,
    pub to: f64,
    pub range: Option<LoopRange>,
}

#[derive(Clone, Copy, Default)]
struct Tick {
    start: usize,
    elapsed: u32,
    remaining: u32,
    frequency: f64,
    gain: f64,
}

struct Segment {
    from: f64,
    to: f64,
    start: usize,
    frames: usize,
}

pub struct Metronome {
    sample_rate: f64,
    click_frames: u32,
    envelope_tau: f64,
    beats: Vec<i32>,
    downbeats: Vec<u8>,
    enabled: bool,
    volume: f64,
    next_beat: usize,
    ticks: [Tick; TICK_LIMIT],
    tick_count: usize,
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a click lasts 50 ms, a few thousand frames at any rate of the output"
)]
fn click_frames(sample_rate: f64) -> u32 {
    js_round(sample_rate * CLICK_SECONDS) as u32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn whole_to_f64(whole: usize) -> f64 {
    whole as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a frame of a range is a whole number far below the f64 mantissa"
)]
const fn frame_to_f64(frame: i64) -> f64 {
    frame as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a whole offset into a quantum lies between 0 and the frames of the quantum"
)]
const fn to_offset(whole: f64) -> usize {
    whole as usize
}

fn song_frame(range: &LoopRange, frame: f64) -> f64 {
    let (from, to) = (frame_to_f64(range.from), frame_to_f64(range.to));
    if !range.cycle || frame < to {
        return frame;
    }
    from + (frame - from) % (to - from)
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "an output sample is an f32, which the sum of a sample and a click rounds to"
)]
fn add_to_channels(output: &mut [f32], frames: usize, at: usize, value: f64) {
    for channel in output.chunks_exact_mut(frames) {
        channel[at] = (f64::from(channel[at]) + value) as f32;
    }
}

impl Tick {
    fn value(&self, sample_rate: f64, envelope_tau: f64) -> f64 {
        let elapsed = f64::from(self.elapsed);
        let phase = elapsed * self.frequency * 2.0 * PI / sample_rate;
        let envelope = libm::exp(-elapsed / envelope_tau);
        libm::sin(phase) * self.gain * envelope
    }
}

impl Metronome {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        let rate = f64::from(sample_rate);
        Self {
            sample_rate: rate,
            click_frames: click_frames(rate),
            envelope_tau: (rate * ENVELOPE_TAU_SECONDS).max(1.0),
            beats: Vec::new(),
            downbeats: Vec::new(),
            enabled: false,
            volume: 0.0,
            next_beat: 0,
            ticks: [Tick::default(); TICK_LIMIT],
            tick_count: 0,
        }
    }

    pub fn set_beats(&mut self, beats: Vec<i32>, downbeats: Vec<u8>) {
        self.beats = beats;
        self.downbeats = downbeats;
    }

    pub const fn set(&mut self, enabled: bool, volume: f64) {
        self.enabled = enabled;
        self.volume = volume;
    }

    pub fn seek(&mut self, frame: f64) {
        self.next_beat = self.beats.partition_point(|beat| f64::from(*beat) < frame);
    }

    pub const fn clear(&mut self) {
        self.tick_count = 0;
    }

    pub fn process(&mut self, span: &Span, output: &mut [f32]) {
        let frames = output.len() / CHANNELS;
        let Some(looped) = span.range.as_ref() else {
            self.trigger(&Segment {
                from: span.from,
                to: span.to,
                start: 0,
                frames,
            });
            self.render(output, frames);
            return;
        };
        let (range_from, range_to) = (frame_to_f64(looped.from), frame_to_f64(looped.to));
        let old = song_frame(looped, span.from);
        let new = song_frame(looped, span.to);
        let end = new.min(range_to);
        if new >= old {
            self.trigger(&Segment {
                from: old,
                to: end,
                start: 0,
                frames,
            });
            self.render(output, frames);
            return;
        }
        let before = range_to - old;
        let after = end - range_from;
        let split = to_offset(js_round(
            whole_to_f64(frames) * before / (before + after).max(1.0),
        ));
        self.trigger(&Segment {
            from: old,
            to: range_to,
            start: 0,
            frames: split,
        });
        self.seek(range_from);
        self.trigger(&Segment {
            from: range_from,
            to: end,
            start: split,
            frames: frames - split,
        });
        self.render(output, frames);
    }

    fn trigger(&mut self, segment: &Segment) {
        if !self.enabled || self.beats.is_empty() {
            return;
        }
        let advanced = segment.to - segment.from;
        if advanced <= 0.0 || segment.frames == 0 {
            return;
        }
        while let Some(beat) = self.beats.get(self.next_beat) {
            let beat_frame = f64::from(*beat);
            if beat_frame >= segment.to {
                break;
            }
            if beat_frame >= segment.from {
                let offset = to_offset(
                    ((beat_frame - segment.from) / advanced * whole_to_f64(segment.frames)).floor(),
                );
                self.push(segment.start + offset.min(segment.frames - 1));
            }
            self.next_beat += 1;
        }
    }

    fn push(&mut self, start: usize) {
        if self.tick_count == TICK_LIMIT {
            self.remove(0);
        }
        let accent = self
            .downbeats
            .get(self.next_beat)
            .is_some_and(|downbeat| *downbeat != 0);
        self.ticks[self.tick_count] = Tick {
            start,
            elapsed: 0,
            remaining: self.click_frames,
            frequency: if accent {
                ACCENT_FREQUENCY
            } else {
                REGULAR_FREQUENCY
            },
            gain: self.volume,
        };
        self.tick_count += 1;
    }

    fn remove(&mut self, index: usize) {
        self.ticks.copy_within(index + 1..self.tick_count, index);
        self.tick_count -= 1;
    }

    fn render(&mut self, output: &mut [f32], frames: usize) {
        for index in (0..self.tick_count).rev() {
            let tick = &mut self.ticks[index];
            let mut at = tick.start;
            while at < frames && tick.remaining > 0 {
                add_to_channels(
                    output,
                    frames,
                    at,
                    tick.value(self.sample_rate, self.envelope_tau),
                );
                tick.elapsed += 1;
                tick.remaining -= 1;
                at += 1;
            }
            tick.start = 0;
            if tick.remaining == 0 {
                self.remove(index);
            }
        }
    }
}
