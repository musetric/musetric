const BANDS_PER_STAGE: usize = 256;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Stage {
    AnalysePrevious { channel: usize },
    SoundPrevious { channel: usize },
    Analyse { channel: usize },
    Rotate { channel: usize },
    StartOver { channel: usize },
    KeepMap,
    SumEnergy,
    SmoothEnergy,
    FindPeaks,
    Map,
    FindFormants,
    SmoothFormants,
    MoveFormants,
    Predict { channel: usize },
    Phases { from: usize, to: usize },
    Remember { channel: usize },
    Synthesise { channel: usize },
    WindowProduct,
}

impl Stage {
    const fn cost(self) -> usize {
        match self {
            Self::AnalysePrevious { .. } | Self::Analyse { .. } | Self::Synthesise { .. } => 62,
            Self::Predict { .. } => 38,
            Self::FindFormants | Self::MoveFormants => 28,
            Self::SmoothEnergy | Self::SmoothFormants | Self::FindPeaks => 21,
            Self::Phases { .. } => 16,
            Self::Map => 14,
            Self::Rotate { .. } | Self::KeepMap | Self::SumEnergy => 9,
            Self::SoundPrevious { .. }
            | Self::StartOver { .. }
            | Self::Remember { .. }
            | Self::WindowProduct => 3,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Spectrum {
    Kept,
    Next,
    WithPrevious,
    AfterCopy,
    Anew,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Pitch {
    Kept,
    Moved,
    MovedUnderFormants,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Block {
    pub(crate) channels: usize,
    pub(crate) bands: usize,
    pub(crate) spectrum: Spectrum,
    pub(crate) pitch: Pitch,
}

pub(crate) struct Schedule {
    stages: Vec<Stage>,
    next: usize,
    done: usize,
    total: usize,
}

impl Schedule {
    pub(crate) fn new(channels: usize, bands: usize) -> Self {
        let mut schedule = Self {
            stages: Vec::new(),
            next: 0,
            done: 0,
            total: 0,
        };
        schedule.plan(Block {
            channels,
            bands,
            spectrum: Spectrum::AfterCopy,
            pitch: Pitch::MovedUnderFormants,
        });
        schedule.clear();
        schedule
    }

    pub(crate) fn clear(&mut self) {
        self.stages.clear();
        self.next = 0;
        self.done = 0;
        self.total = 0;
    }

    fn each_channel(&mut self, channels: usize, stage: fn(usize) -> Stage) {
        self.stages.extend((0..channels).map(stage));
    }

    pub(crate) fn plan(&mut self, block: Block) {
        let Block {
            channels,
            bands,
            spectrum,
            pitch,
        } = block;
        self.clear();
        if matches!(spectrum, Spectrum::WithPrevious | Spectrum::AfterCopy) {
            self.each_channel(channels, |channel| Stage::AnalysePrevious { channel });
        }
        if spectrum == Spectrum::AfterCopy {
            self.each_channel(channels, |channel| Stage::SoundPrevious { channel });
        }
        if spectrum != Spectrum::Kept {
            self.each_channel(channels, |channel| Stage::Analyse { channel });
            self.each_channel(
                channels,
                if spectrum == Spectrum::Anew {
                    |channel| Stage::StartOver { channel }
                } else {
                    |channel| Stage::Rotate { channel }
                },
            );
        }
        if pitch == Pitch::Kept {
            self.stages.push(Stage::KeepMap);
        } else {
            self.stages.extend([
                Stage::SumEnergy,
                Stage::SmoothEnergy,
                Stage::SmoothEnergy,
                Stage::FindPeaks,
                Stage::Map,
            ]);
        }
        if pitch == Pitch::MovedUnderFormants {
            self.stages.extend([
                Stage::FindFormants,
                Stage::SmoothFormants,
                Stage::SmoothFormants,
                Stage::MoveFormants,
            ]);
        }
        self.each_channel(channels, |channel| Stage::Predict { channel });
        self.stages.extend(
            (0..bands)
                .step_by(BANDS_PER_STAGE)
                .map(|from| Stage::Phases {
                    from,
                    to: bands.min(from + BANDS_PER_STAGE),
                }),
        );
        if spectrum != Spectrum::Kept {
            self.each_channel(channels, |channel| Stage::Remember { channel });
        }
        self.each_channel(channels, |channel| Stage::Synthesise { channel });
        self.stages.push(Stage::WindowProduct);
        self.total = self.stages.iter().map(|stage| stage.cost()).sum();
    }

    pub(crate) fn due(&mut self, passed: usize, interval: usize) -> Option<Stage> {
        let stage = *self.stages.get(self.next)?;
        let cost = stage.cost();
        if (2 * self.done + cost) * interval > 2 * self.total * passed {
            return None;
        }
        self.next += 1;
        self.done += cost;
        #[cfg(test)]
        spent::add(cost);
        Some(stage)
    }
}

#[cfg(test)]
pub(crate) mod spent {
    use std::cell::Cell;

    thread_local! {
        static SPENT: Cell<usize> = const { Cell::new(0) };
    }

    pub(super) fn add(cost: usize) {
        SPENT.set(SPENT.get() + cost);
    }

    pub(crate) fn take() -> usize {
        SPENT.take()
    }
}
