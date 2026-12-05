use super::{ACCOMPANIMENT, ALL_STEMS, CHANNELS, Renderer, time_pitch::Start};

fn to_signed(frames: usize) -> i64 {
    i64::try_from(frames).unwrap_or(i64::MAX)
}

#[derive(Clone, Copy)]
pub(super) struct Passage {
    until: i64,
    length: i64,
}

impl Passage {
    #[expect(
        clippy::cast_precision_loss,
        reason = "a passage is a few thousand frames, far below the f32 mantissa"
    )]
    fn share(self, frame: i64) -> f32 {
        let passed = frame - self.until;
        if passed >= self.length {
            return 1.0;
        }
        let along = passed.max(0) as f32 / self.length as f32;
        along * along * along * (10.0 - along * (15.0 - along * 6.0))
    }

    pub(super) fn fade(self, samples: &mut [f32], rises: bool) {
        let frames = samples.len() / CHANNELS;
        let (rest, sign) = if rises { (0.0, 1.0) } else { (1.0, -1.0) };
        for channel in samples.chunks_exact_mut(frames) {
            for (frame, sample) in (0..).zip(channel) {
                *sample *= rest + sign * self.share(frame);
            }
        }
    }

    fn after(self, frames: usize) -> Option<Self> {
        let until = self.until - to_signed(frames);
        (until + self.length > 0).then_some(Self { until, ..self })
    }
}

#[derive(Clone, Copy)]
pub(super) struct Voice {
    pub(super) apart: bool,
    pub(super) passage: Option<Passage>,
    stretched: bool,
}

impl Voice {
    pub(super) const fn shifted_sounds(self) -> bool {
        self.apart || self.passage.is_some()
    }

    pub(super) fn own_fade(self) -> Option<Passage> {
        self.passage.filter(|_| !self.stretched)
    }

    pub(super) fn song_stems(self) -> u32 {
        if self.apart || self.own_fade().is_some() {
            ACCOMPANIMENT
        } else {
            ALL_STEMS
        }
    }
}

impl Renderer {
    const fn tune_lead(&mut self) {
        self.lead_shift = self.voice_shift();
        self.lead
            .set_semitones(self.target.transpose + self.lead_shift);
    }

    fn settle_voice(&mut self) -> Voice {
        self.tune_lead();
        let apart = self.lead_apart();
        if !apart {
            self.lead.leave();
        }
        Voice {
            apart,
            passage: None,
            stretched: !self.song.bypassed(),
        }
    }

    fn start_passage(&mut self) -> Voice {
        let apart = self.lead_apart();
        let song = self.song.comes_in();
        let mut until = song.start;
        if apart {
            self.tune_lead();
            self.lead.reset(Start::NextInterval);
            until = until.max(self.lead.comes_in().start);
        }
        self.song.refill();
        Voice {
            apart,
            passage: Some(Passage {
                until: to_signed(until),
                length: to_signed(song.len()),
            }),
            stretched: !self.song.bypassed(),
        }
    }

    pub(super) fn place_voice(&mut self) -> Voice {
        let apart = self.lead_apart();
        let stretched = !self.song.bypassed();
        let song_starts_over = self
            .voice
            .is_some_and(|voice| stretched && !voice.stretched);
        let placed = match self.voice {
            Some(voice) if voice.passage.is_some() && !song_starts_over => {
                Voice { stretched, ..voice }
            }
            Some(voice) if voice.passage.is_some() => {
                self.lead.reset(Start::AtOnce);
                self.settle_voice()
            }
            Some(voice) if voice.apart != apart && !song_starts_over => self.start_passage(),
            _ => self.settle_voice(),
        };
        self.voice = Some(placed);
        placed
    }

    pub(super) fn rest_voice(&mut self) -> Voice {
        if self
            .voice
            .take()
            .is_some_and(|voice| voice.passage.is_some())
        {
            self.refill();
        }
        self.settle_voice()
    }

    pub(super) fn advance_voice(&mut self, frames: usize) {
        if let Some(voice) = &mut self.voice {
            voice.passage = voice.passage.and_then(|passage| passage.after(frames));
        }
    }
}
