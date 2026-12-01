#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Motion {
    Stopped,
    Rolling,
    Held,
    Buffering,
}

impl Motion {
    #[must_use]
    pub const fn settle(self, playing: bool, held: bool, mounted: bool) -> Self {
        if !playing || !mounted {
            Self::Stopped
        } else if held {
            Self::Held
        } else if matches!(self, Self::Buffering) {
            Self::Buffering
        } else {
            Self::Rolling
        }
    }
}
