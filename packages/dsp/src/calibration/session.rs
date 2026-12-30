use super::{
    analysis::{Outcome, Peak, Verdict, outcome, verdict, verdicts},
    clicks::Clicks,
    detector::{Detector, Event},
    heard::{HeardClicks, Recorded},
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
        guess: Option<f64>,
    },
    Failed {
        reason: &'static str,
    },
    RoundBegan,
    RoundOver,
}

fn done(
    peaks: &[Peak],
    recorded: &mut Recorded,
    search_offset: f64,
    sample_rate: f64,
) -> (Notice, Option<HeardClicks>) {
    let played: Vec<Peak> = peaks
        .iter()
        .map(|peak| Peak {
            click_frame: peak.click_frame - search_offset,
            ..*peak
        })
        .collect();
    let outcome = outcome(&played, sample_rate);
    let guess = match &outcome {
        Outcome::Unsteady | Outcome::Noisy => recorded.guess().map(|frames| frames + search_offset),
        Outcome::Measured { .. } | Outcome::Quiet | Outcome::Silent => None,
    };
    let late = match &outcome {
        Outcome::Measured { latency, .. } => Some(*latency),
        _ => guess,
    };
    let heard = late.map(|frames| recorded.laid(frames - search_offset));
    let notice = Notice::Done {
        verdicts: verdicts(&played, sample_rate),
        outcome,
        guess,
    };
    (notice, heard)
}

fn notice(event: &Event) -> Option<Notice> {
    Some(match *event {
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
        Event::Done => return None,
        Event::Failed => Notice::Failed { reason: NOT_FINITE },
    })
}

pub struct Session {
    sample_rate: f64,
    detector: Detector,
    clicks: Clicks,
    recorded: Recorded,
    heard: Option<HeardClicks>,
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
            recorded: Recorded::new(sample_rate),
            heard: None,
            search_offset: 0.0,
            notices: Vec::with_capacity(NOTICES_RESERVE),
        }
    }

    pub fn start(&mut self, now: f64, search_offset: f64) {
        let planned = self.clicks.start(now);
        let searched = planned.click_frames.map(|frame| frame + search_offset);
        self.detector
            .start(searched, planned.end_frame + search_offset);
        self.recorded.start(searched[0]);
        self.heard = None;
        self.search_offset = search_offset;
    }

    pub fn process(&mut self, frame: f64, input: Option<&[f32]>, output: &mut [f32]) {
        output.fill(0.0);
        self.clicks.add(frame, output);
        if let Some(samples) = input {
            self.recorded.add(frame, samples);
        }
        self.detector.process(frame, input);
        let Self {
            detector,
            notices,
            recorded,
            heard,
            search_offset,
            sample_rate,
            ..
        } = self;
        detector.drain_events(|event, peaks| {
            let told = notice(event).unwrap_or_else(|| {
                let (told, clicks) = done(peaks, recorded, *search_offset, *sample_rate);
                *heard = clicks;
                told
            });
            notices.push(told);
        });
    }

    pub const fn take_heard(&mut self) -> Option<HeardClicks> {
        self.heard.take()
    }

    pub fn drain(&mut self, post: impl FnMut(&Notice)) {
        self.notices.iter().for_each(post);
        self.notices.clear();
    }
}
