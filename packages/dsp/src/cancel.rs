mod motion;
mod path;
mod spectrum;
mod voice;

use std::{f32::consts::FRAC_PI_2, ops::Range, thread};

use rustfft::num_complex::Complex32;

use crate::CHANNELS;
use motion::{Fit, Motion};
use path::{Bin, Found, Path, TAPS};
use spectrum::{BINS, Frames, SIZE, frame_count};

pub const LEAD_FRAMES: usize = 240;
const BLOCK_FRAMES: usize = 1536;
const OVERLAP_FRAMES: usize = 128;
const REWEIGHTS: usize = 4;
const VOICE_LOWEST_HZ: f64 = 250.0;
const VOICE_HIGHEST_HZ: f64 = 8_000.0;

pub trait Workers: Sync {
    fn count(&self) -> usize;
    fn begin(&self);
}

impl Workers for usize {
    fn count(&self) -> usize {
        *self
    }

    fn begin(&self) {}
}

struct Block {
    frames: Range<usize>,
    rises: bool,
    falls: bool,
}

impl Block {
    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions are far below the f32 mantissa"
    )]
    fn weight(&self, frame: usize) -> f32 {
        let ramp = |into: usize| FRAC_PI_2 * (into as f32 + 0.5) / OVERLAP_FRAMES as f32;
        let mut weight = 1.0;
        let into = frame - self.frames.start;
        if self.rises && into < OVERLAP_FRAMES {
            weight *= libm::sinf(ramp(into)).powi(2);
        }
        if self.falls {
            let falling = self.frames.end - OVERLAP_FRAMES;
            if frame >= falling {
                weight *= libm::cosf(ramp(frame - falling)).powi(2);
            }
        }
        weight
    }
}

fn blocks(frames: usize) -> Vec<Block> {
    if frames <= BLOCK_FRAMES {
        return vec![Block {
            frames: 0..frames,
            rises: false,
            falls: false,
        }];
    }
    let reach = frames - OVERLAP_FRAMES;
    let count = reach.div_ceil(BLOCK_FRAMES - OVERLAP_FRAMES);
    let stride = reach.div_ceil(count);
    (0..count)
        .map(|index| {
            let start = index * stride;
            Block {
                frames: start..(start + stride + OVERLAP_FRAMES).min(frames),
                rises: index > 0,
                falls: index + 1 < count,
            }
        })
        .collect()
}

struct Pass<'pass> {
    voice: &'pass [f32],
    modulation: &'pass [Complex32],
    reweigh: bool,
}

struct Spectra {
    length: usize,
    heard: Vec<Complex32>,
    played: [Vec<Complex32>; CHANNELS],
}

impl Spectra {
    fn of(heard: &[f32], played: &[[f32; CHANNELS]], frames: &Range<usize>) -> Self {
        let length = frames.len();
        let history = length + TAPS - 1;
        let mut spectra = Self {
            length,
            heard: vec![Complex32::default(); BINS * length],
            played: [(); CHANNELS].map(|()| vec![Complex32::default(); BINS * history]),
        };
        let mut analysis = Frames::new();
        let mut bins = vec![Complex32::default(); BINS];
        for (index, frame) in frames.clone().enumerate() {
            analysis.analyze(frame, |at| heard.get(at).copied().unwrap_or(0.0), &mut bins);
            scatter(&bins, &mut spectra.heard, length, index);
        }
        for index in 0..history {
            let Some(frame) = (frames.start + index).checked_sub(TAPS - 1) else {
                continue;
            };
            for (channel, spectrum) in spectra.played.iter_mut().enumerate() {
                let sample = |at: usize| played.get(at).map_or(0.0, |pair| pair[channel]);
                analysis.analyze(frame, sample, &mut bins);
                scatter(&bins, spectrum, history, index);
            }
        }
        spectra
    }

    fn heard(&self, bin: usize) -> &[Complex32] {
        &self.heard[bin * self.length..(bin + 1) * self.length]
    }

    fn played_now(&self, channel: usize, bin: usize) -> &[Complex32] {
        let history = self.length + TAPS - 1;
        &self.played[channel][bin * history + TAPS - 1..(bin + 1) * history]
    }

