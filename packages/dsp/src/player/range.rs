use crate::page_mix::{LoopRange, wrap_loop};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Loop {
    pub from: f64,
    pub to: f64,
}

impl Loop {
    #[must_use]
    pub fn wrap(&self, frame: f64) -> f64 {
        wrap_loop(frame, self.from, self.to)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlayRange {
    pub(super) span: Loop,
    pub(super) cycle: bool,
    pub(super) end: f64,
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
    pub fn new(span: Loop, cycle: bool, stop: Option<f64>) -> Option<Self> {
        let finite =
            span.from.is_finite() && span.to.is_finite() && stop.is_none_or(f64::is_finite);
        if !finite || span.to <= span.from {
            return None;
        }
        let end = match stop {
            Some(at) if !cycle => span.to.min((span.from + 1.0).max(at)),
            _ => span.to,
        };
        Some(Self { span, cycle, end })
    }

    #[must_use]
    pub fn song_frame(&self, frame: f64) -> f64 {
        if self.cycle {
            self.span.wrap(frame)
        } else {
            frame
        }
    }

    #[must_use]
    pub const fn looped(&self) -> Option<Loop> {
        if self.cycle { Some(self.span) } else { None }
    }

    pub(super) const fn cycled(&self) -> Self {
        Self {
            span: self.span,
            cycle: true,
            end: self.span.to,
        }
    }

    pub(super) const fn clamp(&self, frame: f64) -> f64 {
        frame.max(self.span.from).min(self.span.to - 1.0)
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
