use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use musetric_dsp::{
    CHANNELS,
    cancel::{Take, Workers, take_out_song},
    gap::Gap,
};

use crate::{
    output::SAMPLE_RATE,
    take::{TakeReport, TakeStore},
};

#[derive(Clone, Debug, PartialEq)]
pub struct LoopTry {
    pub start_frame: u32,
    pub samples: Arc<[f32]>,
}

pub trait LoopTryPage: Send {
    fn show(&self, start_frame: u32, offset: u32, samples: &[f32]);

    fn ended(self: Box<Self>, held: Option<&LoopTry>, report: TakeReport);
}

#[derive(Default)]
struct Held {
    tries: HashMap<String, LoopTry>,
    played: HashMap<String, Vec<f32>>,
    laid: Vec<String>,
    let_go: HashSet<String>,
}

#[derive(Default)]
pub struct LoopTries(Mutex<Held>);

impl LoopTries {
    #[must_use]
    pub fn record(self: &Arc<Self>, id: String, page: Box<dyn LoopTryPage>) -> Box<dyn TakeStore> {
        Box::new(Singing {
            tries: Arc::clone(self),
            id,
            page,
            sung: Mutex::default(),
        })
    }

    #[must_use]
    pub fn find(&self, id: &str) -> Option<LoopTry> {
        lock(&self.0).tries.get(id).cloned()
    }

    #[must_use]
    pub fn take_played(&self, id: &str) -> Option<Vec<f32>> {
        lock(&self.0).played.remove(id)
    }

    pub fn clean(&self, id: &str, workers: &dyn Workers) {
        let (Some(held), Some(played)) = (self.find(id), self.take_played(id)) else {
            return;
        };
        workers.begin();
        let take = Take {
            sung: &held.samples,
            played: played.as_chunks().0,
            sample_rate: SAMPLE_RATE,
            hint: None,
        };
        let cleaned = take_out_song(&take, workers).take;
        if let Some(kept) = lock(&self.0).tries.get_mut(id) {
            kept.samples = cleaned.into();
        }
    }

    pub fn keep(&self, ids: &[String]) {
        let mut held = lock(&self.0);
        let Held {
            tries,
            played,
            laid,
            let_go,
        } = &mut *held;
        let_go.clear();
        played.retain(|id, _| ids.contains(id));
        tries.retain(|id, _| {
            if ids.contains(id) {
                return true;
            }
            let still_laid = laid.contains(id);
            if still_laid {
                let_go.insert(id.clone());
            }
            still_laid
        });
    }

    pub fn lay(&self, ids: &[String]) {
        let mut held = lock(&self.0);
        let Held {
            tries,
            laid,
            let_go,
            ..
        } = &mut *held;
        *laid = ids.to_vec();
        let_go.retain(|id| {
            let still_laid = ids.contains(id);
            if !still_laid {
                tries.remove(id);
            }
            still_laid
        });
    }
}

#[derive(Default)]
struct Sung {
    start_frame: u32,
    samples: Vec<f32>,
    played: Vec<f32>,
}

impl Sung {
    fn write(&mut self, (start_frame, offset): (u32, u32), samples: &[f32]) {
        let Some(&after) = samples.first() else {
            return;
        };
        if self.samples.is_empty() {
            self.start_frame = start_frame;
        }
        let reached = u32::try_from(self.samples.len()).unwrap_or(u32::MAX);
        let gap = Gap {
            frames: i64::from(offset.saturating_sub(reached)),
            before: self.samples.last().copied().unwrap_or(0.0),
            after,
        };
        self.samples
            .extend((0..gap.frames).map(|frame| gap.sample(frame)));
        self.samples.extend_from_slice(samples);
    }

    fn write_played(&mut self, offset: u32, samples: &[f32]) {
        let Ok(from) = usize::try_from(offset).map(|frames| frames * CHANNELS) else {
            return;
        };
        let end = from + samples.len();
        if self.played.len() < end {
            self.played.resize(end, 0.0);
        }
        self.played[from..end].copy_from_slice(samples);
    }
}

struct Singing {
    tries: Arc<LoopTries>,
    id: String,
    page: Box<dyn LoopTryPage>,
    sung: Mutex<Sung>,
}

impl TakeStore for Singing {
    fn write(&self, start_frame: u32, offset: u32, samples: Vec<f32>) {
        self.page.show(start_frame, offset, &samples);
        lock(&self.sung).write((start_frame, offset), &samples);
    }

    fn write_played(&self, _start_frame: u32, offset: u32, samples: Vec<f32>) {
        lock(&self.sung).write_played(offset, &samples);
    }

    fn unstored_frames(&self) -> u64 {
        0
    }

    fn is_open(&self) -> bool {
        true
    }

