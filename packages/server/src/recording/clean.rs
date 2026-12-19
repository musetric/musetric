use std::{
    collections::HashSet,
    num::NonZero,
    sync::Arc,
    thread::{self, available_parallelism},
};

use musetric_db::{BoxedError, RecordingPiece, RecordingRun, blob_path};
use musetric_dsp::{
    CHANNELS,
    cancel::{SpeakerPath, Take, Workers, take_out_song},
};
use tokio::{
    fs::{read as read_file, remove_dir_all, write as write_file},
    sync::oneshot,
};

use super::background::lower_priority;
use crate::{
    blobs::{StagedBlob, cleaning_area, stage_blob},
    publish::publish,
    recording::store::{read_pcm, read_project_state, read_sample_rate, write_samples},
    storage::{Storage, read_database},
};

const FULL_SCALE: f32 = 32768.0;
const LOST_FRAMES: usize = 32;
const SAME_FRAMES: usize = 32;
const OFFSET_REACH: i64 = 2;

fn to_float(sample: i16) -> f32 {
    f32::from(sample) / FULL_SCALE
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the sample is rounded and clamped to the range of a sample"
)]
fn to_sample(value: f32) -> i16 {
    (value * FULL_SCALE)
        .round()
        .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
}

pub(crate) type PlayerBusy = Arc<dyn Fn() -> bool + Send + Sync>;

#[derive(Clone)]
pub(crate) struct CleaningWorkers {
    busy: Option<PlayerBusy>,
    cores: usize,
}

impl CleaningWorkers {
    pub(crate) fn new(busy: Option<PlayerBusy>) -> Self {
        let cores = available_parallelism().map_or(1, NonZero::get);
        Self { busy, cores }
    }
}

impl Workers for CleaningWorkers {
    fn count(&self) -> usize {
        if self.busy.as_ref().is_some_and(|busy| busy()) {
            (self.cores / 2).max(1)
        } else {
            self.cores.saturating_sub(1).max(1)
        }
    }

    fn begin(&self) {
        lower_priority();
    }
}

fn stretches(length: usize, holds: impl Fn(usize) -> bool) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut index = 0;
    while index < length {
        let start = index;
        while index < length && holds(index) {
            index += 1;
        }
        if index == start {
            index += 1;
        } else {
            found.push((start, index));
        }
    }
    found
}

pub(super) fn clean_run(
    sung: &[i16],
    played: &[i16],
    (sample_rate, hint): (u32, Option<&SpeakerPath>),
    workers: &dyn Workers,
) -> (Vec<i16>, Option<SpeakerPath>) {
    let take: Vec<f32> = sung.iter().copied().map(to_float).collect();
    let speaker: Vec<[f32; CHANNELS]> = played
        .as_chunks::<CHANNELS>()
        .0
        .iter()
        .map(|pair| pair.map(to_float))
        .collect();
    let found = take_out_song(
        &Take {
            sung: &take,
            played: &speaker,
            sample_rate,
            hint,
        },
        workers,
    );
    let mut cleaned: Vec<i16> = found.take.into_iter().map(to_sample).collect();
    for (start, end) in stretches(sung.len(), |index| sung[index] == 0) {
        if end - start >= LOST_FRAMES {
            cleaned[start..end].fill(0);
        }
    }
    (cleaned, found.path)
}

pub(crate) struct CleanedRun {
    run: RecordingRun,
    raw: Vec<i16>,
    cleaned: Vec<i16>,
    path: Option<SpeakerPath>,
}

impl CleanedRun {
    fn place(&self, offset: i64, index: usize) -> Option<usize> {
        let at = usize::try_from(offset + i64::try_from(index).ok()?).ok()?;
        (at < self.raw.len()).then_some(at)
    }

    fn holds_at(&self, offset: i64, index: usize, sample: i16) -> bool {
        self.place(offset, index)
            .is_some_and(|at| self.raw[at] == sample)
    }

    fn holds_sound_of(&self, piece: &RecordingPiece) -> bool {
        let run = &self.run.piece;
        piece.song_reaches_microphone
            && piece.tempo.to_bits() == run.tempo.to_bits()
            && piece.transpose == run.transpose
            && piece.octave == run.octave
    }

    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        reason = "frame positions stay far below 2^53, and the offset is rounded before it is used"
    )]
    fn offset_in(&self, piece: &RecordingPiece, samples: &[i16]) -> Option<i64> {
        let run = &self.run.piece;
        let expected =
            ((piece.song_start_frame - run.song_start_frame) as f64 / run.tempo).round() as i64;
        (expected - OFFSET_REACH..=expected + OFFSET_REACH)
            .map(|offset| {
                let same = (0..samples.len())
                    .filter(|index| self.holds_at(offset, *index, samples[*index]))
                    .count();
                (same, offset)
            })
            .max()
            .filter(|(same, _)| *same >= SAME_FRAMES)
            .map(|(_, offset)| offset)
    }

    pub(super) fn put_into(&self, piece: &RecordingPiece, samples: &[i16]) -> Option<Vec<i16>> {
        if !self.holds_sound_of(piece) {
            return None;
        }
        let offset = self.offset_in(piece, samples)?;
        let mut put = samples.to_vec();
        let same = stretches(samples.len(), |index| {
            self.holds_at(offset, index, samples[index])
        });
        for (start, end) in same {
            let Some(from) = self.place(offset, start) else {
                continue;
            };
            if end - start >= SAME_FRAMES {
                put[start..end].copy_from_slice(&self.cleaned[from..from + end - start]);
            }
        }
        (put != samples).then_some(put)
    }
}

