mod align;
mod guard;
mod hint;
mod motion;
mod path;
mod spectrum;
mod swing;
mod voice;
mod window;

use std::{
    f32::consts::FRAC_PI_2,
    iter,
    ops::Range,
    sync::{Mutex, PoisonError},
    thread,
};

use rustfft::num_complex::{Complex32, Complex64};

use crate::{CHANNELS, holes::holes};
pub use hint::SpeakerPath;
use motion::{Fit, Motion};
use path::{Apart, Bin, EQUATIONS, Found, Hint, Path, TAPS, UNKNOWNS};
use spectrum::{BINS, Frames, SIZE, frame_count, frames_over};

pub const LEAD_FRAMES: usize = 240;
const BLOCK_FRAMES: usize = 1536;
const OVERLAP_FRAMES: usize = 128;
const REWEIGHTS: usize = 4;
const VOICE_LOWEST_HZ: f64 = 250.0;
const VOICE_HIGHEST_HZ: f64 = 8_000.0;
const HINT_PASS: usize = 1;
const HINT_APART_DB: f64 = -3.0;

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
    modulation: &'pass [Complex32],
    reweigh: bool,
    hint: Hint<'pass>,
}

struct Lines<'found> {
    echo: &'found mut [Complex32],
    weights: &'found [f32],
    apart: &'found mut [Apart],
    equations: &'found mut [Complex64],
}

struct Run<'run> {
    hint: Option<&'run [Complex64]>,
    equations: &'run mut [Complex64],
}

#[derive(Clone, Copy)]
struct Source<'take> {
    sung: &'take [f32],
    played: &'take [[f32; CHANNELS]],
    shift: isize,
    lost: &'take [bool],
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
    lost: Vec<bool>,
    heard: Vec<Complex32>,
    played: [Vec<Complex32>; CHANNELS],
}

impl Spectra {
    fn of(take: Source<'_>, frames: &Range<usize>, workers: &dyn Workers) -> Self {
        let length = frames.len();
        let history = length + TAPS - 1;
        let mut spectra = Self {
            length,
            lost: take.lost[frames.clone()].to_vec(),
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
            modulation: &pass.modulation[bin * self.length..(bin + 1) * self.length],
            hint: match pass.hint {
                Hint::Unused => Hint::Unused,
                Hint::Weighed(taps) => Hint::Weighed(&taps[bin * UNKNOWNS..(bin + 1) * UNKNOWNS]),
                Hint::Followed(taps) => Hint::Followed(&taps[bin * UNKNOWNS..(bin + 1) * UNKNOWNS]),
            },
        }
    }

    fn pass(&self, pass: &Pass<'_>, lines: &mut Lines<'_>, workers: &dyn Workers) {
        let found = lines
            .echo
            .chunks_mut(self.length)
            .zip(lines.weights.chunks(self.length))
            .zip(lines.apart.iter_mut())
            .zip(lines.equations.chunks_mut(EQUATIONS))
            .map(|(((echo, weights), apart), equations)| Found {
                echo,
                weights,
                apart,
                equations,
            })
            .enumerate();
        let queue = Mutex::new(found);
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

    fn work<'found, Queue>(&self, pass: &Pass<'_>, queue: &Mutex<Queue>)
    where
        Queue: Iterator<Item = (usize, Found<'found>)>,
    {
        let mut path = Path::new();
        while let Some((bin, mut found)) = next_line(queue) {
            path.echo(&self.bin(bin, pass), &mut found, pass.reweigh);
        }
    }

    fn echo(
        &self,
        band: &Range<usize>,
        run: &mut Run<'_>,
        workers: &dyn Workers,
    ) -> Vec<Complex32> {
        let mut echo = vec![Complex32::default(); BINS * self.length];
        let mut weights = voice::first_weights(self, band).repeat(BINS);
        let mut apart = vec![Apart::default(); BINS];
        let mut motion = Motion::new(self.length);
        let mut modulation = vec![Complex32::default(); BINS * self.length];
        motion.modulate(&mut modulation);
        let mut followed = false;
        for pass in 0..=REWEIGHTS {
            let reweigh = pass < REWEIGHTS;
            let shape = Pass {
                modulation: &modulation,
                reweigh,
                hint: match run.hint {
                    Some(taps) if pass == HINT_PASS => Hint::Weighed(taps),
                    Some(taps) if followed => Hint::Followed(taps),
                    _ => Hint::Unused,
                },
            };
            let mut lines = Lines {
                echo: &mut echo,
                weights: &weights,
                apart: &mut apart,
                equations: &mut *run.equations,
            };
            self.pass(&shape, &mut lines, workers);
            if let Hint::Weighed(_) = shape.hint {
                followed = near_enough(&apart);
            }
            if reweigh {
                weights = voice::weights(self, &echo, band);
                let fit = Fit {
                    heard: &self.heard,
                    echo: &echo,
                    weights: &weights,
                };
                motion.follow(&fit, band);
                motion.modulate(&mut modulation);
            }
        }
        swing::follow(&self.heard, &mut echo, &self.lost, band);
        echo
    }
}

fn next_line<Queue: Iterator>(queue: &Mutex<Queue>) -> Option<Queue::Item> {
    queue.lock().unwrap_or_else(PoisonError::into_inner).next()
}

fn near_enough(apart: &[Apart]) -> bool {
    let hint: f64 = apart.iter().map(|bin| bin.hint).sum();
    let echo: f64 = apart.iter().map(|bin| bin.echo).sum();
    hint <= libm::pow(10.0, HINT_APART_DB / 10.0) * echo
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

fn lost_frames(sung: &[f32]) -> Vec<bool> {
    let mut lost = vec![false; frame_count(sung.len())];
    for hole in holes(sung, 1) {
        lost[frames_over(&hole)].fill(true);
    }
    lost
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

pub struct Take<'take> {
    pub sung: &'take [f32],
    pub played: &'take [[f32; CHANNELS]],
    pub sample_rate: u32,
    pub hint: Option<&'take SpeakerPath>,
}

pub struct Cleaned {
    pub take: Vec<f32>,
    pub path: Option<SpeakerPath>,
}

#[must_use]
pub fn take_out_song(take: &Take<'_>, workers: &dyn Workers) -> Cleaned {
    let Some(place) = align::place(take.sung, take.played, take.sample_rate) else {
        return Cleaned {
            take: take.sung.to_vec(),
            path: None,
        };
    };
    let band = voice_band(take.sample_rate);
    let lost = lost_frames(take.sung);
    let source = Source {
        sung: take.sung,
        played: take.played,
        shift: place.shift,
        lost: &lost,
        start: 0,
    };
    let hint = take.hint.map(|hint| hint.turned(place.late));
    let mut equations = vec![Complex64::default(); BINS * EQUATIONS];
    let mut run = Run {
        hint: hint.as_deref(),
        equations: &mut equations,
    };
    let mut echo = vec![0.0_f32; take.sung.len()];
    let mut synthesis = Frames::new();
    for block in blocks(frame_count(take.sung.len())) {
        let spectra = Spectra::of(source, &block.frames, workers);
        let found = spectra.echo(&band, &mut run, workers);
        for (index, frame) in block.frames.clone().enumerate() {
            let weight = block.weight(frame);
            let bins = |bin: usize| found[bin * spectra.length + index] * weight;
            synthesis.synthesize(frame, bins, &mut echo);
        }
    }
    guard::subtract(take.sung, &mut echo, take.sample_rate);
    Cleaned {
        take: echo,
        path: Some(SpeakerPath::solved(&equations, place.late)),
    }
}
