use super::range::Loop;

const PULSE_SECONDS: f64 = 1.0 / 15.0;
const LINE_TOLERANCE_FRAMES: f64 = 128.0;
const RATE_TOLERANCE: f64 = 0.02;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Shape {
    Held,
    Heard,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlayheadLine {
    pub shape: Shape,
    pub frame: f64,
    pub revision: f64,
    pub output_frame: f64,
    pub start_output_frame: f64,
    pub rate: f64,
    pub end_frame: f64,
    pub output_offset: Option<f64>,
    pub loop_span: Option<Loop>,
}

impl PlayheadLine {
    #[must_use]
    pub const fn held(frame: f64, revision: f64) -> Self {
        Self {
            shape: Shape::Held,
            frame,
            revision,
            output_frame: 0.0,
            start_output_frame: 0.0,
            rate: 0.0,
            end_frame: f64::INFINITY,
            output_offset: None,
            loop_span: None,
        }
    }

    fn start_heard(&self) -> bool {
        self.output_frame > self.start_output_frame
    }

    fn at(&self, output_frame: f64) -> f64 {
        let frame = self.frame + (output_frame - self.output_frame) * self.rate;
        self.loop_span.map_or(frame, |span| span.wrap(frame))
    }

    #[must_use]
    pub fn heard_at(&self, output_frame: f64) -> f64 {
        self.at(output_frame.max(self.start_output_frame))
            .min(self.end_frame)
    }

    fn continues(&self, next: &Self) -> bool {
        next.revision.to_bits() == self.revision.to_bits()
            && (next.rate - self.rate).abs() <= RATE_TOLERANCE
            && (next.rate == 0.0) == (self.rate == 0.0)
            && next.output_offset.map(f64::to_bits) == self.output_offset.map(f64::to_bits)
            && next.end_frame.to_bits() == self.end_frame.to_bits()
            && next.start_output_frame.to_bits() == self.start_output_frame.to_bits()
            && next.loop_span == self.loop_span
            && (self.at(next.output_frame) - next.frame).abs() <= LINE_TOLERANCE_FRAMES
    }
}

pub(super) struct Publisher {
    pulse_frames: f64,
    published: Option<PlayheadLine>,
    published_at: f64,
}

impl Publisher {
    pub(super) fn new(sample_rate: u32) -> Self {
        Self {
            pulse_frames: f64::from(sample_rate) * PULSE_SECONDS,
            published: None,
            published_at: 0.0,
        }
    }

    pub(super) const fn now(&mut self, line: PlayheadLine, at: f64) -> PlayheadLine {
        self.published = Some(line);
        self.published_at = at;
        line
    }

    pub(super) fn next(&mut self, line: PlayheadLine, at: f64) -> Option<PlayheadLine> {
        let Some(published) = self
            .published
            .filter(|published| published.continues(&line))
        else {
            return Some(self.now(line, at));
        };
        if line.start_heard() != published.start_heard() {
            let moved = PlayheadLine {
                output_frame: line.output_frame,
                frame: published.at(line.output_frame),
                ..published
            };
            return Some(self.now(moved, at));
        }
        if line.rate == 0.0 || at - self.published_at < self.pulse_frames {
            return None;
        }
        Some(self.now(line, at))
    }
}
