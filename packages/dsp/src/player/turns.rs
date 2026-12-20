use std::collections::VecDeque;

const TURNS: usize = 64;

#[derive(Clone, Copy)]
pub(super) enum Turn<Run> {
    Hold,
    Go(Option<Run>),
}

struct Due<Run> {
    at: f64,
    turn: Turn<Run>,
}

pub(super) struct Turns<Run> {
    heard: f64,
    rolls: bool,
    writes: bool,
    next: Option<Run>,
    due: VecDeque<Due<Run>>,
}

impl<Run> Turns<Run> {
    pub(super) fn new() -> Self {
        Self {
            heard: 0.0,
            rolls: false,
            writes: false,
            next: None,
            due: VecDeque::with_capacity(TURNS),
        }
    }

    pub(super) fn restart(&mut self) {
        self.heard = 0.0;
        self.writes = false;
        self.next = None;
        self.due.clear();
    }

    pub(super) const fn heard(&self) -> f64 {
        self.heard
    }

    pub(super) const fn rolls(&self) -> bool {
        self.rolls
    }

    pub(super) const fn roll(&mut self, rolls: bool) -> bool {
        let turned = self.rolls != rolls;
        self.rolls = rolls;
        turned
    }

    pub(super) fn follow(&mut self, latency: f64) {
        let turn = if self.rolls {
            Turn::Go(self.next.take())
        } else {
            Turn::Hold
        };
        self.push(latency, turn);
    }

    pub(super) const fn waits(&self) -> bool {
        self.next.is_some()
    }

    pub(super) fn begin(&mut self, latency: f64, run: Run) {
        if self.rolls {
            self.push(latency, Turn::Go(Some(run)));
        } else {
            self.next = Some(run);
        }
    }

    fn push(&mut self, latency: f64, turn: Turn<Run>) {
        let at = self.heard + latency;
        self.due.push_back(Due { at, turn });
    }

    pub(super) fn stop_after(&mut self, frames: f64) {
        let end = self.heard + frames;
        self.rolls = false;
        self.due.retain(|due| due.at < end);
        let writes = self
            .due
            .back()
            .map_or(self.writes, |due| matches!(due.turn, Turn::Go(_)));
        if writes {
            self.push(frames, Turn::Hold);
        }
    }

    pub(super) fn take(&mut self) -> Option<Turn<Run>> {
        let heard = self.heard;
        let Due { turn, .. } = self.due.pop_front_if(|next| next.at <= heard)?;
        self.writes = matches!(turn, Turn::Go(_));
        Some(turn)
    }

    pub(super) const fn hear(&mut self) -> bool {
        self.heard += 1.0;
        self.writes
    }
}