    fn bin<'spectra>(&'spectra self, bin: usize, pass: &Pass<'spectra>) -> Bin<'spectra> {
        let history = self.length + TAPS - 1;
        Bin {
            heard: self.heard(bin),
            played: std::array::from_fn(|channel| {
                &self.played[channel][bin * history..(bin + 1) * history]
            }),
            voice: pass.voice,
            modulation: &pass.modulation[bin * self.length..(bin + 1) * self.length],
        }
    }

    fn pass(&self, pass: &Pass<'_>, found: Found<'_>, workers: &dyn Workers) {
        let threads = workers.count();
        let share = BINS.div_ceil(threads.max(1)) * self.length;
        let fit = |first: usize, part: Found<'_>| {
            workers.begin();
            let mut path = Path::new();
            let bins = part
                .echo
                .chunks_mut(self.length)
                .zip(part.weights.chunks_mut(self.length));
            for (offset, (echo, weights)) in bins.enumerate() {
                let bin = self.bin(first + offset, pass);
                path.echo(&bin, &mut Found { echo, weights }, pass.reweigh);
            }
        };
        if threads <= 1 || cfg!(target_arch = "wasm32") {
            fit(0, found);
            return;
        }
        thread::scope(|scope| {
            let parts = found
                .echo
                .chunks_mut(share)
                .zip(found.weights.chunks_mut(share));
            for (index, (echo, weights)) in parts.enumerate() {
                let first = index * share / self.length;
                scope.spawn(move || fit(first, Found { echo, weights }));
            }
        });
    }

    fn echo(&self, band: &Range<usize>, workers: &dyn Workers) -> Vec<Complex32> {
        let mut echo = vec![Complex32::default(); BINS * self.length];
        let mut weights = vec![1.0_f32; BINS * self.length];
        let mut voice = voice::before_fit(self, band);
        let mut motion = Motion::new(self.length);
        let mut modulation = motion.modulation();
        for pass in 0..=REWEIGHTS {
            let reweigh = pass < REWEIGHTS;
            let found = Found {
                echo: &mut echo,
                weights: &mut weights,
            };
            let shape = Pass {
                voice: &voice,
                modulation: &modulation,
                reweigh,
            };
            self.pass(&shape, found, workers);
            if reweigh {
                voice = voice::after_fit(self, &echo, band);
                let fit = Fit {
                    heard: &self.heard,
                    echo: &echo,
                    weights: &weights,
                    voice: &voice,
                };
                motion.follow(&fit, band);
                modulation = motion.modulation();
            }
        }
        echo
    }
}

fn scatter(bins: &[Complex32], spectrum: &mut [Complex32], stride: usize, index: usize) {
    for (line, value) in spectrum.chunks_mut(stride).zip(bins) {
        line[index] = *value;
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a weight lies between 0 and 1"
)]
fn narrow_weight(value: f64) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "bins and rates are far below the f64 mantissa"
)]
fn voice_band(sample_rate: u32) -> Range<usize> {
    let width = f64::from(sample_rate) / SIZE as f64;
    let low = (VOICE_LOWEST_HZ / width).ceil() as usize;
    let high = ((VOICE_HIGHEST_HZ / width).floor() as usize + 1).min(BINS);
    low.min(high)..high
}

fn lead(played: &[[f32; CHANNELS]], length: usize) -> Vec<[f32; CHANNELS]> {
    (0..length)
        .map(|sample| {
            played
                .get(sample + LEAD_FRAMES)
                .copied()
                .unwrap_or([0.0; CHANNELS])
        })
        .collect()
}

#[must_use]
pub fn take_out_song(
    sung: &[f32],
    played: &[[f32; CHANNELS]],
    sample_rate: u32,
    workers: &dyn Workers,
) -> Vec<f32> {
    let reference = lead(played, sung.len());
    let band = voice_band(sample_rate);
    let mut echo = vec![0.0_f32; sung.len()];
    let mut synthesis = Frames::new();
    for block in blocks(frame_count(sung.len())) {
        let spectra = Spectra::of(sung, &reference, &block.frames);
        let found = spectra.echo(&band, workers);
        for (index, frame) in block.frames.clone().enumerate() {
            let weight = block.weight(frame);
            let bins = |bin: usize| found[bin * spectra.length + index] * weight;
            synthesis.synthesize(frame, bins, &mut echo);
        }
    }
    sung.iter()
        .zip(&echo)
        .map(|(sample, song)| sample - song)
        .collect()
}