pub(crate) async fn next_uncleaned_run(
    storage: &Arc<Storage>,
    recording_id: i64,
    failed: &HashSet<String>,
) -> Result<Option<RecordingRun>, BoxedError> {
    let runs = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    Ok(runs
        .into_iter()
        .find(|run| !run.cleaned && !failed.contains(&run.piece.blob_id)))
}

async fn read_speaker_path(storage: &Arc<Storage>, recording_id: i64) -> Option<SpeakerPath> {
    let blob_id = read_database(storage, move |database| database.speaker_path(recording_id))
        .await
        .ok()??;
    let bytes = read_file(blob_path(&storage.blobs_path, &blob_id))
        .await
        .ok()?;
    SpeakerPath::from_bytes(&bytes)
}

pub(crate) async fn clean_run_later(
    storage: &Arc<Storage>,
    recording_id: i64,
    run: RecordingRun,
    workers: CleaningWorkers,
) -> Result<CleanedRun, BoxedError> {
    let sample_rate = read_sample_rate(storage, recording_id)
        .await?
        .ok_or("The recording is missing")?;
    let raw = read_pcm(&blob_path(&storage.blobs_path, &run.piece.blob_id))
        .await?
        .ok_or("The run as it was sung is missing")?;
    let played = read_pcm(&blob_path(&storage.blobs_path, &run.played_blob_id))
        .await?
        .ok_or("The song the speaker played is missing")?;
    let hint = read_speaker_path(storage, recording_id).await;
    let sung = raw.clone();
    let rate = u32::try_from(sample_rate)?;
    let (sender, receiver) = oneshot::channel();
    thread::Builder::new()
        .name("musetric-cleaning".to_owned())
        .spawn(move || {
            workers.begin();
            let _ = sender.send(clean_run(&sung, &played, (rate, hint.as_ref()), &workers));
        })?;
    let (cleaned, path) = receiver.await?;
    Ok(CleanedRun {
        run,
        raw,
        cleaned,
        path,
    })
}

pub(crate) struct CleanedPieces {
    recording_id: i64,
    seen: (Vec<RecordingPiece>, Vec<RecordingRun>),
    pieces: Vec<RecordingPiece>,
    runs: Vec<RecordingRun>,
    fresh_applied: bool,
    speaker_path: Option<String>,
    blobs: Vec<StagedBlob>,
}

impl CleanedPieces {
    pub(crate) async fn discard(self) {
        for blob in &self.blobs {
            blob.discard().await;
        }
    }
}

pub(crate) async fn stage_cleaned(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    cleaned: &CleanedRun,
) -> Result<Option<CleanedPieces>, BoxedError> {
    let Some((recording, pieces)) = read_project_state(storage, project_id, recording_id).await?
    else {
        return Ok(None);
    };
    let runs = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    let blob_id = &cleaned.run.piece.blob_id;
    if !runs
        .iter()
        .any(|run| &run.piece.blob_id == blob_id && !run.cleaned)
    {
        return Ok(None);
    }
    let sample_rate = recording
        .audio
        .as_ref()
        .ok_or("The recording is missing")?
        .sample_rate;
    let area = cleaning_area(&storage.work_path, project_id);
    let _ = remove_dir_all(&area).await;
    let mut staged = CleanedPieces {
        recording_id,
        seen: (pieces.clone(), runs.clone()),
        pieces: Vec::with_capacity(pieces.len()),
        runs,
        fresh_applied: recording.fresh_applied,
        speaker_path: None,
        blobs: Vec::new(),
    };
    for piece in pieces {
        let samples = if cleaned.holds_sound_of(&piece) {
            read_pcm(&blob_path(&storage.blobs_path, &piece.blob_id)).await?
        } else {
            None
        };
        let Some(put) = samples.and_then(|held| cleaned.put_into(&piece, &held)) else {
            staged.pieces.push(piece);
            continue;
        };
        let blob = stage_blob(&area, &storage.blobs_path);
        write_samples(&blob, &put, sample_rate).await?;
        staged.pieces.push(RecordingPiece {
            blob_id: blob.blob_id().to_owned(),
            ..piece
        });
        staged.blobs.push(blob);
    }
    if let Some(path) = &cleaned.path {
        let blob = stage_blob(&area, &storage.blobs_path);
        blob.create().await?;
        write_file(blob.path(), path.to_bytes()).await?;
        staged.speaker_path = Some(blob.blob_id().to_owned());
        staged.blobs.push(blob);
    }
    for run in &mut staged.runs {
        if &run.piece.blob_id == blob_id {
            run.cleaned = true;
        }
    }
    Ok(Some(staged))
}

