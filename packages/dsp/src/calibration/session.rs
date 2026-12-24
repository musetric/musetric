use super::{
    analysis::{Outcome, Peak, Verdict, outcome, verdict, verdicts},
    clicks::Clicks,
    detector::{Detector, Event},
};

const NOTICES_RESERVE: usize = 64;
const NOT_FINITE: &str = "the input of the calibration is not finite";

#[derive(Clone, Debug, PartialEq)]
pub enum Notice {
    Level {
        click_index: Option<usize>,
        level: f64,
        quiet: Option<f64>,
    },
    Heard {
        click_index: usize,
        peak: Peak,
        verdict: Verdict,
    },
    Closed {
        click_index: usize,
        peak: Peak,
        verdict: Verdict,
    },
    Done {
        verdicts: Vec<Verdict>,
        outcome: Outcome,
    },
    Failed {
        reason: &'static str,
    },
}

fn notice(event: &Event, peaks: &[Peak], search_offset: f64, sample_rate: f64) -> Notice {
    match *event {
        Event::Level {
            click_index,
            level,
            quiet,
        } => Notice::Level {
            click_index,
            level,
            quiet,
        },
        Event::Heard { click_index, peak } => Notice::Heard {
            click_index,
            peak,
            verdict: verdict(&peak),
        },
        Event::Closed { click_index, peak } => Notice::Closed {
            click_index,
            peak,
            verdict: verdict(&peak),
        },
        Event::Done => {
            let played: Vec<Peak> = peaks
                .iter()
                .map(|peak| Peak {
                    click_frame: peak.click_frame - search_offset,
                    ..*peak
                })
                .collect();
            Notice::Done {
                verdicts: verdicts(&played, sample_rate),
                outcome: outcome(&played, sample_rate),
            }
        }
        Event::Failed => Notice::Failed { reason: NOT_FINITE },
    }
}

pub struct Session {
    sample_rate: f64,
    detector: Detector,
    clicks: Clicks,
    search_offset: f64,
    notices: Vec<Notice>,
}

impl Session {
    #[must_use]
    pub fn new(sample_rate: f64) -> Self {
        Self {
            sample_rate,
            detector: Detector::new(sample_rate),
            clicks: Clicks::new(sample_rate),
            search_offset: 0.0,
            notices: Vec::with_capacity(NOTICES_RESERVE),
        }
    }

    pub fn start(&mut self, now: f64, search_offset: f64) {
        let planned = self.clicks.start(now);
        self.detector.start(
            planned.click_frames.map(|frame| frame + search_offset),
            planned.end_frame + search_offset,
        );
        self.search_offset = search_offset;
    }

    pub fn process(&mut self, frame: f64, input: Option<&[f32]>, output: &mut [f32]) {
        output.fill(0.0);
        self.clicks.add(frame, output);
        self.detector.process(frame, input);
        let Self {
            detector,
            notices,
            search_offset,
            sample_rate,
            ..
        } = self;
        detector.drain_events(|event, peaks| {
            notices.push(notice(event, peaks, *search_offset, *sample_rate));
        });
    }

    pub fn drain(&mut self, post: impl FnMut(&Notice)) {
        self.notices.iter().for_each(post);
        self.notices.clear();
    }
}
