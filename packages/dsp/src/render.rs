mod pace;
mod takes;
mod time_pitch;
mod voice;
mod whole;

pub use pace::Pace;
pub use takes::{LaidPieces, Piece, Segment, TakeMix, Takes, Target, lay_out, stretches};
pub use time_pitch::{Block, Fill, Start, TimePitch, js_round};
pub use whole::{QUANTUM, Song, StemLayout, TrackPages, render_song};

use crate::{
    BoxedError,
    page_mix::{LoopRange, MixRequest, PageMixer},
    stretch::Queued,
};
use pace::Tempo;
use voice::Voice;

const STEM_TRACK: &str = "A take cannot lie on the track of a stem";

pub const CHANNELS: usize = 2;
pub const STEM_COUNT: usize = 3;
pub const ALL_STEMS: u32 = 0b111;
pub const ACCOMPANIMENT: u32 = 0b110;
pub const LEAD: u32 = 0b001;
const SEMITONES_PER_OCTAVE: i32 = 12;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Parts {
    pub song: bool,
    pub takes: bool,
    pub lead: bool,
}

impl Parts {
    #[must_use]
    pub const fn channels(self) -> usize {
        if self.song || self.lead { CHANNELS } else { 1 }
    }

    pub const ALL: Self = Self {
        song: true,
        takes: true,
        lead: true,
    };
    pub const SONG: Self = Self {
        song: true,
        takes: false,
        lead: false,
    };
    pub const TAKES: Self = Self {
        song: false,
        takes: true,
        lead: false,
    };
    pub const LEAD: Self = Self {
        song: false,
        takes: false,
        lead: true,
    };
}

pub struct Renderer {
    mixer: PageMixer,
    volumes: Vec<f32>,
    song: TimePitch,
    lead: TimePitch,
    takes: Takes,
    target: Target,
    tempo: Tempo,
    recording_volume: f32,
    lead_output: Vec<f32>,
    lead_shift: i32,
    voice: Option<Voice>,
    looped: Option<LoopRange>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quantum {
    pub frame: i64,
    pub take_frame: Option<f64>,
}

struct StemFill<'fill> {
    mixer: &'fill mut PageMixer,
    volumes: &'fill [f32],
    frame: i64,
    mask: u32,
}

impl StemFill<'_> {
    fn fill(&mut self, block: &mut Block<'_>) {
        let mixed = self.mixer.mix(
            MixRequest {
                first: self.frame + block.offset,
                count: block.count,
                mask: self.mask,
            },
            self.volumes,
        );
        for channel in 0..CHANNELS {
            let source = channel * block.count;
            let target = channel * block.stride;
            block.samples[target..target + block.count]
                .copy_from_slice(&mixed[source..source + block.count]);
        }
    }
}

fn add_into(output: &mut [f32], source: &[f32]) {
    for (sample, value) in output.iter_mut().zip(source) {
        *sample += value;
    }
}

