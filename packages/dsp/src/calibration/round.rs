use super::{
    clicks::mix,
    frames::{to_f64, to_sample},
    heard::HeardClick,
    schedule::short_click,
};
use crate::render::js_round;

const ROUND_LEVEL: f64 = 0.4;

#[derive(Clone, Copy, Debug)]
pub struct RoundSpan {
    lead: f64,
    length: f64,
    begins: Option<f64>,
}

impl RoundSpan {
    pub fn start(&mut self, now: f64) -> f64 {
        *self.begins.get_or_insert(now + self.lead)
    }

    #[must_use]
    pub fn begins_in(&self, frame: f64, length: usize) -> bool {
        self.begins
            .is_some_and(|begins| begins >= frame && begins < frame + to_f64(length))
    }

    #[must_use]
    pub fn is_over(&self, frame: f64) -> bool {
        self.begins
            .is_some_and(|begins| frame >= begins + self.length)
    }
}

pub struct RoundStart<'heard> {
    pub heard: Option<&'heard HeardClick>,
    pub gap: f64,
    pub lead: f64,
}

pub struct Round {
    played: Vec<f32>,
    heard: Vec<f32>,
    heard_from: f64,
    span: RoundSpan,
}

impl Round {
    #[must_use]
    pub fn new(sample_rate: f64, start: &RoundStart<'_>) -> Self {
        let quieter = |sound: &[f32]| -> Vec<f32> {
            sound
                .iter()
                .map(|sample| to_sample(f64::from(*sample) * ROUND_LEVEL))
                .collect()
        };
        let played = quieter(&short_click(sample_rate));
        let (heard, onset) = start.heard.map_or_else(
            || (played.clone(), 0.0),
            |heard| (quieter(&heard.sound), heard.onset),
        );
        let heard_from = js_round(start.gap) - onset;
        let span = RoundSpan {
            lead: js_round(start.lead).max(-heard_from),
            length: to_f64(played.len()).max(heard_from + to_f64(heard.len())),
            begins: None,
        };
        Self {
            played,
            heard,
            heard_from,
            span,
        }
    }

    #[must_use]
    pub const fn span(&self) -> RoundSpan {
        self.span
    }

    pub fn add(&mut self, frame: f64, output: &mut [f32]) {
        let begins = self.span.start(frame);
        mix(&self.played, frame - begins, output);
        mix(&self.heard, frame - begins - self.heard_from, output);
    }
}
