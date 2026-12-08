use std::{f64::consts::PI, ops::Range};

use crate::{
    gap::{Gap, fade},
    page_mix::FADE_FRAMES,
};

const CAPACITY: usize = 1 << 17;
const TAPS: usize = 64;
const PHASES: usize = 512;
const BETA: f64 = 9.0;

#[derive(Clone, Copy)]
struct Dry {
    end: i64,
    last: f32,
    read: f64,
}

impl Dry {
    fn tail(self, frame: i64) -> f32 {
        let gap = Gap {
            frames: FADE_FRAMES,
            before: self.last,
            after: 0.0,
        };
        gap.sample(frame - self.end)
    }
}

#[derive(Clone, Copy)]
struct Resume {
    from: i64,
    offset: f32,
    before: Dry,
}

pub struct CaptureRing {
    samples: Vec<f32>,
    begin: i64,
    end: Option<i64>,
    dry: Option<Dry>,
    resume: Option<Resume>,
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
            dry: None,
            resume: None,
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
        self.dry = None;
        self.resume = None;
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

    pub fn render(&mut self, output: &mut [f32], at: f64, ratio: f64) -> f64 {
        let held = self.held();
        let mut position = at;
        for sample in output {
            self.follow(position, &held);
            *sample = self.sample_at(position, &held);
            position += ratio;
        }
        position
    }

    fn follow(&mut self, at: f64, held: &Range<i64>) {
        let frame = whole_frame(at);
        if held.contains(&frame) {
            if self.resume.is_some_and(|resume| frame < resume.from) {
                self.resume = None;
            }
            if let Some(dry) = self.dry.take() {
                let goes_on = frame >= dry.end && at > dry.read;
                self.resume = goes_on.then(|| Resume {
                    from: frame,
                    offset: dry.tail(frame) - self.samples[slot(frame)],
                    before: dry,
                });
            }
        } else if frame >= held.end && !held.is_empty() {
            if let Some(dry) = &mut self.dry {
                dry.read = at;
                return;
            }
            let last = held.end - 1;
            self.dry = Some(Dry {
                end: held.end,
                last: to_sample(self.heard(last, held)),
                read: at,
            });
        }
    }

    fn sample_at(&self, at: f64, held: &Range<i64>) -> f32 {
        let base = whole_frame(at);
        let fading = self
            .dry
            .is_some_and(|dry| (0..FADE_FRAMES).contains(&(base - dry.end)));
        if !held.contains(&base) && !fading {
            return 0.0;
        }
        let fraction = at - at.floor();
        if fraction == 0.0 && self.cutoff >= 1.0 {
            return to_sample(self.heard(base, held));
        }
        let first = base - to_signed(TAPS / 2 - 1);
        let plain = self.dry.is_none()
            && self
                .resume
                .is_none_or(|resume| first >= resume.from + FADE_FRAMES);
        if let Some(window) = self.window(first, held).filter(|_| plain) {
            return self.filter(fraction, window.iter().map(|sample| f64::from(*sample)));
        }
        self.filter(fraction, (first..).map(|frame| self.heard(frame, held)))
    }

    fn heard(&self, frame: i64, held: &Range<i64>) -> f64 {
        if let Some(dry) = self.dry.filter(|dry| frame >= dry.end) {
            return f64::from(dry.tail(frame));
        }
        let Some(resume) = self.resume else {
            return self.read(frame, held);
        };
        if frame >= resume.from {
            let left = fade(frame - resume.from, FADE_FRAMES);
            return self.read(frame, held) + f64::from(resume.offset * left);
        }
        if frame >= resume.before.end {
            return f64::from(resume.before.tail(frame));
        }
        self.read(frame, held)
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a phase is below the phase count"
    )]
    fn filter(&self, fraction: f64, samples: impl Iterator<Item = f64>) -> f32 {
        let place = fraction * to_float(PHASES);
        let phase = (place.floor() as usize).min(PHASES - 1);
        let blend = place - to_float(phase);
        let before = &self.table[phase * TAPS..][..TAPS];
        let after = &self.table[(phase + 1) * TAPS..][..TAPS];
        let mut sum = 0.0;
        for ((sample, low), high) in samples.zip(before).zip(after) {
            sum += sample * (low + (high - low) * blend);
        }
        to_sample(sum)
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

#[expect(
    clippy::cast_possible_truncation,
    reason = "a position is a frame of a recording"
)]
fn whole_frame(position: f64) -> i64 {
    position.floor() as i64
}

