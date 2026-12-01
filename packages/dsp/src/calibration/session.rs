use super::{
    analysis::{Outcome, Peak, Verdict, median, outcome, verdict, verdicts},
    detector::{Detector, Event, Start},
    schedule::{Schedule, click, schedule},
};

#[derive(Clone, Debug, PartialEq)]
pub struct Measured {
    pub peaks: Vec<Peak>,
    pub verdicts: Vec<Verdict>,
    pub outcome: Outcome,
    pub latency: Option<f64>,
}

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
    Done(Measured),
}

#[derive(Clone, Copy)]
struct Search {
    offset: f64,
    sample_rate: f64,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an offset into the click is a whole number from 0 up to its length"
)]
const fn to_index(value: f64) -> usize {
    value as usize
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

fn measure(peaks: &[Peak], search: Search) -> Measured {
    let shifted: Vec<Peak> = peaks
        .iter()
        .map(|peak| Peak {
            click_frame: peak.click_frame - search.offset,
            ..*peak
        })
        .collect();
    let found = outcome(&shifted, search.sample_rate);
    let latency = match &found {
        Outcome::Measured(frame_counts) => median(frame_counts),
        _ => None,
    };
    Measured {
        peaks: peaks.to_vec(),
        verdicts: verdicts(&shifted, search.sample_rate),
        outcome: found,
        latency,
    }
}

fn notice(event: &Event, peaks: &[Peak], search: Search) -> Notice {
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
        Event::Done => Notice::Done(measure(peaks, search)),
    }
}

pub struct Session {
    detector: Detector,
    click: Vec<f32>,
    schedule: Option<Schedule>,
    search: Search,
    notices: Vec<Notice>,
}

impl Default for Session {
    fn default() -> Self {
        Self::new()
    }
}

impl Session {
    #[must_use]
    pub const fn new() -> Self {
        Self {
            detector: Detector::new(),
            click: Vec::new(),
            schedule: None,
            search: Search {
                offset: 0.0,
                sample_rate: 0.0,
            },
            notices: Vec::new(),
        }
    }

    pub fn start(&mut self, now: f64, sample_rate: f64, search_offset: f64) {
        let planned = schedule(now, sample_rate);
        let click_frames = planned.click_frames.map(|frame| frame + search_offset);
        self.detector.start(&Start {
            click_frames: &click_frames,
            end_frame: planned.end_frame + search_offset,
            sample_rate,
        });
        self.click = click(sample_rate);
        self.schedule = Some(planned);
        self.search = Search {
            offset: search_offset,
            sample_rate,
        };
    }

    #[must_use]
    pub const fn schedule(&self) -> Option<&Schedule> {
        self.schedule.as_ref()
    }

    pub fn process(&mut self, frame: f64, input: Option<&[f32]>, output: &mut [f32]) {
        self.render(frame, output);
        self.detector.process(frame, input);
        let Self {
            detector,
            notices,
            search,
            ..
        } = self;
        detector.drain_events(|event, peaks| notices.push(notice(event, peaks, *search)));
    }

    fn render(&self, frame: f64, output: &mut [f32]) {
        output.fill(0.0);
        let Some(planned) = &self.schedule else {
            return;
        };
        for click_frame in planned.click_frames {
            add_click(&self.click, frame - click_frame, output);
        }
    }

    pub fn drain(&mut self, post: impl FnMut(&Notice)) {
        self.notices.iter().for_each(post);
        self.notices.clear();
    }
}
