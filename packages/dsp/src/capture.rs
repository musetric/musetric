use std::{f64::consts::PI, ops::Range};

use crate::gap::Gap;

const CAPACITY: usize = 1 << 17;
const TAPS: usize = 64;
const PHASES: usize = 512;
const BETA: f64 = 9.0;

pub struct CaptureRing {
    samples: Vec<f32>,
    begin: i64,
    end: Option<i64>,
    cutoff: f64,
    table: Vec<f64>,
}

impl Default for CaptureRing {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureRing {
    #[must_use]
    pub fn new() -> Self {
        Self {
            samples: vec![0.0; CAPACITY],
            begin: 0,
            end: None,
            cutoff: 1.0,
            table: kernel_table(1.0),
        }
    }

    pub fn set_step(&mut self, step: f64) {
        let cutoff = if step > 1.0 { 1.0 / step } else { 1.0 };
        if (cutoff - self.cutoff).abs() > f64::EPSILON {
            self.cutoff = cutoff;
            self.table = kernel_table(cutoff);
        }
    }

    pub const fn clear(&mut self) {
        self.end = None;
    }

    #[must_use]
    pub fn held(&self) -> Range<i64> {
        let end = self.end.unwrap_or(self.begin);
        self.begin.max(end - to_signed(CAPACITY))..end
    }

    pub fn write(&mut self, frame: i64, samples: &[f32]) -> i64 {
        if samples.is_empty() {
            return 0;
        }
        if self.end.is_none() {
            self.begin = frame;
        }
        let length = to_signed(samples.len());
        let previous_end = self.end.unwrap_or(frame);
        let next_end = previous_end.max(frame + length);
        let oldest = next_end - to_signed(CAPACITY);
        let gap = Gap {
            frames: (frame - previous_end).max(0),
            before: self.samples[slot(previous_end - 1)],
            after: samples.first().copied().unwrap_or(0.0),
        };
        for missing in previous_end.max(oldest)..frame {
            self.samples[slot(missing)] = gap.sample(missing - previous_end);
        }
        let first = (oldest - frame).clamp(0, length);
        for (target, sample) in (frame + first..).zip(&samples[to_index(first)..]) {
            self.samples[slot(target)] = *sample;
        }
        self.end = Some(next_end);
        gap.frames
    }

    pub fn render(&self, output: &mut [f32], at: f64, ratio: f64) -> f64 {
        let held = self.held();
        let mut position = at;
        for sample in output {
            *sample = self.sample_at(position, &held);
            position += ratio;
        }
        position
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a position is a frame of a recording and its phase is below the phase count"
    )]
    fn sample_at(&self, at: f64, held: &Range<i64>) -> f32 {
        let index = at.floor();
        let fraction = at - index;
        let base = index as i64;
        if !held.contains(&base) {
            return 0.0;
        }
        if fraction == 0.0 && self.cutoff >= 1.0 {
            return self.samples[slot(base)];
        }
        let place = fraction * to_float(PHASES);
        let phase = (place.floor() as usize).min(PHASES - 1);
        let blend = place - to_float(phase);
        let before = &self.table[phase * TAPS..][..TAPS];
        let after = &self.table[(phase + 1) * TAPS..][..TAPS];
        let first = base - to_signed(TAPS / 2 - 1);
        let mut sum = 0.0;
        if let Some(window) = self.window(first, held) {
            for ((sample, low), high) in window.iter().zip(before).zip(after) {
                sum += f64::from(*sample) * (low + (high - low) * blend);
            }
        } else {
            for ((frame, low), high) in (first..).zip(before).zip(after) {
                sum += self.read(frame, held) * (low + (high - low) * blend);
            }
        }
        sum as f32
    }

    fn read(&self, frame: i64, held: &Range<i64>) -> f64 {
        let sample = |at: i64| f64::from(self.samples[slot(at)]);
        let edge = frame.clamp(held.start, held.end - 1);
        if frame == edge {
            return sample(edge);
        }
        let mirrored = (2 * edge - frame).clamp(held.start, held.end - 1);
        2.0 * sample(edge) - sample(mirrored)
    }

    fn window(&self, first: i64, held: &Range<i64>) -> Option<&[f32]> {
        let start = slot(first);
        let inside = first >= held.start && first + to_signed(TAPS) <= held.end;
        (inside && start + TAPS <= CAPACITY).then(|| &self.samples[start..start + TAPS])
    }
}

fn slot(frame: i64) -> usize {
    to_index(frame.rem_euclid(to_signed(CAPACITY)))
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "a count of samples in memory is far below i64::MAX"
)]
const fn to_signed(value: usize) -> i64 {
    value as i64
}

fn to_index(value: i64) -> usize {
    usize::try_from(value).unwrap_or(0)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "taps and phases are small counts"
)]
const fn to_float(value: usize) -> f64 {
    value as f64
}

