mod gains;
mod pace;
mod takes;
mod time_pitch;
mod voice;
mod whole;

pub use gains::Gain;
pub use pace::Pace;
pub use takes::{LaidPieces, Piece, Segment, TakeMix, Takes, Target, lay_out, stretches};
pub use time_pitch::{Block, Fill, Start, TimePitch, js_round};
pub use whole::{QUANTUM, Song, StemLayout, TrackPages, render_song};

use crate::{
    BoxedError,
    page_mix::{LoopRange, MixRequest, PageMixer},
    stretch::Queued,
};
use gains::{StemGains, Volumes};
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
    volumes: Volumes,
    song: TimePitch,
    lead: TimePitch,
    takes: Takes,
    target: Target,
    tempo: Tempo,
    lead_output: Vec<f32>,
    lead_shift: i32,
    voice: Option<Voice>,
    looped: Option<LoopRange>,
    take_sounded: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Quantum {
    pub frame: i64,
    pub take_frame: Option<f64>,
}

struct StemFill<'fill> {
    mixer: &'fill mut PageMixer,
    gains: StemGains,
    frame: i64,
    mask: u32,
}

impl StemFill<'_> {
    fn fill(&mut self, block: &mut Block<'_>) {
        if block.count == 0 {
            return;
        }
        let request = MixRequest {
            first: self.frame + block.offset,
            count: block.count,
            mask: self.mask,
        };
        let StemGains { from, to } = self.gains;
        let mixed = self.mixer.mix(request, &to);
        for (samples, source) in block.channels().zip(mixed.chunks_exact(request.count)) {
            samples.copy_from_slice(source);
        }
        if !self.gains.moves() {
            return;
        }
        let (rising, falling) = (Gain { from: 0.0, to: 1.0 }, Gain { from: 1.0, to: 0.0 });
        let left = self
            .mixer
            .mix(request, &from)
            .chunks_exact_mut(request.count);
        for (samples, source) in block.channels().zip(left) {
            rising.apply(samples);
            falling.apply(source);
            add_into(samples, source);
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
            volumes: Volumes::new(),
            song,
            lead,
            takes: Takes::new(sample_rate),
            target: Target::ORIGINAL,
            tempo: Tempo::new(Target::ORIGINAL.tempo),
            lead_output: Vec::with_capacity(CHANNELS * QUANTUM),
            lead_shift: 0,
            voice: None,
            looped: None,
            take_sounded: false,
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

    pub fn set_volumes(&mut self, volumes: [f32; STEM_COUNT]) {
        self.volumes.set_stems(volumes);
    }

    pub fn turn_volumes(&mut self, volumes: [f32; STEM_COUNT]) {
        self.volumes.turn_stems(volumes);
    }

    pub fn settle_volumes(&mut self) {
        self.volumes.settle();
    }

    pub fn set_range(&mut self, range: Option<LoopRange>) {
        self.mixer.set_range(range);
        self.looped = range.filter(|bounds| bounds.cycle);
    }

    pub const fn set_recording_volume(&mut self, volume: f32) {
        self.volumes.set_recording(volume);
    }

    pub fn turn_recording_volume(&mut self, volume: f32) {
        self.volumes.turn_recording(volume);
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
        self.settle_volumes();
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
            gains: volumes.chosen(),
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
    pub const fn take_sounded(&self) -> bool {
        self.take_sounded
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
        let (gains, recording_gain) = self.volumes.pass(frames);
        let chosen = self.volumes.chosen();
        if let Some(bounds) = self.looped {
            let span = bounds.to - bounds.from;
            self.song.follow_turn(frame, span);
            self.lead.follow_turn(frame, span);
        }
        let voice = self.place_voice();
        let Self {
            mixer,
            song,
            lead,
            takes,
            target,
            lead_output,
            looped,
            take_sounded,
            ..
        } = self;
        *take_sounded = false;
        output.fill(0.0);
        let processed = if parts.song {
            let mut stems = StemFill {
                mixer,
                gains: if song.bypassed() { gains } else { chosen },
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
            lead_output.resize(output.len(), 0.0);
            let mut own = StemFill {
                mixer,
                gains,
                frame,
                mask: LEAD,
            };
            own.fill(&mut Block {
                samples: lead_output,
                stride: frames,
                offset: 0,
                count: frames,
            });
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
                volume: recording_gain,
                looped: *looped,
            };
            *take_sounded = if parts.song {
                takes.mix_into(mixer, output, mix)
            } else {
                takes.write_into(mixer, output, mix)
            };
            sung = true;
        }
        if parts.lead && voice.shifted_sounds() {
            lead_output.clear();
            lead_output.resize(output.len(), 0.0);
            let mut stems = StemFill {
                mixer,
                gains: chosen,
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
