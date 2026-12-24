use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

use musetric_db::RecordingPiece;
use musetric_dsp::{
    gap::fade,
    join::{CrossedEdges, FADE},
    mix::decibels_to_gain,
};

use super::manifest::RunTap;

pub(super) type PcmCache = HashMap<String, Vec<i16>>;

struct Gained<'take> {
    pieces: &'take [&'take RecordingPiece],
    gains: &'take [f32],
    pcm: &'take PcmCache,
}

impl Gained<'_> {
    fn at(&self, song_frame: f64) -> Option<(i16, f32)> {
        self.pieces
            .iter()
            .zip(self.gains)
            .rev()
            .find_map(|(piece, gain)| Some((sample_at(piece, song_frame, self.pcm)?, *gain)))
    }
}

struct Under<'take> {
    runs: Gained<'take>,
    below: Gained<'take>,
}

impl Under<'_> {
    fn at(&self, song_frame: f64) -> Option<(i16, f32)> {
        self.runs
            .at(song_frame)
            .or_else(|| self.below.at(song_frame))
    }
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a gain of a few dozen decibels is far inside the f32 range"
)]
fn gain_of(piece: &RecordingPiece) -> f32 {
    decibels_to_gain(piece.take.gain_db) as f32
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a gain of a few dozen decibels is far inside the f32 range"
)]
fn gain_before_correction(run: &RecordingPiece) -> f32 {
    decibels_to_gain(run.take.gain_db - run.take.correction_db) as f32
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
    let layers: Vec<&RecordingPiece> = runs.iter().collect();
    let run_gains: Vec<f32> = runs.iter().map(gain_before_correction).collect();
    let below_gains: Vec<f32> = below.iter().copied().map(gain_of).collect();
    for (index, run) in runs.iter().enumerate() {
        let Some(mut samples) = pcm.remove(&run.blob_id) else {
            continue;
        };
        let crossed_edges = CrossedEdges {
            rose: index == 0 || !goes_on(&runs[index - 1], run),
            falls: runs.get(index + 1).is_none_or(|next| !goes_on(run, next)),
        };
        let length = samples
            .len()
            .min(usize::try_from(run.frame_count).unwrap_or(0));
        let reach = length.min(FADE);
        let under = Under {
            runs: Gained {
                pieces: &layers[..index],
                gains: &run_gains[..index],
                pcm,
            },
            below: Gained {
                pieces: below,
                gains: &below_gains,
                pcm: below_pcm,
            },
        };
        let mut changed = false;
        for frame in edges(length, reach, crossed_edges) {
            let weight = 1.0 - crossed_edges.own_share(to_signed(frame), to_signed(length));
            if weight <= 0.0 {
                continue;
            }
            let Some((sample, gain)) = under.at(song_frame(run, frame)) else {
                continue;
            };
            if sample != 0 {
                let level = gain / run_gains[index];
                samples[frame] = add(samples[frame], f32::from(sample) * weight * level);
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

fn to_signed(frames: usize) -> i64 {
    i64::try_from(frames).unwrap_or(i64::MAX)
}

fn edges(
    length: usize,
    reach: usize,
    CrossedEdges { rose, falls }: CrossedEdges,
) -> impl Iterator<Item = usize> {
    let head: Range<usize> = 0..if rose { reach } else { 0 };
    let tail_start = if falls { length - reach } else { length };
    head.clone().chain(tail_start.max(head.end)..length)
}

fn falling_at(frame: usize, length: usize, reach: usize) -> f32 {
    let Some(into) = frame.checked_sub(length - reach) else {
        return 1.0;
    };
    fade(to_signed(into), to_signed(reach))
}

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn song_span(piece: &RecordingPiece) -> (f64, f64) {
    let start = piece.song_start_frame as f64;
    (start, start + piece.frame_count as f64 * piece.take.tempo)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "frame positions stay far below 2^53"
)]
fn song_frame(run: &RecordingPiece, frame: usize) -> f64 {
    run.song_start_frame as f64 + frame as f64 * run.take.tempo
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
    let at = ((song_frame - piece.song_start_frame as f64) / piece.take.tempo).round() as i64;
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

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingPiece, RecordingTake};
    use musetric_dsp::{
        join::{FADE, rise},
        mix::decibels_to_gain,
    };

    use super::{PcmCache, cross_runs, falling_at};

    const BASE: i16 = 4_000;
    const RUN_FRAMES: usize = 1_000;

    fn piece(
        blob_id: &str,
        song_start_frame: i64,
        frame_count: usize,
        gain_db: f64,
    ) -> RecordingPiece {
        RecordingPiece {
            take: RecordingTake {
                id: blob_id.to_owned(),
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db,
                correction_db: 0.0,
                moved_frames: 0,
                song_reaches_microphone: false,
            },
            blob_id: blob_id.to_owned(),
            song_start_frame,
            frame_count: i64::try_from(frame_count).expect("the piece should fit"),
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a test voice stays far inside the range of a sample"
    )]
    fn faded_voice(level: f64) -> Vec<i16> {
        (0..RUN_FRAMES)
            .map(|frame| {
                let faded = f64::from(rise(frame) * falling_at(frame, RUN_FRAMES, FADE));
                (level * faded).round() as i16
            })
            .collect()
    }

    #[test]
    fn keeps_the_level_through_the_join_of_a_run_over_a_base_of_another_gain() {
        let level = f64::from(BASE);
        let gain = decibels_to_gain(12.0);
        let below = piece("below", 0, 2_000, 0.0);
        let run = piece("run", 500, RUN_FRAMES, 12.0);
        let mut pcm = PcmCache::from([("run".to_owned(), faded_voice(level / gain))]);
        let below_pcm = PcmCache::from([("below".to_owned(), vec![BASE; 2_000])]);

        let crossed = cross_runs(std::slice::from_ref(&run), &mut pcm, &[&below], &below_pcm);

        assert!(crossed.contains("run"));
        for (frame, sample) in pcm["run"].iter().enumerate() {
            let heard = f64::from(*sample) * gain;
            assert!((heard - level).abs() < 2.0 * gain, "{frame}: {heard}");
        }
    }
}
