use crate::page_mix::LoopRange;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Loop {
    pub from: f64,
    pub to: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlayRange {
    pub span: Loop,
    pub cycle: bool,
    pub end: f64,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a frame of a range is far below i64::MAX, and the renderer reads whole frames"
)]
const fn whole_frame(frame: f64) -> i64 {
    frame as i64
}

impl PlayRange {
    #[must_use]
    pub fn new(span: Loop, cycle: bool, stop: Option<f64>) -> Self {
        let end = match stop {
            Some(at) if !cycle => span.to.min((span.from + 1.0).max(at)),
            _ => span.to,
        };
        Self { span, cycle, end }
    }

    #[must_use]
    pub fn song_frame(&self, frame: f64) -> f64 {
        if !self.cycle || frame < self.span.to {
            return frame;
        }
        self.span.from + (frame - self.span.from) % (self.span.to - self.span.from)
    }

    #[must_use]
    pub const fn looped(&self) -> Option<Loop> {
        if self.cycle { Some(self.span) } else { None }
    }

    #[must_use]
    pub const fn rendered(&self) -> LoopRange {
        LoopRange {
            from: whole_frame(self.span.from),
            to: whole_frame(self.span.to),
            end: whole_frame(self.end),
            cycle: self.cycle,
        }
    }
}

pub(super) fn song_frame(range: Option<&PlayRange>, frame: f64) -> f64 {
    range.map_or(frame, |bounds| bounds.song_frame(frame))
}

pub(super) fn take_frame(range: Option<&PlayRange>, frame: f64, recording: bool) -> Option<f64> {
    let song = song_frame(range, frame);
    let past_end = range.is_some_and(|bounds| song >= bounds.end);
    (!recording && !past_end).then_some(song)
}
