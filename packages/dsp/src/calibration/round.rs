use std::borrow::Cow;

use super::{
    clicks::mix,
    frames::{to_f64, to_index, to_sample},
    heard::HeardClicks,
    schedule::{CLICK_COUNT, CLICK_FREQUENCY, click, click_offset},
};
use crate::render::js_round;

const EDGE_SECONDS: f64 = 0.02;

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
    pub heard: Option<&'heard HeardClicks>,
    pub gap: f64,
    pub lead: f64,
}

pub struct Round {
    clicks: [f64; CLICK_COUNT],
    played: Vec<f32>,
    played_gain: f32,
    heard: Heard,
    heard_gain: f32,
    span: RoundSpan,
}

struct Heard {
    sound: Vec<f32>,
    from: f64,
    pace: f64,
}

impl Heard {
    fn add(&self, gain: f32, first: f64, output: &mut [f32]) {
        let last = to_f64(self.sound.len()) - 1.0;
        for (index, sample) in output.iter_mut().enumerate() {
            let at = self.from + (first + to_f64(index)) * self.pace;
            if at >= 0.0 && at < last {
                let before = to_index(at.floor());
                let share = to_sample(at.fract());
                let heard = self.sound[before] * (1.0 - share) + self.sound[before + 1] * share;
                *sample += (heard * gain).clamp(-1.0, 1.0);
            }
        }
    }

    fn ends(&self) -> f64 {
        ((to_f64(self.sound.len()) - self.from) / self.pace).ceil()
    }
}

fn fade_ends(sound: &mut [f32], edge: usize) {
    let shares = (0..edge).map(|index| to_sample(to_f64(index) / to_f64(edge)));
    for (sample, share) in sound.iter_mut().zip(shares.clone()) {
        *sample *= share;
    }
    for (sample, share) in sound.iter_mut().rev().zip(shares) {
        *sample *= share;
    }
}

fn whole_waves(gap: f64, sample_rate: f64) -> f64 {
    js_round(gap * CLICK_FREQUENCY / sample_rate) * sample_rate / CLICK_FREQUENCY
}

fn peak(sound: &[f32]) -> f64 {
    sound
        .iter()
        .map(|sample| f64::from(sample.abs()))
        .fold(0.0, f64::max)
}

impl Round {
    #[must_use]
    pub fn new(sample_rate: f64, start: &RoundStart<'_>) -> Self {
        let clicks = std::array::from_fn(|index| click_offset(index, sample_rate));
        let played = click(sample_rate);
        let kept = start.heard.map_or_else(
            || Cow::Owned(HeardClicks::of_the_app(sample_rate)),
            Cow::Borrowed,
        );
        let edge = js_round(EDGE_SECONDS * sample_rate);
        let gap = whole_waves(start.gap, sample_rate);
        let lead = js_round(start.lead).max((edge - gap).ceil());
        let from = kept.onset - gap * kept.pace;
        let skipped = (from - lead * kept.pace).max(0.0).floor();
        let mut sound = kept.sound[to_index(skipped).min(kept.sound.len())..].to_vec();
        fade_ends(&mut sound, to_index(edge));
        let heard = Heard {
            sound,
            from: from - skipped,
            pace: kept.pace,
        };
        let alone = peak(&played);
        let together = clicks
            .map(|begins| {
                let mut both = played.clone();
                heard.add(kept.gain, begins, &mut both);
                peak(&both)
            })
            .into_iter()
            .fold(alone, f64::max);
        let played_gain = to_sample(alone / together);
        let last = clicks[CLICK_COUNT - 1] + to_f64(played.len());
        let span = RoundSpan {
            lead,
            length: last.max(heard.ends()),
            begins: None,
        };
        Self {
            clicks,
            played,
            played_gain,
            heard,
            heard_gain: kept.gain * played_gain,
            span,
        }
    }

    #[must_use]
    pub const fn span(&self) -> RoundSpan {
        self.span
    }

    pub fn add(&mut self, frame: f64, output: &mut [f32]) {
        let begins = self.span.start(frame);
        for click in self.clicks {
            let first = frame - begins - click;
            mix(&self.played, self.played_gain, first, output);
        }
        self.heard.add(self.heard_gain, frame - begins, output);
    }
}