fn bessel_i0(value: f64) -> f64 {
    let quarter = value * value / 4.0;
    let mut term = 1.0;
    let mut sum = 1.0;
    let mut order = 1.0;
    while term > sum * 1e-17 {
        term *= quarter / (order * order);
        sum += term;
        order += 1.0;
    }
    sum
}

fn kernel_table(cutoff: f64) -> Vec<f64> {
    let half = to_float(TAPS / 2);
    let scale = bessel_i0(BETA);
    let mut table = Vec::with_capacity((PHASES + 1) * TAPS);
    for phase in 0..=PHASES {
        let fraction = to_float(phase) / to_float(PHASES);
        let row: Vec<f64> = (0..TAPS)
            .map(|tap| {
                let distance = fraction + half - 1.0 - to_float(tap);
                let shape = 1.0 - (distance / half).powi(2);
                if shape <= 0.0 {
                    return 0.0;
                }
                let window = bessel_i0(BETA * shape.sqrt()) / scale;
                let x = PI * cutoff * distance;
                let sinc = if x == 0.0 { 1.0 } else { libm::sin(x) / x };
                cutoff * sinc * window
            })
            .collect();
        let total: f64 = row.iter().sum();
        table.extend(row.iter().map(|value| value / total));
    }
    table
}

#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    use super::{CAPACITY, CaptureRing};

    const RATE: f64 = 48_000.0;

    #[expect(
        clippy::cast_possible_truncation,
        reason = "test signals are stored as f32"
    )]
    fn tone(frequency: f64, length: usize) -> Vec<f32> {
        (0..length)
            .map(|index| {
                (0.5 * libm::sin(TAU * frequency * f64::from(u32::try_from(index).unwrap()) / RATE))
                    as f32
            })
            .collect()
    }

    fn filled(samples: &[f32]) -> CaptureRing {
        let mut ring = CaptureRing::new();
        ring.write(0, samples);
        ring
    }

    #[test]
    fn copies_the_samples_at_whole_frames() {
        let samples = tone(1234.0, 4096);
        let ring = filled(&samples);
        let mut output = vec![0.0; 1024];
        let next = ring.render(&mut output, 1000.0, 1.0);
        assert_eq!(output, samples[1000..2024]);
        assert!((next - 2024.0).abs() < f64::EPSILON);
    }

    #[test]
    fn reads_a_tone_between_frames() {
        for frequency in [440.0, 5000.0, 12_000.0, 19_000.0] {
            let samples = tone(frequency, 8192);
            let ring = filled(&samples);
            let mut output = vec![0.0; 2048];
            let start = 3000.37;
            let ratio = 1.000_04;
            ring.render(&mut output, start, ratio);
            let mut error = 0.0_f64;
            let mut position = start;
            for value in &output {
                let exact = 0.5 * libm::sin(TAU * frequency * position / RATE);
                error = error.max((f64::from(*value) - exact).abs());
                position += ratio;
            }
            assert!(error < 1e-4, "{frequency}: {error}");
        }
    }

    #[test]
    fn keeps_a_ramp_on_its_frames() {
        let samples: Vec<f32> = (0..60_000_u16).map(f32::from).collect();
        let ring = filled(&samples);
        let mut output = vec![0.0; 512];
        ring.render(&mut output, 30_000.25, 1.088);
        let mut position = 30_000.25;
        for value in &output {
            assert!(
                (f64::from(*value) - position).abs() < 0.01,
                "{position}: {value}"
            );
            position += 1.088;
        }
    }

    #[test]
    fn reads_silence_outside_what_was_written() {
        let ring = filled(&tone(440.0, 1000));
        let mut output = vec![1.0; 16];
        ring.render(&mut output, 1100.5, 1.0);
        assert!(output.iter().all(|value| *value == 0.0));
        let empty = CaptureRing::new();
        empty.render(&mut output, 10.5, 1.0);
        assert!(output.iter().all(|value| *value == 0.0));
    }

    #[test]
    fn crosses_frames_the_device_never_gave_without_a_step() {
        let samples = tone(300.0, 8192);
        let steepest = samples
            .windows(2)
            .fold(0.0_f32, |most, pair| most.max((pair[1] - pair[0]).abs()));
        for missing in [1, 480, 3000] {
            let mut ring = CaptureRing::new();
            assert_eq!(ring.write(0, &samples[..2000]), 0);
            let resumed = 2000 + missing;
            let frame = i64::try_from(resumed).unwrap();
            assert_eq!(
                ring.write(frame, &samples[resumed..]),
                i64::try_from(missing).unwrap()
            );
            let mut output = vec![0.0; 8192];
            ring.render(&mut output, 0.0, 1.0);
            assert_eq!(output[..2000], samples[..2000]);
            assert_eq!(output[resumed..], samples[resumed..]);
            let step = output[1999..=resumed]
                .windows(2)
                .fold(0.0_f32, |most, pair| most.max((pair[1] - pair[0]).abs()));
            assert!(step <= steepest, "{missing}: {step} of {steepest}");
        }
    }

    #[test]
    fn puts_samples_that_come_late_in_their_place() {
        let samples = tone(440.0, 8192);
        let mut ring = filled(&samples[..2000]);
        assert_eq!(ring.write(4000, &samples[4000..]), 2000);
        assert_eq!(ring.write(2000, &samples[2000..4000]), 0);
        assert_eq!(ring.held(), 0..8192);
        let mut output = vec![0.0; 8192];
        ring.render(&mut output, 0.0, 1.0);
        assert_eq!(output, samples);
    }

    #[test]
    fn leaves_out_samples_before_those_it_holds() {
        let samples = tone(440.0, 4096);
        let wrong = vec![1.0; 2000];
        let mut ring = CaptureRing::new();
        ring.write(1000, &samples);
        assert_eq!(ring.write(-5000, &wrong), 0);
        assert_eq!(ring.write(-1000, &[&wrong, &samples[..50]].concat()), 0);
        assert_eq!(ring.held(), 1000..5096);
        let mut output = vec![0.0; 4096];
        ring.render(&mut output, 1000.0, 1.0);
        assert_eq!(output, samples);
        let far = i64::try_from(2 * CAPACITY).unwrap();
        ring.write(far, &samples);
        ring.write(1000, &wrong);
        ring.render(&mut output, f64::from(u32::try_from(far).unwrap()), 1.0);
        assert_eq!(output, samples);
    }

    #[test]
    fn holds_nothing_of_the_old_samples_once_it_is_cleared() {
        let mut ring = filled(&tone(440.0, 8192));
        let again = tone(1234.0, 4096);
        ring.clear();
        assert_eq!(ring.write(1000, &again), 0);
        let mut output = vec![1.0; 6096];
        ring.render(&mut output, 0.0, 1.0);
        assert!(output[..1000].iter().all(|sample| *sample == 0.0));
        assert_eq!(output[1000..5096], again);
        assert!(output[5096..].iter().all(|sample| *sample == 0.0));
    }

    #[test]
    fn goes_on_with_samples_that_lie_over_the_last_ones() {
        let samples = tone(440.0, 4096);
        let mut ring = filled(&samples[..2100]);
        assert_eq!(ring.write(2000, &samples[2000..]), 0);
        assert_eq!(ring.write(5000, &[]), 0);
        let mut output = vec![0.0; 4096];
        ring.render(&mut output, 0.0, 1.0);
        assert_eq!(output, samples);
    }

    #[test]
    fn says_which_frames_it_holds() {
        let mut ring = CaptureRing::new();
        assert!(ring.held().is_empty());
        ring.write(1000, &tone(440.0, 1000));
        assert_eq!(ring.held(), 1000..2000);
        let far = i64::try_from(CAPACITY).unwrap() + 500;
        ring.write(far, &tone(440.0, 1000));
        assert_eq!(ring.held(), 1500..far + 1000);
        ring.clear();
        assert!(ring.held().is_empty());
    }

    #[test]
    fn reads_up_to_its_edges_as_if_the_sound_went_on() {
        let mut ring = CaptureRing::new();
        let ramp: Vec<f32> = (0..200_u8).map(|frame| f32::from(frame) / 256.0).collect();
        ring.write(1000, &ramp);
        let mut output = vec![0.0; 400];
        ring.render(&mut output, 900.5, 1.0);
        for (frame, sample) in (900..).zip(&output) {
            let expected = if (1000..1200).contains(&frame) {
                (f64::from(frame - 1000) + 0.5) / 256.0
            } else {
                0.0
            };
            assert!((f64::from(*sample) - expected).abs() < 1e-6, "{frame}");
        }
    }

    fn peak_through(step: f64) -> f32 {
        let mut ring = filled(&tone(23_500.0, 8192));
        ring.set_step(step);
        let mut output = vec![0.0; 2048];
        ring.render(&mut output, 3000.5, step);
        output.iter().fold(0.0, |peak, value| peak.max(value.abs()))
    }

    #[test]
    fn filters_what_a_lower_rate_cannot_hold() {
        let kept = peak_through(1.0);
        let filtered = peak_through(48_000.0 / 44_100.0);
        assert!(filtered * 10.0 < kept, "{kept} {filtered}");
    }

    #[test]
    fn filters_the_whole_frames_of_a_faster_microphone() {
        let mut ring = filled(&tone(18_000.0, 8192));
        ring.set_step(2.0);
        let mut output = vec![0.0; 2048];
        ring.render(&mut output, 3000.0, 2.0);
        let peak = output
            .iter()
            .fold(0.0_f32, |peak, value| peak.max(value.abs()));
        assert!(peak < 1e-3, "{peak}");
    }
}