impl Renderer {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        let mut song = TimePitch::new(CHANNELS, sample_rate);
        song.reserve(QUANTUM);
        let mut lead = TimePitch::new(CHANNELS, sample_rate);
        lead.set_formants(true);
        lead.reserve(QUANTUM);
        Self {
            mixer: PageMixer::new(CHANNELS, STEM_COUNT),
            volumes: vec![1.0; STEM_COUNT],
            song,
            lead,
            takes: Takes::new(sample_rate),
            target: Target::ORIGINAL,
            tempo: Tempo::new(Target::ORIGINAL.tempo),
            recording_volume: 1.0,
            lead_output: Vec::with_capacity(CHANNELS * QUANTUM),
            lead_shift: 0,
            voice: None,
            looped: None,
        }
    }

    pub const fn mixer(&mut self) -> &mut PageMixer {
        &mut self.mixer
    }

    #[must_use]
    pub fn ready(&self, frame: i64) -> bool {
        let behind = self.lead_apart() || !(self.song.bypassed() && self.lead.bypassed());
        let takes_behind = behind || self.stretches();
        self.mixer.ready(frame, behind)
            && self
                .mixer
                .probes(frame, takes_behind)
                .all(|(song_frame, until)| self.takes.resident_near(&self.mixer, song_frame, until))
    }

    pub fn lay_out_takes(pieces: Vec<Piece>) -> Result<LaidPieces, BoxedError> {
        if pieces.iter().any(|piece| piece.track < STEM_COUNT) {
            return Err(STEM_TRACK.into());
        }
        Ok(LaidPieces::new(pieces))
    }

    pub fn install_takes(&mut self, laid: LaidPieces) -> LaidPieces {
        self.takes.install(laid)
    }

    pub fn set_takes(&mut self, pieces: Vec<Piece>) -> Result<(), BoxedError> {
        self.install_takes(Self::lay_out_takes(pieces)?);
        Ok(())
    }

    pub fn set_volumes(&mut self, volumes: &[f32]) {
        volumes.clone_into(&mut self.volumes);
    }

    pub fn set_range(&mut self, range: Option<LoopRange>) {
        self.mixer.set_range(range);
        self.looped = range.filter(|bounds| bounds.cycle);
    }

    pub const fn set_recording_volume(&mut self, volume: f32) {
        self.recording_volume = volume;
    }

    const fn voice_shift(&self) -> i32 {
        if self.target.voice_shifted {
            SEMITONES_PER_OCTAVE * self.target.voice_octave
        } else {
            0
        }
    }

    pub fn set_tempo(&mut self, tempo: f64) {
        self.target.tempo = tempo;
        match self.song.sounding_latency() {
            Some(latency) => self.tempo.turn(tempo, latency),
            None => self.tempo.set(tempo),
        }
        self.keep_pace(self.tempo.now());
    }

    const fn keep_pace(&mut self, pace: Pace) {
        self.song.set_pace(pace);
        self.lead.set_pace(pace);
    }

    pub fn settle_tempo(&mut self) {
        self.tempo.settle();
        self.keep_pace(self.tempo.now());
    }

    pub const fn set_transpose(&mut self, semitones: i32) {
        self.target.transpose = semitones;
        self.song.set_semitones(semitones);
        self.lead.set_semitones(semitones + self.lead_shift);
    }

    pub const fn set_voice(&mut self, octave: i32, shifted: bool) {
        self.target.voice_octave = octave;
        self.target.voice_shifted = shifted;
    }

    #[must_use]
    pub const fn target(&self) -> Target {
        self.target
    }

    pub fn reset(&mut self) {
        self.settle_tempo();
        self.voice = None;
        self.song.reset(Start::AtOnce);
        self.lead.reset(Start::AtOnce);
    }

    pub const fn refill(&mut self) {
        self.song.refill();
        self.lead.refill();
    }

    #[must_use]
    pub const fn lead_apart(&self) -> bool {
        self.voice_shift() != 0
    }

    pub fn rest(&mut self, frame: i64) {
        self.settle_tempo();
        let voice = self.rest_voice();
        let Self {
            mixer,
            volumes,
            song,
            lead,
            ..
        } = self;
        let mut stems = StemFill {
            mixer,
            volumes,
            frame,
            mask: voice.song_stems(),
        };
        song.rest(frame, &mut |mut block: Block<'_>| stems.fill(&mut block));
        if voice.apart {
            stems.mask = LEAD;
            lead.rest(frame, &mut |mut block: Block<'_>| stems.fill(&mut block));
        }
    }

    #[must_use]
    pub fn stretches(&self) -> bool {
        stretches(self.target, self.takes.pieces())
    }

    pub fn work(&mut self, queued: Queued) {
        self.song.work(queued);
        self.lead.work(queued);
        self.takes.work(queued);
    }

    pub fn render(&mut self, quantum: Quantum, output: &mut [f32]) -> usize {
        self.render_parts(Parts::ALL, quantum, output)
    }

    pub fn render_parts(&mut self, parts: Parts, quantum: Quantum, output: &mut [f32]) -> usize {
        let Quantum { frame, take_frame } = quantum;
        let frames = output.len() / CHANNELS;
        let pace = self.tempo.pass(frames);
        self.keep_pace(pace);
        if let Some(bounds) = self.looped {
            let span = bounds.to - bounds.from;
            self.song.follow_turn(frame, span);
            self.lead.follow_turn(frame, span);
        }
        let voice = self.place_voice();
        let Self {
            mixer,
            volumes,
            song,
            lead,
            takes,
            target,
            recording_volume,
            lead_output,
            looped,
            ..
        } = self;
        output.fill(0.0);
        let processed = if parts.song {
            let mut stems = StemFill {
                mixer,
                volumes,
                frame,
                mask: voice.song_stems(),
            };
            song.process(output, frame, &mut |mut block: Block<'_>| {
                stems.fill(&mut block);
            })
        } else {
            song.advance(frames)
        };
        if let Some(passage) = voice.own_fade().filter(|_| parts.song) {
            let own = MixRequest {
                first: frame,
                count: frames,
                mask: LEAD,
            };
            lead_output.clear();
            lead_output.extend_from_slice(mixer.mix(own, volumes));
            passage.fade(lead_output, !voice.apart);
            add_into(output, lead_output);
        }
        let mut sung = false;
        if parts.takes
            && takes.sounding()
            && let Some(song_frame) = take_frame
        {
            let mix = TakeMix {
                song_frame,
                target: Target {
                    tempo: pace.heard,
                    ..*target
                },
                pace,
                volume: *recording_volume,
                looped: *looped,
            };
            if parts.song {
                takes.mix_into(mixer, output, mix);
            } else {
                takes.write_into(mixer, output, mix);
            }
            sung = true;
        }
        if parts.lead && voice.shifted_sounds() {
            lead_output.clear();
            lead_output.resize(output.len(), 0.0);
            let mut stems = StemFill {
                mixer,
                volumes,
                frame,
                mask: LEAD,
            };
            lead.process(lead_output, frame, &mut |mut block: Block<'_>| {
                stems.fill(&mut block);
            });
            if let Some(passage) = voice.passage {
                passage.fade(lead_output, voice.apart);
            }
            if parts.song || sung {
                add_into(output, lead_output);
            } else {
                output.copy_from_slice(lead_output);
            }
        }
        self.advance_voice(frames);
        processed
    }
}
