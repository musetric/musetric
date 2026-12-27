use super::{
    clicks::mix,
    frames::{to_f64, to_index, to_sample},
    heard::HeardClick,
    schedule::{CLICK_INTERVAL_SECONDS, short_click},
};
use crate::render::js_round;

const ROUND_LEVEL: f64 = 0.4;

#[derive(Clone, Copy, Debug)]
pub struct Beats {
    lead: f64,
    period: f64,
    begins: Option<f64>,
}

impl Beats {
    pub fn start(&mut self, now: f64) -> f64 {
        *self.begins.get_or_insert(now + self.lead)
    }

    #[must_use]
    pub fn begun(&self, frame: f64, length: usize) -> Option<usize> {
        let begins = self.begins?;
        let beat = ((frame - begins) / self.period).ceil().max(0.0);
        (begins + beat * self.period < frame + to_f64(length)).then(|| to_index(beat))
    }
}

pub struct RoundStart<'heard> {
    pub heard: Option<&'heard HeardClick>,
    pub gap: f64,
    pub lead: f64,
}

pub struct Round {
    played: Vec<f32>,
    heard: HeardClick,
    gap: f64,
    beats: Beats,
    next_beat: f64,
    heard_at: Option<f64>,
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
        let heard = start.heard.map_or_else(
            || HeardClick {
                sound: played.clone(),
                onset: 0.0,
            },
            |heard| HeardClick {
                sound: quieter(&heard.sound),
                onset: heard.onset,
            },
        );
        let gap = js_round(start.gap);
        let beats = Beats {
            lead: js_round(start.lead).max(heard.onset - gap),
            period: js_round(CLICK_INTERVAL_SECONDS * sample_rate),
            begins: None,
        };
        Self {
            played,
            heard,
            gap,
            beats,
            next_beat: 0.0,
            heard_at: None,
        }
    }

    #[must_use]
    pub const fn beats(&self) -> Beats {
        self.beats
    }

    #[must_use]
    pub fn beat(&self, frame: f64, length: usize) -> Option<usize> {
        self.beats.begun(frame, length)
    }

    pub fn lay(&mut self, gap: f64) {
        self.gap = js_round(gap);
    }

    pub fn add(&mut self, frame: f64, output: &mut [f32]) {
        let begins = self.beats.start(frame);
        let Beats { period, .. } = self.beats;
        let end = frame + to_f64(output.len());
        let beat = ((end - 1.0 - begins) / period).floor();
        if beat >= 0.0 {
            mix(&self.played, frame - begins - beat * period, output);
        }
        let first = begins + self.gap - self.heard.onset;
        self.next_beat = self.next_beat.max(((frame - first) / period).ceil());
        let due = first + self.next_beat * period;
        if due < end {
            self.heard_at = Some(due);
            self.next_beat += 1.0;
        }
        if let Some(heard_at) = self.heard_at {
            mix(&self.heard.sound, frame - heard_at, output);
        }
    }
}