pub(crate) async fn publish_cleaned(
    storage: &Arc<Storage>,
    project_id: i64,
    staged: CleanedPieces,
) -> Result<bool, BoxedError> {
    let CleanedPieces {
        recording_id,
        seen,
        pieces,
        runs,
        fresh_applied,
        speaker_path,
        blobs,
    } = staged;
    let now = read_project_state(storage, project_id, recording_id).await?;
    let stored = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    let unchanged = now.is_some_and(|(recording, stored_pieces)| {
        recording.fresh_applied == fresh_applied && (stored_pieces, stored) == seen
    });
    if !unchanged {
        for blob in &blobs {
            blob.discard().await;
        }
        return Ok(false);
    }
    let committed: Vec<&StagedBlob> = blobs.iter().collect();
    let published = publish(storage, &committed, move |writer| {
        writer.replace_cleaned_pieces(
            recording_id,
            (&pieces, &runs),
            (fresh_applied, speaker_path.as_deref()),
        )
    })
    .await;
    if published.is_err() {
        for blob in &blobs {
            let _ = blob.reclaim().await;
            blob.discard().await;
        }
    }
    published.map(|()| true)
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingLayer, RecordingPiece, RecordingRun};

    use std::sync::Arc;

    use musetric_dsp::cancel::Workers;

    use super::{CleanedRun, CleaningWorkers, clean_run};

    fn hiss(length: usize, seed: u64) -> Vec<i16> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state
                    .wrapping_mul(6_364_136_223_846_793_005)
                    .wrapping_add(1_442_695_040_888_963_407);
                i16::try_from((state >> 52) % 2_001).unwrap_or(0) - 1_000
            })
            .collect()
    }

    fn piece(start: i64, length: usize, on_the_speaker: bool) -> RecordingPiece {
        RecordingPiece {
            blob_id: "piece".to_owned(),
            layer: RecordingLayer::Base,
            song_start_frame: start,
            frame_count: i64::try_from(length).unwrap_or(0),
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: on_the_speaker,
        }
    }

    fn cleaned_run(raw: Vec<i16>) -> CleanedRun {
        let cleaned = raw.iter().map(|sample| sample / 2).collect();
        CleanedRun {
            run: RecordingRun {
                piece: piece(1_000, raw.len(), true),
                played_blob_id: "played".to_owned(),
                cleaned: false,
            },
            raw,
            cleaned,
            path: None,
        }
    }

    #[test]
    fn puts_the_cleaned_run_only_where_a_piece_still_holds_it_as_it_was_sung() {
        let run = cleaned_run(hiss(4_000, 1));
        let later = hiss(500, 2);
        let mut samples = later.clone();
        samples.extend_from_slice(&run.raw[1_500..3_000]);

        let put = run
            .put_into(&piece(2_000, samples.len(), true), &samples)
            .expect("the piece holds part of the run");

        assert_eq!(put[..500], later);
        assert_eq!(put[500..], run.cleaned[1_500..3_000]);
    }

    #[test]
    fn leaves_a_piece_sung_in_headphones_or_by_another_take_as_it_is() {
        let run = cleaned_run(hiss(4_000, 1));
        let held = run.raw[1_000..2_000].to_vec();

        assert_eq!(run.put_into(&piece(2_000, 1_000, false), &held), None);
        assert_eq!(
            run.put_into(&piece(2_000, 1_000, true), &hiss(1_000, 3)),
            None
        );
    }

    fn workers(cores: usize, busy: Option<bool>) -> CleaningWorkers {
        CleaningWorkers {
            busy: busy.map(|playing| Arc::new(move || playing) as super::PlayerBusy),
            cores,
        }
    }

    #[test]
    fn cleans_with_half_the_cores_while_the_player_is_busy() {
        let counts =
            |cores| [Some(true), Some(false), None].map(|busy| workers(cores, busy).count());
        assert_eq!(counts(8), [4, 7, 7]);
        assert_eq!(counts(3), [1, 2, 2]);
        assert_eq!(counts(2), [1, 1, 1]);
        assert_eq!(counts(1), [1, 1, 1]);
    }

    #[test]
    fn keeps_what_the_microphone_lost_silent() {
        let mut sung = hiss(48_000, 4);
        sung[10_000..20_000].fill(0);
        let played: Vec<i16> = hiss(96_000, 5);

        let (cleaned, _) = clean_run(&sung, &played, (48_000, None), &1);

        assert_eq!(cleaned.len(), sung.len());
        assert!(cleaned[10_000..20_000].iter().all(|sample| *sample == 0));
    }
}
