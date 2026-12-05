use std::{
    array, hint,
    sync::atomic::{AtomicI64, AtomicU64, Ordering, fence},
};

pub(crate) struct Latest<const WORDS: usize> {
    version: AtomicU64,
    words: [AtomicI64; WORDS],
}

impl<const WORDS: usize> Default for Latest<WORDS> {
    fn default() -> Self {
        Self {
            version: AtomicU64::new(0),
            words: array::from_fn(|_| AtomicI64::new(0)),
        }
    }
}

impl<const WORDS: usize> Latest<WORDS> {
    pub(crate) fn store(&self, words: [i64; WORDS]) {
        let version = self.version.load(Ordering::Relaxed);
        self.version.store(version + 1, Ordering::Relaxed);
        fence(Ordering::Release);
        for (slot, word) in self.words.iter().zip(words) {
            slot.store(word, Ordering::Relaxed);
        }
        self.version.store(version + 2, Ordering::Release);
    }

    pub(crate) fn load(&self) -> Option<[i64; WORDS]> {
        loop {
            let before = self.version.load(Ordering::Acquire);
            if before == 0 {
                return None;
            }
            let words = self
                .words
                .each_ref()
                .map(|slot| slot.load(Ordering::Relaxed));
            fence(Ordering::Acquire);
            if before.is_multiple_of(2) && self.version.load(Ordering::Relaxed) == before {
                return Some(words);
            }
            hint::spin_loop();
        }
    }
}
