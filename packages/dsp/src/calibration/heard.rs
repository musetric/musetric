use std::f64::consts::{FRAC_PI_2, TAU};

use super::{
    clicks::mix,
    detector::click_band,
    frames::{to_f64, to_index, to_sample},
    purity::{is_click, tone_share},
    schedule::{
        CLICK_COUNT, CLICK_FREQUENCY, click, click_offset, first_click_frames, seconds, tone,
    },
};
use crate::render::js_round;

const WINDOW_SECONDS: f64 = 0.7;
const LATEST_ONSET_SECONDS: f64 = 0.6;
const RUN_GAP_SECONDS: f64 = 0.002;
const ROOM_BEFORE_SECONDS: f64 = 0.02;
const ROOM_UNDER_CLICK: f64 = 0.1;

#[derive(Clone, Debug, PartialEq)]
pub struct HeardClicks {
    pub sound: Vec<f32>,
    pub gain: f32,
    pub onset: f64,
    pub pace: f64,
}

impl HeardClicks {
    #[must_use]
    pub fn of_the_app(sample_rate: f64) -> Self {
        let onset = first_click_frames(sample_rate);
        let played = click(sample_rate);
        let last = onset + click_offset(CLICK_COUNT - 1, sample_rate);
        let mut sound = vec![0.0; to_index(last) + 2 * played.len()];
        for index in 0..CLICK_COUNT {
            let first = -onset - click_offset(index, sample_rate);
            mix(&played, 1.0, first, &mut sound);
        }
        Self {
            sound,
            gain: 1.0,
            onset,
            pace: 1.0,
        }
    }
}

fn energy(sound: &[f32]) -> f64 {
    sound.iter().map(|sample| f64::from(*sample).powi(2)).sum()
}

fn alike(heard: &[f32], played: &[f32]) -> f64 {
    heard
        .iter()
        .zip(played)
        .map(|(one, other)| f64::from(*one) * f64::from(*other))
        .sum()
}

type Phase = (f64, f64);

fn turned((cosine, sine): Phase, (by_cosine, by_sine): Phase) -> Phase {
    (
        cosine * by_cosine - sine * by_sine,
        sine * by_cosine + cosine * by_sine,
    )
}

fn angle(phases: impl Iterator<Item = Phase>) -> f64 {
    let (cosine, sine) = phases.fold((0.0, 0.0), |sum, one| (sum.0 + one.0, sum.1 + one.1));
    libm::atan2(sine, cosine)
}

struct Lateness {
    first: f64,
    between: f64,
}

fn lateness(heard: [&[f32]; CLICK_COUNT], played: &[f32], sample_rate: f64) -> Lateness {
    let quarter = tone(sample_rate, FRAC_PI_2);
    let phases = heard.map(|sound| (alike(sound, played), alike(sound, &quarter)));
    let between = angle(
        phases
            .windows(2)
            .map(|pair| turned(pair[1], (pair[0].0, -pair[0].1))),
    );
    let middle = to_f64(CLICK_COUNT / 2);
    let together = angle(phases.iter().enumerate().map(|(index, phase)| {
        let back = (middle - to_f64(index)) * between;
        turned(*phase, (libm::cos(back), libm::sin(back)))
    }));
    let frames = -sample_rate / CLICK_FREQUENCY / TAU;
    Lateness {
        first: (together - middle * between) * frames,
        between: between * frames,
    }
}

fn middle(mut values: [f64; CLICK_COUNT]) -> f64 {
    values.sort_by(f64::total_cmp);
    values[CLICK_COUNT / 2]
}

pub(super) struct Recorded {
    sample_rate: f64,
    from: f64,
    length: usize,
    sound: Vec<f32>,
}

impl Recorded {
    pub(super) fn new(sample_rate: f64) -> Self {
        let length = to_index(js_round(seconds() * sample_rate));
        Self {
            sample_rate,
            from: f64::INFINITY,
            length,
            sound: vec![0.0; length],
        }
    }

    pub(super) fn start(&mut self, first_click: f64) {
        self.from = first_click - first_click_frames(self.sample_rate);
        self.sound.clear();
        self.sound.resize(self.length, 0.0);
    }

    pub(super) fn add(&mut self, frame: f64, input: &[f32]) {
        let length = to_f64(self.sound.len());
        for (index, sample) in input.iter().enumerate() {
            let at = frame + to_f64(index) - self.from;
            if at >= 0.0 && at < length {
                self.sound[to_index(at)] = *sample;
            }
        }
    }

    fn after_click(&self, index: usize, after: f64) -> &[f32] {
        let at = first_click_frames(self.sample_rate) + click_offset(index, self.sample_rate);
        let from = to_index((at + after).max(0.0)).min(self.sound.len());
        &self.sound[from..]
    }

    pub(super) fn laid(&mut self, onset: f64) -> HeardClicks {
        let played = click(self.sample_rate);
        let before = to_f64(played.len()) + js_round(ROOM_BEFORE_SECONDS * self.sample_rate);
        let heard = |after: f64| -> [&[f32]; CLICK_COUNT] {
            std::array::from_fn(|index| {
                let sound = self.after_click(index, after);
                &sound[..sound.len().min(played.len())]
            })
        };
        let clicks = heard(onset);
        let wanted = energy(&played);
        let as_loud = (wanted / middle(clicks.map(energy)).max(f64::MIN_POSITIVE)).sqrt();
        let room = middle(heard(onset - before).map(energy));
        let quiet_room = (wanted * ROOM_UNDER_CLICK / room.max(f64::MIN_POSITIVE)).sqrt();
        let late = lateness(clicks, &played, self.sample_rate);
        HeardClicks {
            sound: std::mem::take(&mut self.sound),
            gain: to_sample(as_loud.min(quiet_room)),
            onset: first_click_frames(self.sample_rate) + onset + late.first,
            pace: 1.0 + late.between / click_offset(1, self.sample_rate),
        }
    }

    pub(super) fn guess(&self) -> Option<f64> {
        let mut sum = vec![0.0_f32; to_index(js_round(WINDOW_SECONDS * self.sample_rate))];
        for index in 0..CLICK_COUNT {
            for (all, sample) in sum.iter_mut().zip(self.after_click(index, 0.0)) {
                *all += sample;
            }
        }
        let mut band = click_band(self.sample_rate);
        let latest = to_index(js_round(LATEST_ONSET_SECONDS * self.sample_rate));
        for sample in &mut sum {
            *sample = to_sample(band.filter(f64::from(*sample)));
        }
        let levels: Vec<f64> = sum
            .iter()
            .take(latest)
            .map(|sample| f64::from(*sample).abs())
            .collect();
        let most = levels.iter().copied().fold(0.0, f64::max);
        let loudest = levels.iter().position(|level| *level >= most).unwrap_or(0);
        let gap = to_index(js_round(RUN_GAP_SECONDS * self.sample_rate));
        let mut first = loudest;
        for (index, level) in levels[..loudest].iter().enumerate().rev() {
            if first - index > gap {
                break;
            }
            if *level >= most / 2.0 {
                first = index;
            }
        }
        is_click(tone_share(&sum[first..], self.sample_rate)).then(|| to_f64(first))
    }
}
