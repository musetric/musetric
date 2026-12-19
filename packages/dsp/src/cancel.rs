mod align;
mod motion;
mod path;
mod spectrum;
mod voice;
mod window;

use std::{
    f32::consts::FRAC_PI_2,
    iter,
    ops::Range,
    sync::{Mutex, PoisonError},
    thread,
};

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

#[derive(Clone, Copy)]
struct Source<'take> {
    sung: &'take [f32],
    played: &'take [[f32; CHANNELS]],
    shift: isize,
    start: usize,
}

impl Source<'_> {
    fn analyze(self, line: Option<usize>, spectrum: &mut [Complex32]) {
        let Some(channel) = line else {
            analyze(spectrum, self.start, 0, |at| {
                self.sung.get(at).copied().unwrap_or(0.0)
            });
            return;
        };
        let sample = |at: usize| {
            (at + LEAD_FRAMES)
                .checked_add_signed(-self.shift)
                .and_then(|from| self.played.get(from))
                .filter(|_| at < self.sung.len())
                .map_or(0.0, |pair| pair[channel])
        };
        analyze(spectrum, self.start, TAPS - 1, sample);
    }
}

struct Spectra {
    length: usize,
    heard: Vec<Complex32>,
    played: [Vec<Complex32>; CHANNELS],
}

impl Spectra {
    fn of(take: Source<'_>, frames: &Range<usize>, workers: &dyn Workers) -> Self {
        let length = frames.len();
        let history = length + TAPS - 1;
        let mut spectra = Self {
            length,
            heard: vec![Complex32::default(); BINS * length],
            played: [(); CHANNELS].map(|()| vec![Complex32::default(); BINS * history]),
        };
        let source = Source {
            start: frames.start,
            ..take
        };
        let references = spectra.played.iter_mut().enumerate();
        let lines = iter::once((None, &mut spectra.heard))
            .chain(references.map(|(channel, spectrum)| (Some(channel), spectrum)));
        let queue = Mutex::new(lines);
        let drain = || {
            workers.begin();
            while let Some((line, spectrum)) = next_line(&queue) {
                source.analyze(line, spectrum);
            }
        };
        let threads = workers.count();
        if threads <= 1 || cfg!(target_arch = "wasm32") {
            drain();
            return spectra;
        }
        thread::scope(|scope| {
            for _ in 0..threads.min(1 + CHANNELS) {
                scope.spawn(drain);
            }
        });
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

    fn pass(&self, pass: &Pass<'_>, found: &mut Found<'_>, workers: &dyn Workers) {
        let lines = found
            .echo
            .chunks_mut(self.length)
            .zip(found.weights.chunks_mut(self.length))
            .enumerate();
        let queue = Mutex::new(lines);
        let work = || {
            workers.begin();
            self.work(pass, &queue);
        };
        let threads = workers.count();
        if threads <= 1 || cfg!(target_arch = "wasm32") {
            work();
            return;
        }
        thread::scope(|scope| {
            for _ in 0..threads {
                scope.spawn(work);
            }
        });
    }

    fn work<'found, Lines>(&self, pass: &Pass<'_>, queue: &Mutex<Lines>)
    where
        Lines: Iterator<Item = (usize, (&'found mut [Complex32], &'found mut [f32]))>,
    {
        let mut path = Path::new();
        while let Some((bin, (echo, weights))) = next_line(queue) {
            path.echo(
                &self.bin(bin, pass),
                &mut Found { echo, weights },
                pass.reweigh,
            );
        }
    }

    fn echo(&self, band: &Range<usize>, workers: &dyn Workers) -> Vec<Complex32> {
        let mut echo = vec![Complex32::default(); BINS * self.length];
        let mut weights = vec![1.0_f32; BINS * self.length];
        let mut voice = voice::before_fit(self, band);
        let mut motion = Motion::new(self.length);
        let mut modulation = vec![Complex32::default(); BINS * self.length];
        motion.modulate(&mut modulation);
        for pass in 0..=REWEIGHTS {
            let reweigh = pass < REWEIGHTS;
            let mut found = Found {
                echo: &mut echo,
                weights: &mut weights,
            };
            let shape = Pass {
                voice: &voice,
                modulation: &modulation,
                reweigh,
            };
            self.pass(&shape, &mut found, workers);
            if reweigh {
                voice = voice::after_fit(self, &echo, band);
                let fit = Fit {
                    heard: &self.heard,
                    echo: &echo,
                    weights: &weights,
                    voice: &voice,
                };
                motion.follow(&fit, band);
                motion.modulate(&mut modulation);
            }
        }
        echo
    }
}

fn next_line<Lines: Iterator>(lines: &Mutex<Lines>) -> Option<Lines::Item> {
    lines.lock().unwrap_or_else(PoisonError::into_inner).next()
}

fn analyze(spectrum: &mut [Complex32], start: usize, delay: usize, sample: impl Fn(usize) -> f32) {
    let stride = spectrum.len() / BINS;
    let mut analysis = Frames::new();
    let mut bins = vec![Complex32::default(); BINS];
    for index in 0..stride {
        let Some(frame) = (start + index).checked_sub(delay) else {
            continue;
        };
        analysis.analyze(frame, &sample, &mut bins);
        for (line, value) in spectrum.chunks_mut(stride).zip(&bins) {
            line[index] = *value;
        }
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

#[must_use]
pub fn take_out_song(
    sung: &[f32],
    played: &[[f32; CHANNELS]],
    sample_rate: u32,
    workers: &dyn Workers,
) -> Vec<f32> {
    let band = voice_band(sample_rate);
    let take = Source {
        sung,
        played,
        shift: align::shift(sung, played, sample_rate),
        start: 0,
    };
    let mut echo = vec![0.0_f32; sung.len()];
    let mut synthesis = Frames::new();
    for block in blocks(frame_count(sung.len())) {
        let spectra = Spectra::of(take, &block.frames, workers);
        let found = spectra.echo(&band, workers);
        for (index, frame) in block.frames.clone().enumerate() {
            let weight = block.weight(frame);
            let bins = |bin: usize| found[bin * spectra.length + index] * weight;
            synthesis.synthesize(frame, bins, &mut echo);
        }
    }
    for (song, sample) in echo.iter_mut().zip(sung) {
        *song = sample - *song;
    }
    echo
}