    fn finish(self: Box<Self>, report: TakeReport) {
        let Self {
            tries,
            id,
            page,
            sung,
        } = *self;
        let Sung {
            start_frame,
            samples,
            mut played,
        } = sung.into_inner().unwrap_or_else(PoisonError::into_inner);
        let held = (!samples.is_empty()).then(|| LoopTry {
            start_frame,
            samples: samples.into(),
        });
        if let Some(sound) = held.clone() {
            let mut kept_sound = lock(&tries.0);
            if !played.is_empty() {
                played.resize(sound.samples.len() * CHANNELS, 0.0);
                kept_sound.played.insert(id.clone(), played);
            }
            kept_sound.tries.insert(id, sound);
        }
        page.ended(held.as_ref(), report);
    }
}

fn lock<Value>(shared: &Mutex<Value>) -> MutexGuard<'_, Value> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use musetric_dsp::CHANNELS;

    use super::{Sung, lock};
    use crate::loop_tries::{LoopTries, LoopTry};

    fn held(samples: &[f32]) -> LoopTry {
        LoopTry {
            start_frame: 7,
            samples: samples.into(),
        }
    }

    #[test]
    fn bridges_the_frames_that_never_came() {
        let mut sung = Sung::default();
        sung.write((7, 0), &[0.5; 100]);
        sung.write((7, 1_100), &[-0.5; 100]);
        assert_eq!((sung.start_frame, sung.samples.len()), (7, 1_200));
        let is_sung = |sample: &f32| (sample.abs() - 0.5).abs() < f32::EPSILON;
        assert!(sung.samples[..100].iter().all(is_sung));
        assert!(sung.samples[1_100..].iter().all(is_sung));
        let steps = sung
            .samples
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs());
        let steepest = steps.fold(0.0, f32::max);
        assert!(steepest < 0.01, "a step of {steepest} clicks");
    }

    #[test]
    fn lays_the_song_beside_the_frames_it_was_heard_at() {
        let mut sung = Sung::default();
        sung.write_played(2, &[0.25, -0.25]);
        sung.write_played(1, &[0.5, -0.5]);
        assert_eq!(sung.played, [0.0, 0.0, 0.5, -0.5, 0.25, -0.25]);
    }

    #[test]
    fn cleans_a_try_once_of_the_song_played_beside_it() {
        let tries = LoopTries::default();
        let voice = [0.5; 960];
        for id in ["beside", "alone"] {
            lock(&tries.0).tries.insert(id.to_owned(), held(&voice));
        }
        let silence = vec![0.0; voice.len() * CHANNELS];
        lock(&tries.0).played.insert("beside".to_owned(), silence);
        for id in ["beside", "alone", "another"] {
            tries.clean(id, &1_usize);
        }
        let cleaned = tries.find("beside").expect("the try is still held");
        assert_eq!((cleaned.start_frame, cleaned.samples.len()), (7, 960));
        assert_eq!(tries.take_played("beside"), None);
        assert_eq!(tries.find("alone"), Some(held(&voice)));
        assert_eq!(tries.find("another"), None);
    }

    #[test]
    fn holds_the_tries_it_is_told_to_keep() {
        let tries = LoopTries::default();
        for id in ["first", "second"] {
            let mut kept_sound = lock(&tries.0);
            kept_sound.tries.insert(id.to_owned(), held(&[0.5]));
            kept_sound.played.insert(id.to_owned(), vec![0.25; 2]);
        }
        tries.keep(&["second".to_owned(), "another".to_owned()]);
        assert_eq!(tries.find("first"), None);
        assert_eq!(tries.find("second"), Some(held(&[0.5])));
        assert_eq!(tries.find("another"), None);
        assert_eq!(tries.take_played("first"), None);
        assert_eq!(tries.take_played("second"), Some(vec![0.25; 2]));
        assert_eq!(tries.take_played("second"), None);
    }

    #[test]
    fn holds_a_try_let_go_until_no_take_names_it() {
        let tries = LoopTries::default();
        for id in ["first", "second", "third"] {
            lock(&tries.0).tries.insert(id.to_owned(), held(&[0.5]));
        }
        let named = |ids: &[&str]| ids.iter().map(|&id| id.to_owned()).collect::<Vec<_>>();
        tries.lay(&named(&["first", "third"]));
        tries.keep(&named(&["second"]));
        assert_eq!(tries.find("first"), Some(held(&[0.5])));
        assert_eq!(tries.find("third"), Some(held(&[0.5])));
        tries.lay(&named(&["first", "second"]));
        assert_eq!(tries.find("first"), Some(held(&[0.5])));
        assert_eq!(tries.find("third"), None);
        tries.lay(&[]);
        assert_eq!(tries.find("first"), None);
        assert_eq!(tries.find("second"), Some(held(&[0.5])));
    }
}
