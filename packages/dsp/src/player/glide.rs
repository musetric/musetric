use super::playhead::PlayheadLine;

#[derive(Clone, Copy)]
struct Run {
    line: PlayheadLine,
    moving: PlayheadLine,
    stop_output_frame: f64,
}

#[derive(Clone, Copy)]
pub(super) enum Step {
    Moving(PlayheadLine),
    Ended,
}

pub(super) struct Glide {
    run: Option<Run>,
}

impl Glide {
    pub(super) const fn new() -> Self {
        Self { run: None }
    }

    pub(super) const fn active(&self) -> bool {
        self.run.is_some()
    }

    pub(super) const fn clear(&mut self) {
        self.run = None;
    }

    pub(super) fn start(
        &mut self,
        heard: PlayheadLine,
        sound_end: f64,
        stop_output_frame: f64,
    ) -> Option<PlayheadLine> {
        let end_frame = heard.end_frame.min(sound_end);
        if heard.rate <= 0.0 || end_frame <= heard.frame {
            self.run = None;
            return None;
        }
        let line = PlayheadLine { end_frame, ..heard };
        self.run = Some(Run {
            line,
            moving: line,
            stop_output_frame,
        });
        Some(line)
    }

    pub(super) fn advance(&mut self, output_frame: f64) -> Option<Step> {
        let run = self.run.as_mut()?;
        let Run {
            line,
            stop_output_frame,
            ..
        } = *run;
        let heard_output_frame = line.output_frame + (output_frame - stop_output_frame);
        let frame = line.frame + (heard_output_frame - line.output_frame) * line.rate;
        if frame >= line.end_frame {
            self.run = None;
            return Some(Step::Ended);
        }
        run.moving.frame = frame;
        run.moving.output_frame = heard_output_frame;
        Some(Step::Moving(run.moving))
    }

    pub(super) fn seek(&mut self, frame: f64, revision: f64) {
        if self.run.is_some_and(|run| {
            run.line.end_frame.to_bits() != frame.to_bits()
                || run.line.revision.to_bits() != revision.to_bits()
        }) {
            self.run = None;
        }
    }
}