#[expect(clippy::cast_possible_truncation, reason = "a sample is stored as f32")]
const fn to_sample(value: f64) -> f32 {
    value as f32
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
    use crate::page_mix::FADE_FRAMES;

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
        let mut ring = filled(&samples);
        let mut output = vec![0.0; 1024];
        let next = ring.render(&mut output, 1000.0, 1.0);
        assert_eq!(output, samples[1000..2024]);
        assert!((next - 2024.0).abs() < f64::EPSILON);
    }

    #[test]
    fn reads_a_tone_between_frames() {
        for frequency in [440.0, 5000.0, 12_000.0, 19_000.0] {
            let samples = tone(frequency, 8192);
            let mut ring = filled(&samples);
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
        let mut ring = filled(&samples);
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

    fn steepest_step(samples: &[f32]) -> f32 {
        samples
            .windows(2)
            .fold(0.0_f32, |most, pair| most.max((pair[1] - pair[0]).abs()))
    }

    #[test]
    fn reads_silence_outside_what_was_written() {
        let mut ring = filled(&tone(440.0, 1000));
        let mut output = vec![1.0; 16];
        let faded = f64::from(u32::try_from(1000 + FADE_FRAMES).unwrap());
        ring.render(&mut output, faded + 0.5, 1.0);
        assert!(output.iter().all(|value| *value == 0.0));
        let mut empty = CaptureRing::new();
        empty.render(&mut output, 10.5, 1.0);
        assert!(output.iter().all(|value| *value == 0.0));
    }

    #[test]
    fn fades_out_past_its_end_as_the_frames_that_come_later_are_filled() {
        let samples = tone(440.0, 8192);
        let faded = 2000 + usize::try_from(FADE_FRAMES).unwrap();
        for start in [0.0, 0.5] {
            let mut ring = filled(&samples[..2000]);
            let mut dry = vec![1.0; 2600];
            ring.render(&mut dry, start, 1.0);
            let step = steepest_step(&dry[1999..faded]);
            assert!(step <= steepest_step(&samples), "{start}: {step}");
            assert!(dry[faded..].iter().all(|value| *value == 0.0), "{start}");
            ring.write(3000, &samples[3000..]);
            let mut filled_later = vec![0.0; 2600];
            ring.render(&mut filled_later, start, 1.0);
            assert_eq!(dry[2000..faded], filled_later[2000..faded], "{start}");
        }
    }

    fn ran_dry(samples: &[f32], past: usize) -> (CaptureRing, Vec<f32>, f64) {
        let mut ring = filled(&samples[..2000]);
        let mut dry = vec![0.0; 2000 + past];
        let at = ring.render(&mut dry, 0.0, 1.0);
        (ring, dry, at)
    }

    #[test]
    fn keeps_fading_from_where_it_ran_dry_as_samples_come_that_playback_passed() {
        let samples = tone(440.0, 8192);
        for (past, late) in [(300, 200), (100, 50), (500, 480), (300, 300)] {
            let (mut ring, dry, at) = ran_dry(&samples, past);
            let (mut untouched, _, _) = ran_dry(&samples, past);
            assert_eq!(ring.write(2000, &samples[2000..2000 + late]), 0);
            assert_eq!(ring.held(), 0..i64::try_from(2000 + late).unwrap());
            let mut after = vec![1.0; 600];
            ring.render(&mut after, at, 1.0);
            let mut expected = vec![0.0; 600];
            untouched.render(&mut expected, at, 1.0);
            assert_eq!(after, expected, "{past} / {late}");
            let step = (after[0] - dry[dry.len() - 1]).abs();
            assert!(step <= steepest_step(&samples), "{past} / {late}: {step}");
        }
    }

    fn resumed(samples: &[f32], start: f64, past: usize, reach: usize) -> (f32, Vec<f32>) {
        let mut ring = filled(&samples[..2000]);
        let mut dry = vec![0.0; 2000 + past];
        let at = ring.render(&mut dry, start, 1.0);
        ring.write(2000, &samples[2000..2000 + past + reach]);
        let mut after = vec![1.0; 600];
        ring.render(&mut after, at, 1.0);
        (dry[dry.len() - 1], after)
    }

    #[test]
    fn fades_from_where_it_ran_dry_into_samples_that_reach_the_frame_it_reads_next() {
        let samples = tone(440.0, 8192);
        let steepest = steepest_step(&samples);
        let faded = usize::try_from(FADE_FRAMES).unwrap();
        let cases = [0.0, 0.5]
            .into_iter()
            .flat_map(|start| [1, 100, 255, 300].map(|past| (start, past)))
            .flat_map(|(start, past)| [1, 3000].map(|reach| (start, past, reach)));
        for (start, past, reach) in cases {
            let case = format!("{start} / {past} / {reach}");
            let (last, after) = resumed(&samples, start, past, reach);
            let junction = (after[0] - last).abs();
            assert!(junction <= steepest, "{case}: {junction}");
            let largest = steepest_step(&after);
            assert!(largest <= steepest * 1.25, "{case}: {largest}");
            if reach == 1 {
                let silent = &after[faded + 1..];
                assert!(silent.iter().all(|value| *value == 0.0), "{case}");
            } else if start == 0.0 {
                let from = 2000 + past + faded;
                assert_eq!(after[faded..], samples[from..from + 600 - faded], "{case}");
            }
        }
    }

    #[test]
    fn plays_samples_that_came_after_playback_passed_them_when_it_goes_back() {
        let samples = tone(440.0, 8192);
        let (mut ring, _, at) = ran_dry(&samples, 300);
        ring.write(2000, &samples[2000..2200]);
        let mut silent = vec![1.0; 128];
        ring.render(&mut silent, at, 1.0);
        assert!(silent.iter().all(|value| *value == 0.0));
        let mut back = vec![0.0; 400];
        ring.render(&mut back, 2050.0, 1.0);
        assert_eq!(back[..150], samples[2050..2200]);
        let step = steepest_step(&back);
        assert!(step <= steepest_step(&samples), "{step}");
        let (mut went_on, _, dry_at) = ran_dry(&samples, 100);
        went_on.write(2000, &samples[2000..4000]);
        let mut on = vec![0.0; 128];
        went_on.render(&mut on, dry_at, 1.0);
        went_on.render(&mut back, 2010.0, 1.0);
        assert_eq!(back[..], samples[2010..2410]);
    }

    #[test]
    fn crosses_frames_the_device_never_gave_without_a_step() {
        let samples = tone(300.0, 8192);
        let steepest = steepest_step(&samples);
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
            let step = steepest_step(&output[1999..=resumed]);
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
        let faded = 5096 + usize::try_from(FADE_FRAMES).unwrap();
        assert!(output[faded..].iter().all(|sample| *sample == 0.0));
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
        let mut output = vec![0.0; 300];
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
