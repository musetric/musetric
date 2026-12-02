use super::{
    analysis::{Outcome, Peak, Verdict, outcome, verdict, verdicts},
    detector::{Detector, Event},
    frames::{to_f64, to_index},
    schedule::{Schedule, click, schedule},
};

const NOTICES_RESERVE: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub enum Notice {
    Level {
        click_index: Option<usize>,
        level: f64,
        quiet: f64,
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
    Failed,
}

fn add_click(click: &[f32], first: f64, output: &mut [f32]) {
    let length = to_f64(click.len());
    for (index, sample) in output.iter_mut().enumerate() {
        let at = first + to_f64(index);
        if at >= 0.0 && at < length {
            *sample += click[to_index(at)];
        }
    }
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
        Event::Failed => Notice::Failed,
    }
}

pub struct Session {
    sample_rate: f64,
    detector: Detector,
    click: Vec<f32>,
    schedule: Option<Schedule>,
    search_offset: f64,
    notices: Vec<Notice>,
}

impl Session {
    #[must_use]
    pub fn new(sample_rate: f64) -> Self {
        Self {
            sample_rate,
            detector: Detector::new(sample_rate),
            click: click(sample_rate),
            schedule: None,
            search_offset: 0.0,
            notices: Vec::with_capacity(NOTICES_RESERVE),
        }
    }

    pub fn start(&mut self, now: f64, search_offset: f64) {
        let planned = schedule(now, self.sample_rate);
        self.detector.start(
            planned.click_frames.map(|frame| frame + search_offset),
            planned.end_frame + search_offset,
        );
        self.schedule = Some(planned);
        self.search_offset = search_offset;
    }

    pub fn process(&mut self, frame: f64, input: Option<&[f32]>, output: &mut [f32]) {
        output.fill(0.0);
        if let Some(planned) = &self.schedule {
            for click_frame in planned.click_frames {
                add_click(&self.click, frame - click_frame, output);
            }
        }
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
