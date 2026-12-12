use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use musetric_db::RecordingPiece;
use musetric_dsp::{
    gap::fade,
    join::{FADE, rise},
};

use super::manifest::RunTap;

pub(super) type PcmCache = HashMap<String, Vec<i16>>;

struct Under<'take> {
    runs: &'take [RecordingPiece],
    pcm: &'take PcmCache,
    below: &'take [&'take RecordingPiece],
    below_pcm: &'take PcmCache,
}

impl Under<'_> {
    fn at(&self, song_frame: f64) -> Option<i16> {
        self.runs
            .iter()
            .rev()
            .find_map(|run| sample_at(run, song_frame, self.pcm))
            .or_else(|| {
                self.below
                    .iter()
                    .rev()
                    .find_map(|piece| sample_at(piece, song_frame, self.below_pcm))
            })
    }
}

pub(super) fn overlaps(piece: &RecordingPiece, runs: &[RecordingPiece]) -> bool {
    let (start, end) = song_span(piece);
    runs.iter().any(|run| {
        let (run_start, run_end) = song_span(run);
        start < run_end && run_start < end
    })
}

pub(super) fn end_at_tap(
    runs: &mut [RecordingPiece],
    pcm: &mut PcmCache,
    heard: Option<&RunTap>,
    below: &[&RecordingPiece],
) -> Option<String> {
    let tap = heard?;
    let (last, earlier) = runs.split_last_mut()?;
    if last.blob_id != tap.blob_id || tap.offset <= 0 || tap.offset >= last.frame_count {
        return None;
    }
    let first = usize::try_from(tap.offset).ok()?;
    let length = usize::try_from(last.frame_count).ok()?;
    let end = (first..length).find(|frame| {
        let at = song_frame(last, *frame);
        earlier
            .iter()
            .chain(below.iter().copied())
            .any(|piece| recorded_at(piece, at).is_some())
    })?;
    let samples = pcm.get_mut(&last.blob_id)?;
    samples.truncate(end);
    let reach = end.min(FADE);
    let start = end - reach;
    for (into, sample) in samples[start..].iter_mut().enumerate() {
        *sample = scale(*sample, falling_at(start + into, end, reach));
    }
    last.frame_count = i64::try_from(end).ok()?;
    Some(last.blob_id.clone())
}

pub(super) fn cross_runs(
    runs: &[RecordingPiece],
    pcm: &mut PcmCache,
    below: &[&RecordingPiece],
    below_pcm: &PcmCache,
) -> HashSet<String> {
    let mut crossed = HashSet::new();
    for (index, run) in runs.iter().enumerate() {
        let Some(mut samples) = pcm.remove(&run.blob_id) else {
            continue;
        };
        let rose = index == 0 || !goes_on(&runs[index - 1], run);
        let falls = runs.get(index + 1).is_none_or(|next| !goes_on(run, next));
        let length = samples
            .len()
            .min(usize::try_from(run.frame_count).unwrap_or(0));
        let reach = length.min(FADE);
        let under = Under {
            runs: &runs[..index],
            pcm,
            below,
            below_pcm,
        };
        let mut changed = false;
        for frame in edges(length, reach, rose, falls) {
            let rising = if rose { rise(frame) } else { 1.0 };
            let falling = if falls {
                falling_at(frame, length, reach)
            } else {
                1.0
            };
            let weight = 1.0 - rising * falling;
            if weight <= 0.0 {
                continue;
            }
            let Some(sample) = under.at(song_frame(run, frame)) else {
                continue;
            };
            if sample != 0 {
                samples[frame] = add(samples[frame], f32::from(sample) * weight);
                changed = true;
            }
        }
        if changed {
            crossed.insert(run.blob_id.clone());
        }
        pcm.insert(run.blob_id.clone(), samples);
    }
    crossed
}

fn edges(length: usize, reach: usize, rose: bool, falls: bool) -> impl Iterator<Item = usize> {
    let head: Range<usize> = 0..if rose { reach } else { 0 };
    let tail_start = if falls { length - reach } else { length };
    head.clone().chain(tail_start.max(head.end)..length)
}

fn falling_at(frame: usize, length: usize, reach: usize) -> f32 {
    let Some(into) = frame.checked_sub(length - reach) else {
        return 1.0;
    };
    fade(
        i64::try_from(into).unwrap_or(i64::MAX),
        i64::try_from(reach).unwrap_or(i64::MAX),
    )
}

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn song_span(piece: &RecordingPiece) -> (f64, f64) {
    let start = piece.song_start_frame as f64;
    (start, start + piece.frame_count as f64 * piece.tempo)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn song_frame(run: &RecordingPiece, frame: usize) -> f64 {
    run.song_start_frame as f64 + frame as f64 * run.tempo
}

fn goes_on(earlier: &RecordingPiece, later: &RecordingPiece) -> bool {
    let (_, end) = song_span(earlier);
    let (start, _) = song_span(later);
    (end - start).abs() < 1.0
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn recorded_at(piece: &RecordingPiece, song_frame: f64) -> Option<usize> {
    let at = ((song_frame - piece.song_start_frame as f64) / piece.tempo).round() as i64;
    if at < 0 || at >= piece.frame_count {
        return None;
    }
    usize::try_from(at).ok()
}

fn sample_at(piece: &RecordingPiece, song_frame: f64, pcm: &PcmCache) -> Option<i16> {
    pcm.get(&piece.blob_id)?
        .get(recorded_at(piece, song_frame)?)
        .copied()
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the product is rounded and clamped to the range of a sample"
)]
fn scale(sample: i16, weight: f32) -> i16 {
    (f32::from(sample) * weight)
        .round()
        .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sum is rounded and clamped to the range of a sample"
)]
fn add(sample: i16, added: f32) -> i16 {
    (f32::from(sample) + added)
        .round()
        .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}
