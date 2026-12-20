use super::{
    playhead::{PlayheadLine, Shape},
    range::{PlayRange, song_frame},
};
use crate::render::js_round;

const HISTORY: usize = 1_024;

#[derive(Clone, Copy, Default)]
struct Rendered {
    output_frame: f64,
    frame: f64,
    rate: f64,
}

struct History {
    entries: Vec<Rendered>,
    start: usize,
    size: usize,
}

impl History {
    fn new() -> Self {
        Self {
            entries: vec![Rendered::default(); HISTORY],
            start: 0,
            size: 0,
        }
    }

    const fn slot(&self, index: usize) -> usize {
        (self.start + index) % HISTORY
    }

    fn push(&mut self, entry: Rendered) {
        let next = self.slot(self.size);
        self.entries[next] = entry;
        if self.size < HISTORY {
            self.size += 1;
            return;
        }
        self.start = (self.start + 1) % HISTORY;
    }

    fn find(&self, output_frame: f64) -> Option<Rendered> {
        if self.size == 0 || output_frame < self.entries[self.slot(0)].output_frame {
            return None;
        }
        let (mut low, mut high) = (0, self.size - 1);
        while low < high {
            let middle = (low + high).div_ceil(2);
            if self.entries[self.slot(middle)].output_frame <= output_frame {
                low = middle;
            } else {
                high = middle - 1;
            }
        }
        Some(self.entries[self.slot(low)])
    }

    fn first(&self) -> Option<Rendered> {
        (self.size > 0).then(|| self.entries[self.slot(0)])
    }

    const fn clear(&mut self) {
        self.start = 0;
        self.size = 0;
    }
}

pub(super) struct Timeline {
    history: History,
    frame: f64,
    render_frame: f64,
    run_start_frame: f64,
    run_start_output_frame: Option<f64>,
    next_output_frame: f64,
    heard_output_frame: f64,
    heard_rate: f64,
    output_latency: f64,
    holding: bool,
}

#[derive(Clone, Copy)]
pub(super) struct Played {
    pub(super) output_frame: f64,
    pub(super) frames: usize,
    pub(super) processed: usize,
}

pub(super) struct Reading<'reading> {
    pub(super) revision: f64,
    pub(super) output_offset: Option<f64>,
    pub(super) frame_count: f64,
    pub(super) range: Option<&'reading PlayRange>,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

impl Timeline {
    pub(super) fn new() -> Self {
        Self {
            history: History::new(),
            frame: 0.0,
            render_frame: 0.0,
            run_start_frame: 0.0,
            run_start_output_frame: None,
            next_output_frame: 0.0,
            heard_output_frame: 0.0,
            heard_rate: 1.0,
            output_latency: 0.0,
            holding: false,
        }
    }

    pub(super) const fn frame(&self) -> f64 {
        self.frame
    }

    pub(super) const fn render_frame(&self) -> f64 {
        self.render_frame
    }

    pub(super) fn unheard_frames(&self) -> f64 {
        self.next_output_frame - js_round(self.heard_output_frame)
    }

    pub(super) fn pending_output_frames(&self) -> f64 {
        let started = self
            .run_start_output_frame
            .map_or(0.0, |start| self.next_output_frame - start);
        (self.output_latency - started).max(0.0)
    }

    pub(super) const fn set_output_latency(&mut self, frames: f64) {
        self.output_latency = frames;
    }

    pub(super) const fn begin(&mut self, frame: f64) {
        self.frame = frame;
        self.render_frame = frame;
        self.run_start_frame = frame;
        self.run_start_output_frame = None;
        self.holding = false;
        self.history.clear();
    }

    pub(super) fn refresh(&mut self, range: Option<&PlayRange>) {
        self.heard_output_frame = self.next_output_frame - self.output_latency;
        let found = self.history.find(self.heard_output_frame);
        let (Some(entry), Some(_)) = (found, self.run_start_output_frame) else {
            self.frame = self.run_start_frame;
            self.heard_output_frame = self
                .run_start_output_frame
                .unwrap_or(self.heard_output_frame);
            if let Some(first) = self.history.first() {
                self.heard_rate = first.rate;
            }
            return;
        };
        self.hear(entry, range);
    }

    pub(super) fn stand(&mut self, output_frame: f64, range: Option<&PlayRange>, recording: bool) {
        let Some(start) = self.run_start_output_frame else {
            return;
        };
        let mut stood = output_frame.min(self.next_output_frame);
        if recording {
            stood = stood.max(start);
        }
        let Some(entry) = self.history.find(stood) else {
            return;
        };
        self.heard_output_frame = stood;
        self.hear(entry, range);
    }

    fn hear(&mut self, entry: Rendered, range: Option<&PlayRange>) {
        let song =
            js_round(entry.frame + (self.heard_output_frame - entry.output_frame) * entry.rate);
        self.frame = song_frame(range, song);
        self.heard_rate = entry.rate;
    }

    fn start_quantum(&mut self, output_frame: f64, frames: usize) {
        self.next_output_frame = output_frame + frames_to_f64(frames);
        self.run_start_output_frame.get_or_insert(output_frame);
    }

    pub(super) fn hold(&mut self, output_frame: f64, frames: usize) {
        self.holding = true;
        self.start_quantum(output_frame, frames);
        self.history.push(Rendered {
            output_frame,
            frame: self.render_frame,
            rate: 0.0,
        });
    }

    pub(super) fn advance(&mut self, played: Played, range: Option<&PlayRange>) {
        let Played {
            output_frame,
            frames,
            processed,
        } = played;
        self.holding = false;
        self.start_quantum(output_frame, frames);
        self.history.push(Rendered {
            output_frame,
            frame: self.render_frame,
            rate: frames_to_f64(processed) / frames_to_f64(frames),
        });
        self.render_frame = song_frame(range, self.render_frame + frames_to_f64(processed));
        self.refresh(range);
    }

    pub(super) fn sound_end(&self, range: Option<&PlayRange>) -> f64 {
        let looped = range.and_then(PlayRange::looped);
        let (Some(span), Some(_)) = (looped, self.run_start_output_frame) else {
            return self.render_frame;
        };
        let ahead = (self.next_output_frame - self.heard_output_frame) * self.heard_rate;
        let length = span.to - span.from;
        let turns = js_round((self.frame + ahead - self.render_frame) / length);
        self.render_frame + turns.max(0.0) * length
    }

    pub(super) fn read(&self, reading: &Reading<'_>) -> PlayheadLine {
        let range = reading.range;
        let end = match range {
            Some(bounds) if bounds.cycle => f64::INFINITY,
            Some(bounds) => bounds.end,
            None => reading.frame_count,
        };
        let sound_end = self.sound_end(range);
        PlayheadLine {
            shape: Shape::Heard,
            frame: self.frame,
            revision: reading.revision,
            output_frame: self.heard_output_frame,
            start_output_frame: self
                .run_start_output_frame
                .unwrap_or(self.heard_output_frame),
            rate: self.heard_rate,
            end_frame: if self.holding && sound_end >= self.frame {
                end.min(sound_end)
            } else {
                end
            },
            output_offset: reading.output_offset,
            loop_span: range.and_then(PlayRange::looped),
        }
    }
}
