use super::{
    detector::click_band,
    frames::{to_f64, to_index, to_sample},
    schedule::{CLICK_COUNT, short_click},
};
use crate::render::js_round;

const WINDOW_SECONDS: f64 = 0.7;
const LATEST_ONSET_SECONDS: f64 = 0.6;
const CUT_LEAD_SECONDS: f64 = 0.001;
const CUT_SECONDS: f64 = 0.02;
const EDGE_SECONDS: f64 = 0.02;
const RUN_GAP_SECONDS: f64 = 0.002;

#[derive(Clone, Debug, PartialEq)]
pub struct HeardClick {
    pub sound: Vec<f32>,
    pub onset: f64,
}

fn energy(sound: &[f32]) -> f64 {
    sound.iter().map(|sample| f64::from(*sample).powi(2)).sum()
}

fn peak(sound: &[f32]) -> f64 {
    sound
        .iter()
        .map(|sample| f64::from(sample.abs()))
        .fold(0.0, f64::max)
}

fn scale(sound: &mut [f32], factor: f64) {
    for sample in sound {
        *sample = to_sample(f64::from(*sample) * factor);
    }
}

fn add_from(sum: &mut [f32], from: f64, input: &[f32]) {
    let length = to_f64(sum.len());
    for (index, sample) in input.iter().enumerate() {
        let at = from + to_f64(index);
        if at >= 0.0 && at < length {
            sum[to_index(at)] += sample;
        }
    }
}

pub(super) struct Windows {
    sample_rate: f64,
    starts: [f64; CLICK_COUNT],
    sum: Vec<f32>,
}

impl Windows {
    pub(super) fn new(sample_rate: f64) -> Self {
        Self {
            sample_rate,
            starts: [f64::INFINITY; CLICK_COUNT],
            sum: vec![0.0; to_index(js_round(WINDOW_SECONDS * sample_rate))],
        }
    }

    pub(super) fn start(&mut self, starts: [f64; CLICK_COUNT]) {
        self.starts = starts;
        self.sum.fill(0.0);
    }

    pub(super) fn add(&mut self, frame: f64, input: &[f32]) {
        for start in self.starts {
            add_from(&mut self.sum, frame - start, input);
        }
    }

    pub(super) fn cut(&self, onset: f64) -> HeardClick {
        let lead = js_round(CUT_LEAD_SECONDS * self.sample_rate).min(onset);
        let length = to_index(js_round(CUT_SECONDS * self.sample_rate));
        let from = to_index(onset - lead);
        let mut sound: Vec<f32> = self
            .sum
            .iter()
            .skip(from)
            .take(length)
            .enumerate()
            .map(|(index, sample)| {
                let rises = (to_f64(index + 1) / (lead + 1.0)).min(1.0);
                let falls = 1.0 - to_f64(index) / to_f64(length);
                to_sample(f64::from(*sample) * rises * falls * falls)
            })
            .collect();
        let click = short_click(self.sample_rate);
        let alike: f64 = sound
            .iter()
            .skip(to_index(lead))
            .zip(&click)
            .map(|(heard, played)| f64::from(*heard) * f64::from(*played))
            .sum();
        let loud = (energy(&click) / energy(&sound).max(f64::MIN_POSITIVE)).sqrt();
        let least = loud.min(1.0 / peak(&sound).max(f64::MIN_POSITIVE));
        scale(&mut sound, if alike < 0.0 { -least } else { least });
        HeardClick { sound, onset: lead }
    }

    pub(super) fn whole(&self) -> HeardClick {
        let edge = js_round(EDGE_SECONDS * self.sample_rate);
        let length = to_f64(self.sum.len());
        let mut sound: Vec<f32> = self
            .sum
            .iter()
            .enumerate()
            .map(|(index, sample)| {
                let at = to_f64(index);
                let open = (at / edge).min((length - at) / edge).min(1.0);
                to_sample(f64::from(*sample) * open)
            })
            .collect();
        let onset = self.loudest_onset();
        let loud = 1.0 / peak(&sound).max(f64::MIN_POSITIVE);
        scale(&mut sound, loud);
        HeardClick { sound, onset }
    }

    fn loudest_onset(&self) -> f64 {
        let mut band = click_band(self.sample_rate);
        let latest = to_index(js_round(LATEST_ONSET_SECONDS * self.sample_rate));
        let levels: Vec<f64> = self
            .sum
            .iter()
            .take(latest)
            .map(|sample| band.filter(f64::from(*sample)).abs())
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
        to_f64(first)
    }
}
