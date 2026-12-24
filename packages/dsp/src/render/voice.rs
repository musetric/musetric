use super::{ACCOMPANIMENT, ALL_STEMS, CHANNELS, Renderer, time_pitch::Start};

#[derive(Clone, Copy)]
pub(super) struct Passage {
    start: usize,
    length: usize,
    passed: usize,
}

impl Passage {
    #[expect(
        clippy::cast_precision_loss,
        reason = "a passage is a few thousand frames, far below the f32 mantissa"
    )]
    fn share(self, frame: usize) -> f32 {
        let along = (self.passed + frame).saturating_sub(self.start);
        if along >= self.length {
            return 1.0;
        }
        let part = along as f32 / self.length as f32;
        part * part * part * (10.0 - part * (15.0 - part * 6.0))
    }

    pub(super) fn fade(self, samples: &mut [f32], rises: bool) {
        let frames = samples.len() / CHANNELS;
        if frames == 0 {
            return;
        }
        let (rest, sign) = if rises { (0.0, 1.0) } else { (1.0, -1.0) };
        for channel in samples.chunks_exact_mut(frames) {
            for (frame, sample) in channel.iter_mut().enumerate() {
                *sample *= rest + sign * self.share(frame);
            }
        }
    }

    fn after(self, frames: usize) -> Option<Self> {
        let passed = self.passed + frames;
        (passed < self.start + self.length).then_some(Self { passed, ..self })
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
    fn song_stretched(&self) -> bool {
        !self.song.bypassed()
    }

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
            stretched: self.song_stretched(),
        }
    }

    fn start_passage(&mut self, song_starts_over: bool) -> Voice {
        let apart = self.lead_apart();
        let song = self.song.next_block();
        let mut start = song.start;
        if apart {
            self.tune_lead();
            self.lead.reset(Start::NextInterval);
            start = start.max(self.lead.next_block().start);
        }
        self.song.refill();
        Voice {
            apart,
            passage: Some(Passage {
                start,
                length: song.len(),
                passed: 0,
            }),
            stretched: self.song_stretched() && !song_starts_over,
        }
    }

    pub(super) fn place_voice(&mut self) -> Voice {
        let apart = self.lead_apart();
        let stretched = self.song_stretched();
        let song_starts_over = self
            .voice
            .is_some_and(|voice| stretched && !voice.stretched);
        let placed = match self.voice {
            Some(voice) if voice.passage.is_some() && song_starts_over && voice.apart => voice,
            Some(voice) if voice.passage.is_some() && !song_starts_over => {
                Voice { stretched, ..voice }
            }
            Some(voice) if voice.passage.is_some() => {
                self.lead.reset(Start::AtOnce);
                self.settle_voice()
            }
            Some(voice) if voice.apart != apart && self.song.catches_up() => voice,
            Some(voice) if voice.apart != apart && (apart || !song_starts_over) => {
                self.start_passage(song_starts_over)
            }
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
