use std::collections::VecDeque;

use super::time_pitch::frames_to_f64;

const TURNS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pace {
    pub taken: f64,
    pub heard: f64,
    pub skew: f64,
    pub settled: bool,
}

impl Pace {
    #[must_use]
    pub const fn steady(tempo: f64) -> Self {
        Self {
            taken: tempo,
            heard: tempo,
            skew: 0.0,
            settled: true,
        }
    }

    #[must_use]
    pub fn after(self, frames: usize) -> Self {
        Self {
            skew: (self.heard - self.taken).mul_add(-frames_to_f64(frames), self.skew),
            ..self
        }
    }

    #[must_use]
    pub const fn over(self, tempo: f64) -> Self {
        Self {
            taken: self.taken / tempo,
            heard: self.heard / tempo,
            skew: self.skew / tempo,
            settled: self.settled,
        }
    }
}

#[derive(Clone, Copy)]
struct Turn {
    tempo: f64,
    due: usize,
}

pub(super) struct Tempo {
    taken: f64,
    heard: f64,
    turns: VecDeque<Turn>,
}

impl Tempo {
    pub(super) fn new(tempo: f64) -> Self {
        Self {
            taken: tempo,
            heard: tempo,
            turns: VecDeque::with_capacity(TURNS),
        }
    }

    pub(super) fn settle(&mut self) {
        self.heard = self.taken;
        self.turns.clear();
    }

    pub(super) fn set(&mut self, tempo: f64) {
        self.taken = tempo;
        self.settle();
    }

    pub(super) fn turn(&mut self, tempo: f64, latency: usize) {
        if self.taken.to_bits() == tempo.to_bits() {
            return;
        }
        self.taken = tempo;
        let full = self.turns.len() == TURNS;
        match self.turns.back_mut() {
            Some(last) if full || last.due == latency => last.tempo = tempo,
            _ => self.turns.push_back(Turn {
                tempo,
                due: latency,
            }),
        }
    }

    fn skew(&self) -> f64 {
        let mut from = 0;
        let mut tempo = self.heard;
        let mut skew = 0.0;
        for turn in &self.turns {
            skew += frames_to_f64(turn.due - from) * (tempo - self.taken);
            from = turn.due;
            tempo = turn.tempo;
        }
        skew
    }

    pub(super) fn now(&self) -> Pace {
        Pace {
            taken: self.taken,
            heard: self.heard,
            skew: self.skew(),
            settled: self.turns.is_empty(),
        }
    }

    pub(super) fn pass(&mut self, frames: usize) -> Pace {
        let now = self.now();
        let mut heard = 0.0;
        let mut from = 0;
        while let Some(turn) = self.turns.pop_front_if(|turn| turn.due <= frames) {
            heard += frames_to_f64(turn.due - from) * self.heard;
            from = turn.due;
            self.heard = turn.tempo;
        }
        for turn in &mut self.turns {
            turn.due -= frames;
        }
        if from == 0 {
            return now;
        }
        heard += frames_to_f64(frames - from) * self.heard;
        Pace {
            heard: heard / frames_to_f64(frames),
            ..now
        }
    }
}
