use std::ops::Range;

use crate::stretch::Queued;

const AT_ONCE_FRAMES: usize = 128;

#[derive(Clone, Copy)]
pub(crate) struct Entry {
    pub(crate) delay: usize,
    pub(crate) wait: usize,
    pub(crate) alone: usize,
}

#[derive(Clone, Copy)]
pub(crate) struct BlockClock {
    interval: usize,
    since_block: usize,
    until_block: usize,
    next_delay: usize,
    idle: usize,
    next_idle: usize,
}

impl BlockClock {
    pub(crate) const fn new(interval: usize) -> Self {
        Self {
            interval,
            since_block: usize::MAX,
            until_block: interval,
            next_delay: 0,
            idle: 0,
            next_idle: 0,
        }
    }

    pub(crate) const fn catching_up(interval: usize, delay: usize) -> Self {
        Self {
            interval,
            since_block: interval,
            until_block: interval,
            next_delay: delay,
            idle: 0,
            next_idle: AT_ONCE_FRAMES,
        }
    }

    pub(crate) const fn due(self) -> bool {
        self.since_block >= self.until_block
    }

    const fn next_entry(self) -> Entry {
        let hurried = self.interval.div_ceil(2);
        let rest = self.interval.saturating_sub(self.next_delay);
        Entry {
            delay: self.next_delay,
            wait: if rest > hurried { rest } else { hurried },
            alone: 0,
        }
    }

    pub(crate) const fn start_block(&mut self) -> Entry {
        let entry = self.next_entry();
        self.since_block = 0;
        self.until_block = entry.wait;
        self.next_delay = entry.delay + entry.wait - self.interval;
        self.idle = self.next_idle;
        self.next_idle = 0;
        entry
    }

    const fn extra_input(self) -> usize {
        (self.interval - self.until_block).saturating_sub(self.since_block)
    }

    pub(crate) const fn delay(self) -> usize {
        self.next_delay + self.extra_input()
    }

    pub(crate) const fn pass_frame(&mut self) -> usize {
        let taken = if self.extra_input() > 0 { 2 } else { 1 };
        self.since_block += 1;
        taken
    }

    pub(crate) fn input_frames(mut self, frames: usize) -> usize {
        if self.delay() == 0 {
            return frames;
        }
        (0..frames)
            .map(|_| {
                if self.due() {
                    self.start_block();
                }
                self.pass_frame()
            })
            .sum()
    }

    pub(crate) const fn next_block(self, block: usize) -> Range<usize> {
        let waits = self.until_block.saturating_sub(self.since_block);
        let Entry { delay, wait, .. } = self.next_entry();
        waits + wait..waits + block - delay
    }

    pub(crate) const fn progress(self, queued: Queued) -> (usize, usize) {
        (
            self.since_block.saturating_sub(queued.frames + self.idle),
            self.until_block.saturating_sub(queued.most + self.idle),
        )
    }
}
