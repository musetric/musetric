use std::{collections::HashMap, io, path::Path, sync::Arc};

use musetric_db::{
    BoxedError, Recording, RecordingAudio, RecordingLayer, RecordingPiece, RecordingRun, blob_path,
};
use musetric_dsp::{mix::decibels_to_gain, peaks::WAVE_PEAK_COUNT};
use tokio::fs::{
    create_dir_all, metadata, read as read_file, rename, try_exists, write as write_file,
};

use crate::{
    blobs::{StagedBlob, stage_blob},
    publish::publish,
    recording::{
        area::StorageFault,
        beside::keep_runs,
        cross::{PcmCache, cross_runs, end_at_tap, overlaps},
        manifest::{RunTap, TakeManifest, unsaved_recordings, write_manifest},
        plan::{PlannedPiece, base_pieces, fresh_pieces, keep_base, merge_fresh, plan_take},
        voice::{TakeVoice, voice_of},
    },
    storage::{Storage, read_database, write_database},
    wav::{BYTES_PER_SAMPLE, HEADER_BYTE_LENGTH, create_header},
};

const FULL_SCALE: f64 = 32768.0;
const PEAK_BYTE_LENGTH: usize = WAVE_PEAK_COUNT * 2 * 4;
const MISSING_RECORDING: &str = "The recording is missing";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct History {
    pub(crate) can_undo: bool,
    pub(crate) can_redo: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct TakeFormat {
    pub sample_rate: i64,
    pub frame_count: i64,
    pub tempo: f64,
    pub transpose: i64,
    pub octave: i64,
    pub gain_db: f64,
    pub song_reaches_microphone: bool,
}

impl TakeFormat {
    pub(crate) fn is_valid(&self) -> bool {
        self.sample_rate > 0
            && self.frame_count >= 0
            && self.tempo.is_finite()
            && self.tempo > 0.0
            && self.gain_db.is_finite()
    }
}

pub(crate) struct TakeRun {
    pub(crate) blob: StagedBlob,
    pub(crate) piece: RecordingPiece,
    pub(crate) played: Option<StagedBlob>,
}

pub(crate) struct FinishedTake<'area> {
    pub(crate) area: &'area Path,
    pub(crate) runs: Vec<TakeRun>,
    pub(crate) tap: Option<RunTap>,
    pub(crate) manifest: Option<TakeManifest>,
}

pub(crate) struct Sounding {
    pub(crate) sample_rate: i64,
    pub(crate) pieces: Vec<RecordingPiece>,
}

pub(crate) struct RecordingSummary {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) active: bool,
    pub(crate) history: History,
    pub(crate) voice: TakeVoice,
    pub(crate) empty: bool,
    pub(crate) lost: bool,
    pub(crate) unsaved: Vec<StorageFault>,
}

async fn read_state(
    storage: &Arc<Storage>,
    recording_id: i64,
) -> Result<Option<(Recording, Vec<RecordingPiece>)>, BoxedError> {
    read_database(storage, move |database| {
        let Some(recording) = database.recording(recording_id)? else {
            return Ok(None);
        };
        let pieces = database.recording_pieces(recording_id)?;
        Ok(Some((recording, pieces)))
    })
    .await
}

pub(super) async fn read_project_state(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<Option<(Recording, Vec<RecordingPiece>)>, BoxedError> {
    Ok(read_state(storage, recording_id)
        .await?
        .filter(|(recording, _)| recording.project_id == project_id))
}

fn history_of(recording: &Recording, pieces: &[RecordingPiece]) -> History {
    let has_fresh = pieces
        .iter()
        .any(|piece| piece.layer == RecordingLayer::Fresh);
    History {
        can_undo: has_fresh && recording.fresh_applied,
        can_redo: has_fresh && !recording.fresh_applied,
    }
}

pub(crate) async fn read_recordings(
    storage: &Arc<Storage>,
    project_id: i64,
) -> Result<Vec<RecordingSummary>, BoxedError> {
    let listed = read_database(storage, move |database| {
        let mut listed = Vec::new();
        for recording in database.recordings(project_id)? {
            let pieces = database.recording_pieces(recording.id)?;
            let history = history_of(&recording, &pieces);
            let voice = voice_of(
                recording.fresh_applied,
                &database.recording_runs(recording.id)?,
            );
            let heard: Vec<String> = sounding(&recording, &pieces)
                .into_iter()
                .map(|piece| piece.blob_id.clone())
                .collect();
            listed.push((recording, (history, voice), heard));
        }
        Ok(listed)
    })
    .await?;
    let mut left = unsaved_recordings(storage, project_id).await;
    let mut gone: HashMap<String, bool> = HashMap::new();
    let mut summaries = Vec::with_capacity(listed.len());
    for (recording, (history, voice), heard) in listed {
        let mut lost = false;
        for blob_id in &heard {
            let missing = if let Some(missing) = gone.get(blob_id) {
                *missing
            } else {
                let missing = matches!(has_file(storage, blob_id).await, Ok(false));
                gone.insert(blob_id.clone(), missing);
                missing
            };
            if missing {
                lost = true;
                break;
            }
        }
        let unsaved = left.remove(&recording.id).unwrap_or_default();
        let waits = unsaved.iter().any(|fault| *fault != StorageFault::Damaged);
        summaries.push(RecordingSummary {
            id: recording.id,
            history: if waits { History::default() } else { history },
            voice: if waits { TakeVoice::None } else { voice },
            empty: heard.is_empty(),
            lost,
            unsaved,
            name: recording.name,
            active: recording.active,
        });
    }
    Ok(summaries)
}

pub(crate) async fn is_active_recording(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<bool, BoxedError> {
    Ok(
        read_database(storage, move |database| database.recording(recording_id))
            .await?
            .is_some_and(|recording| recording.project_id == project_id && recording.active),
    )
}

pub(super) async fn read_pcm(path: &Path) -> Result<Option<Vec<i16>>, BoxedError> {
    let bytes = match read_file(path).await {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    Ok(Some(
        bytes
            .get(HEADER_BYTE_LENGTH..)
            .unwrap_or_default()
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair))
            .collect(),
    ))
}

async fn load_pcm(
    storage: &Arc<Storage>,
    mut blob_ids: Vec<String>,
) -> Result<PcmCache, BoxedError> {
    blob_ids.sort_unstable();
    blob_ids.dedup();
    let mut cache = PcmCache::with_capacity(blob_ids.len());
    for blob_id in blob_ids {
        if let Some(pcm) = read_pcm(&blob_path(&storage.blobs_path, &blob_id)).await? {
            cache.insert(blob_id, pcm);
        }
    }
    Ok(cache)
}

pub(super) async fn has_file(storage: &Arc<Storage>, blob_id: &str) -> io::Result<bool> {
    try_exists(blob_path(&storage.blobs_path, blob_id)).await
}

async fn count_frames(path: &Path) -> Result<i64, BoxedError> {
    let byte_length = match metadata(path).await {
        Ok(file) => file.len(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error.into()),
    };
    let sample_length = byte_length.saturating_sub(u64::try_from(HEADER_BYTE_LENGTH)?);
    Ok(i64::try_from(sample_length / u64::from(BYTES_PER_SAMPLE))?)
}

async fn present_pieces(
    storage: &Arc<Storage>,
    pieces: Vec<RecordingPiece>,
) -> Result<Vec<RecordingPiece>, BoxedError> {
    let mut present = Vec::with_capacity(pieces.len());
    for mut piece in pieces {
        let held = count_frames(&blob_path(&storage.blobs_path, &piece.blob_id)).await?;
        piece.frame_count = piece.frame_count.min(held);
        if piece.frame_count > 0 {
            present.push(piece);
        }
    }
    Ok(present)
}

fn sounding<'piece>(
    recording: &Recording,
    pieces: &'piece [RecordingPiece],
) -> Vec<&'piece RecordingPiece> {
    let base = pieces
        .iter()
        .filter(|piece| piece.layer == RecordingLayer::Base);
    let fresh = pieces
        .iter()
        .filter(|piece| recording.fresh_applied && piece.layer == RecordingLayer::Fresh);
    base.chain(fresh).collect()
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "frame positions stay far below 2^53 and are clamped to the song before indexing"
)]
fn song_span(frame_count: usize, piece: &RecordingPiece) -> (usize, usize) {
    let start = piece.song_start_frame as f64;
    let end = start + piece.frame_count as f64 * piece.tempo;
    let first = start.max(0.0).ceil() as usize;
    let last = end.min(frame_count as f64).ceil().max(0.0) as usize;
    (first, last)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    clippy::float_cmp,
    reason = "frame positions stay far below 2^53 and are clamped to the song before indexing; only a piece at exactly the original tempo maps every frame to itself"
)]
fn place(samples: &mut [f32], piece: &RecordingPiece, source: &[i16]) {
    let (first, last) = song_span(samples.len(), piece);
    let gain = decibels_to_gain(piece.gain_db);
    if piece.tempo == 1.0 {
        let skip =
            usize::try_from(piece.song_start_frame.min(0).unsigned_abs()).unwrap_or(usize::MAX);
        let count = last
            .saturating_sub(first)
            .min(source.len().saturating_sub(skip));
        if count > 0 {
            for (sample, value) in samples[first..first + count]
                .iter_mut()
                .zip(&source[skip..skip + count])
            {
                *sample = sample_value(*value, gain);
            }
        }
        return;
    }
    let start = piece.song_start_frame as f64;
    for (offset, sample) in samples.iter_mut().enumerate().take(last).skip(first) {
        let recorded = ((offset as f64 - start) / piece.tempo).round() as usize;
        if let Some(value) = source.get(recorded) {
            *sample = sample_value(*value, gain);
        }
    }
}

fn render(frame_count: i64, layers: &[&RecordingPiece], pcm: &PcmCache) -> Vec<f32> {
    let mut samples = vec![0.0_f32; usize::try_from(frame_count).unwrap_or(0)];
    for piece in layers {
        if let Some(source) = pcm.get(&piece.blob_id) {
            place(&mut samples, piece, source);
        }
    }
    samples
}

async fn compose(
    storage: &Arc<Storage>,
    layers: &[&RecordingPiece],
    frame_count: i64,
) -> Result<Vec<f32>, BoxedError> {
    let blob_ids = layers.iter().map(|piece| piece.blob_id.clone()).collect();
    let pcm = load_pcm(storage, blob_ids).await?;
    Ok(render(frame_count, layers, &pcm))
}

pub(crate) async fn read_sounding(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<Option<Sounding>, BoxedError> {
    let Some((recording, pieces)) = read_project_state(storage, project_id, recording_id).await?
    else {
        return Ok(None);
    };
    let Some(audio) = recording.audio.as_ref() else {
        return Ok(Some(Sounding {
            sample_rate: 0,
            pieces: Vec::new(),
        }));
    };
    Ok(Some(Sounding {
        sample_rate: audio.sample_rate,
        pieces: sounding(&recording, &pieces).into_iter().cloned().collect(),
    }))
}

pub(crate) async fn read_wave_blob(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<Option<Option<String>>, BoxedError> {
    Ok(read_project_state(storage, project_id, recording_id)
        .await?
        .map(|(recording, _)| recording.audio.map(|audio| audio.wave_blob_id)))
}

pub(crate) async fn holds_piece(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
    blob_id: &str,
) -> Result<bool, BoxedError> {
    Ok(read_project_state(storage, project_id, recording_id)
        .await?
        .is_some_and(|(_, pieces)| pieces.iter().any(|piece| piece.blob_id == blob_id)))
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the peak segment calculation is the TypeScript recorder's floating-point protocol"
)]
pub(crate) fn frames_per_peak(frame_count: i64) -> f64 {
    (frame_count as f64 / WAVE_PEAK_COUNT as f64).max(1.0)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the peak index is floored with JavaScript number semantics"
)]
pub(crate) fn peak_index(frame: f64, frames_per_peak: f64) -> usize {
    (frame / frames_per_peak).floor().max(0.0) as usize
}

pub(crate) fn sample_value(sample: i16, gain: f64) -> f32 {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the TypeScript recorder stores peaks in a Float32Array"
    )]
    let value = (f64::from(sample) / FULL_SCALE * gain) as f32;
    value
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "frame positions stay far below 2^53"
)]
fn peak_start(index: usize, frames_per_peak: f64) -> usize {
    let mut frame = (index as f64 * frames_per_peak).ceil() as usize;
    while frame > 0 && peak_index((frame - 1) as f64, frames_per_peak) >= index {
        frame -= 1;
    }
    while peak_index(frame as f64, frames_per_peak) < index {
        frame += 1;
    }
    frame
}

fn measure_peaks(samples: &[f32], layers: &[&RecordingPiece]) -> Vec<f32> {
    let step = frames_per_peak(i64::try_from(samples.len()).unwrap_or(i64::MAX));
    let spans: Vec<(usize, usize)> = layers
        .iter()
        .map(|piece| song_span(samples.len(), piece))
        .collect();
    let mut peaks = vec![0.0_f32; WAVE_PEAK_COUNT * 2];
    let mut end = 0;
    for index in 0..WAVE_PEAK_COUNT {
        let start = end;
        if start >= samples.len() {
            break;
        }
        end = peak_start(index + 1, step).min(samples.len());
        if !spans
            .iter()
            .any(|&(first, last)| first < end && start < last)
        {
            continue;
        }
        let mut low = f32::INFINITY;
        let mut high = f32::NEG_INFINITY;
        for &sample in &samples[start..end] {
            low = low.min(sample);
            high = high.max(sample);
        }
        peaks[index * 2] = low;
        peaks[index * 2 + 1] = high;
    }
    peaks
}

fn encode_peaks(peaks: &[f32]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(peaks.len() * 4);
    for peak in peaks {
        bytes.extend_from_slice(&peak.to_le_bytes());
    }
    bytes
}

async fn write_peaks(storage: &Arc<Storage>, recording_id: i64) -> Result<(), BoxedError> {
    let (recording, pieces) = read_state(storage, recording_id)
        .await?
        .ok_or(MISSING_RECORDING)?;
    let Some(audio) = recording.audio.as_ref() else {
        return Ok(());
    };
    let layers = sounding(&recording, &pieces);
    let samples = compose(storage, &layers, audio.frame_count).await?;
    let path = blob_path(&storage.blobs_path, &audio.wave_blob_id);
    let staged = path.with_extension("next");
    if let Some(directory) = path.parent() {
        create_dir_all(directory).await?;
    }
    write_file(&staged, encode_peaks(&measure_peaks(&samples, &layers))).await?;
    rename(&staged, &path).await?;
    Ok(())
}

pub(crate) async fn refresh_peaks(storage: &Arc<Storage>, recording_id: i64) {
    let _ = write_peaks(storage, recording_id).await;
}

pub(crate) async fn ensure_recording(
    storage: &Arc<Storage>,
    area: &Path,
    recording_id: i64,
    format: TakeFormat,
) -> Result<RecordingAudio, BoxedError> {
    let existing = read_database(storage, move |database| database.recording(recording_id))
        .await?
        .ok_or(MISSING_RECORDING)?;
    if let Some(audio) = existing.audio {
        if !try_exists(blob_path(&storage.blobs_path, &audio.wave_blob_id)).await? {
            write_peaks(storage, recording_id).await?;
        }
        return Ok(audio);
    }
    let wave = stage_blob(area, &storage.blobs_path);
    wave.create().await?;
    write_file(wave.path(), vec![0_u8; PEAK_BYTE_LENGTH]).await?;
    let audio = RecordingAudio {
        wave_blob_id: wave.blob_id().to_owned(),
        sample_rate: format.sample_rate,
        frame_count: format.frame_count,
    };
    let stored = audio.clone();
    publish(storage, &[&wave], move |writer| {
        writer.set_recording_audio(recording_id, &stored)
    })
    .await?;
    Ok(audio)
}

pub(super) async fn read_sample_rate(
    storage: &Arc<Storage>,
    recording_id: i64,
) -> Result<Option<i64>, BoxedError> {
    Ok(read_state(storage, recording_id)
        .await?
        .and_then(|(recording, _)| recording.audio)
        .map(|audio| audio.sample_rate))
}

pub(super) async fn write_samples(
    blob: &StagedBlob,
    samples: &[i16],
    sample_rate: i64,
) -> Result<(), BoxedError> {
    let mut bytes = create_header(u32::try_from(samples.len())?, u32::try_from(sample_rate)?);
    for sample in samples {
        bytes.extend_from_slice(&sample.to_le_bytes());
    }
    blob.create().await?;
    write_file(blob.path(), bytes).await?;
    Ok(())
}

async fn write_planned(
    blob: &StagedBlob,
    plan: &PlannedPiece,
    pcm: &PcmCache,
    sample_rate: i64,
) -> Result<(), BoxedError> {
    let mut bytes = create_header(
        u32::try_from(plan.frame_count)?,
        u32::try_from(sample_rate)?,
    );
    for source in &plan.sources {
        let samples = pcm.get(&source.blob_id).ok_or(MISSING_RECORDING)?;
        let start = usize::try_from(source.start_frame)?;
        let end = start + usize::try_from(source.frame_count)?;
        for sample in samples.get(start..end).ok_or(MISSING_RECORDING)? {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
    }
    blob.create().await?;
    write_file(blob.path(), bytes).await?;
    Ok(())
}

struct AssembledTake {
    blobs: Vec<StagedBlob>,
    pieces: Vec<RecordingPiece>,
    runs: Vec<RecordingRun>,
    #[cfg(feature = "measure")]
    snapshot: Option<Result<crate::measure_take::Snapshot, crate::measure_take::SnapshotFailure>>,
}

fn keep_beside(
    runs: &[RecordingPiece],
    unused: &mut HashMap<String, StagedBlob>,
    mut played: HashMap<String, StagedBlob>,
    blobs: &mut Vec<StagedBlob>,
) -> Vec<RecordingRun> {
    let mut kept = Vec::new();
    for run in runs {
        let Some(song) = played.remove(&run.blob_id) else {
            continue;
        };
        blobs.extend(unused.remove(&run.blob_id));
        kept.push(RecordingRun {
            piece: run.clone(),
            played_blob_id: song.blob_id().to_owned(),
            cleaned: false,
            cleaned_blob_id: None,
            voice_blob_id: None,
            voice_shown: false,
        });
        blobs.push(song);
    }
    kept
}

async fn assemble_take(
    storage: &Arc<Storage>,
    take: FinishedTake<'_>,
    (sample_rate, below): (i64, &[&RecordingPiece]),
    #[cfg(feature = "measure")] measure: bool,
) -> Result<AssembledTake, BoxedError> {
    let mut runs: Vec<RecordingPiece> = take.runs.iter().map(|run| run.piece.clone()).collect();
    let mut pcm = PcmCache::new();
    for run in &take.runs {
        if let Some(samples) = read_pcm(run.blob.path()).await? {
            pcm.insert(run.piece.blob_id.clone(), samples);
        }
    }
    let overlapping: Vec<&RecordingPiece> = below
        .iter()
        .copied()
        .filter(|piece| overlaps(piece, &runs))
        .collect();
    let ended = end_at_tap(&mut runs, &mut pcm, take.tap.as_ref(), &overlapping);
    let planned = plan_take(&runs);
    let below_ids = overlapping
        .iter()
        .map(|piece| piece.blob_id.clone())
        .collect();
    let below_pcm = load_pcm(storage, below_ids).await?;
    let mut crossed = cross_runs(&runs, &mut pcm, &overlapping, &below_pcm);
    crossed.extend(ended);
    #[cfg(feature = "measure")]
    let snapshot = measure.then(|| {
        let recorded = runs
            .iter()
            .try_fold(0_i64, |sum, run| sum.checked_add(run.frame_count));
        let planned_frames = planned
            .iter()
            .try_fold(0_i64, |sum, piece| sum.checked_add(piece.frame_count));
        if !below.is_empty()
            || !crossed.is_empty()
            || recorded.is_none()
            || recorded != planned_frames
        {
            Err(crate::measure_take::SnapshotFailure::Ambiguous)
        } else {
            snapshot(&planned, &pcm, sample_rate)
        }
    });
    let mut unused = HashMap::with_capacity(take.runs.len());
    let mut played = HashMap::new();
    for run in take.runs {
        if let Some(song) = run.played {
            played.insert(run.piece.blob_id.clone(), song);
        }
        unused.insert(run.piece.blob_id, run.blob);
    }
    let mut blobs = Vec::with_capacity(planned.len());
    let mut pieces = Vec::with_capacity(planned.len());
    for plan in &planned {
        let reused = plan
            .reused_blob(&runs)
            .filter(|blob_id| !crossed.contains(*blob_id))
            .and_then(|blob_id| unused.remove(blob_id));
        let blob = if let Some(blob) = reused {
            blob
        } else {
            let blob = stage_blob(take.area, &storage.blobs_path);
            write_planned(&blob, plan, &pcm, sample_rate).await?;
            blob
        };
        pieces.push(RecordingPiece {
            blob_id: blob.blob_id().to_owned(),
            layer: RecordingLayer::Fresh,
            song_start_frame: plan.song_start_frame,
            frame_count: plan.frame_count,
            tempo: plan.tempo,
            transpose: plan.transpose,
            octave: plan.octave,
            gain_db: plan.gain_db,
            song_reaches_microphone: plan.song_reaches_microphone,
        });
        blobs.push(blob);
    }
    let beside = keep_beside(&runs, &mut unused, played, &mut blobs);
    Ok(AssembledTake {
        blobs,
        pieces,
        runs: beside,
        #[cfg(feature = "measure")]
        snapshot,
    })
}

#[cfg(feature = "measure")]
fn exact_frame(frame: i64) -> Option<f64> {
    let value = u64::try_from(frame).ok()?;
    if value >= (1_u64 << 53) {
        return None;
    }
    let high = u32::try_from(value >> 32).ok()?;
    let low = u32::try_from(value & u64::from(u32::MAX)).ok()?;
    Some(f64::from(high) * 4_294_967_296.0 + f64::from(low))
}

#[cfg(feature = "measure")]
fn snapshot(
    plans: &[PlannedPiece],
    pcm: &PcmCache,
    sample_rate: i64,
) -> Result<crate::measure_take::Snapshot, crate::measure_take::SnapshotFailure> {
    use crate::measure_take::{
        Snapshot, SnapshotFailure as Failure, SnapshotHeader, SnapshotPiece,
    };

    const MAX_PIECES: usize = 64;
    const MAX_BYTES: usize = 8 * 1024 * 1024;
    const MAX_FRAMES: usize = 1_048_576;
    if plans.len() > MAX_PIECES {
        return Err(Failure::Limit);
    }
    if plans.is_empty() || !(1..=192_000).contains(&sample_rate) {
        return Err(Failure::Unavailable);
    }
    let total = plans
        .iter()
        .try_fold(0_usize, |sum, plan| {
            let frames = usize::try_from(plan.frame_count).ok()?;
            sum.checked_add(frames)
        })
        .ok_or(Failure::Unavailable)?;
    if total == 0 {
        return Err(Failure::Unavailable);
    }
    if total
        > usize::try_from(sample_rate)
            .map_err(|_| Failure::Unavailable)?
            .saturating_mul(30)
        || total > MAX_FRAMES
        || total.checked_mul(2).ok_or(Failure::Unavailable)? > MAX_BYTES
    {
        return Err(Failure::Limit);
    }
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(total * 2)
        .map_err(|_| Failure::Unavailable)?;
    let mut pieces = Vec::with_capacity(plans.len());
    let mut previous_end = 0_f64;
    let tempo = plans[0].tempo;
    if !tempo.is_finite() || tempo <= 0.0 {
        return Err(Failure::Unavailable);
    }
    let first_frame = exact_frame(plans[0].song_start_frame).ok_or(Failure::Unavailable)?;
    let rate = f64::from(u32::try_from(sample_rate).map_err(|_| Failure::Unavailable)?);
    let maximum = f64::from(u32::try_from(MAX_FRAMES).map_err(|_| Failure::Unavailable)?);
    for plan in plans {
        if plan.frame_count <= 0 || !plan.tempo.is_finite() || (plan.tempo - tempo).abs() > 1e-9 {
            return Err(Failure::Unavailable);
        }
        let start = exact_frame(plan.song_start_frame).ok_or(Failure::Unavailable)?;
        let index = ((start - first_frame) / tempo).round();
        let quantized = first_frame + index * tempo;
        if !index.is_finite() {
            return Err(Failure::Unavailable);
        }
        if index < previous_end || (start - quantized).abs() > 0.500_001 {
            return Err(Failure::Ambiguous);
        }
        let frames = u32::try_from(plan.frame_count).map_err(|_| Failure::Unavailable)?;
        previous_end = index + f64::from(frames);
        if previous_end > (rate * 30.0).min(maximum) {
            return Err(Failure::Limit);
        }
        let before = bytes.len();
        for source in &plan.sources {
            let samples = pcm.get(&source.blob_id).ok_or(Failure::Unavailable)?;
            let from = usize::try_from(source.start_frame).map_err(|_| Failure::Unavailable)?;
            let length = usize::try_from(source.frame_count).map_err(|_| Failure::Unavailable)?;
            let end = from.checked_add(length).ok_or(Failure::Unavailable)?;
            for sample in samples.get(from..end).ok_or(Failure::Unavailable)? {
                bytes.extend_from_slice(&sample.to_le_bytes());
            }
        }
        if bytes.len() - before
            != usize::try_from(plan.frame_count).map_err(|_| Failure::Unavailable)? * 2
        {
            return Err(Failure::Unavailable);
        }
        pieces.push(SnapshotPiece {
            first_frame: plan.song_start_frame,
            frame_count: plan.frame_count,
            tempo: plan.tempo,
        });
    }
    Ok(Snapshot {
        header: SnapshotHeader {
            sample_rate,
            pieces,
        },
        pcm: bytes,
    })
}

pub(crate) async fn commit_take(
    storage: &Arc<Storage>,
    recording_id: i64,
    take: FinishedTake<'_>,
) -> Result<Option<History>, BoxedError> {
    let Some((recording, stored)) = read_state(storage, recording_id).await? else {
        return Ok(None);
    };
    let area = take.area;
    let manifest = take.manifest.clone();
    let mut staged = Vec::new();
    if let Err(error) = store_take(storage, (recording, stored), take, &mut staged).await {
        for blob in &staged {
            let _ = blob.reclaim().await;
        }
        if let Some(left) = manifest {
            left.sweep(area).await;
        }
        return Err(error);
    }
    Ok(Some(History {
        can_undo: true,
        can_redo: false,
    }))
}

#[cfg(feature = "measure")]
fn measured_take_id(
    storage: &Storage,
    (project, recording): (i64, i64),
    manifest: Option<&TakeManifest>,
) -> Option<String> {
    manifest
        .map(|item| item.take_id.clone())
        .filter(|take_id| storage.measure.matches(project, recording, take_id))
}

async fn store_take(
    storage: &Arc<Storage>,
    (recording, stored): (Recording, Vec<RecordingPiece>),
    mut take: FinishedTake<'_>,
    staged: &mut Vec<StagedBlob>,
) -> Result<(), BoxedError> {
    let recording_id = recording.id;
    let manifest = take.manifest.take();
    let sample_rate = recording
        .audio
        .as_ref()
        .ok_or(MISSING_RECORDING)?
        .sample_rate;
    let kept_runs = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    let pieces = present_pieces(storage, stored).await?;
    let below = sounding(&recording, &pieces);
    let base = base_pieces(&pieces);
    let fresh = fresh_pieces(&pieces);
    let planned = if recording.fresh_applied && !fresh.is_empty() {
        merge_fresh(&base, &fresh)
    } else {
        keep_base(&base)
    };
    let source_ids: Vec<String> = planned
        .iter()
        .filter(|plan| plan.reused_blob(&pieces).is_none())
        .flat_map(|plan| plan.sources.iter().map(|source| source.blob_id.clone()))
        .collect();
    let pcm = load_pcm(storage, source_ids).await?;
    let mut next = Vec::with_capacity(planned.len() + take.runs.len());
    let area = take.area;
    for plan in &planned {
        let blob_id = if let Some(reused) = plan.reused_blob(&pieces) {
            reused.to_owned()
        } else {
            let blob = stage_blob(area, &storage.blobs_path);
            write_planned(&blob, plan, &pcm, sample_rate).await?;
            let blob_id = blob.blob_id().to_owned();
            staged.push(blob);
            blob_id
        };
        next.push(RecordingPiece {
            blob_id,
            layer: RecordingLayer::Base,
            song_start_frame: plan.song_start_frame,
            frame_count: plan.frame_count,
            tempo: plan.tempo,
            transpose: plan.transpose,
            octave: plan.octave,
            gain_db: plan.gain_db,
            song_reaches_microphone: plan.song_reaches_microphone,
        });
    }
    #[cfg(feature = "measure")]
    let measure_take_id = measured_take_id(
        storage,
        (recording.project_id, recording_id),
        manifest.as_ref(),
    );
    let assembled = assemble_take(
        storage,
        take,
        (sample_rate, &below),
        #[cfg(feature = "measure")]
        measure_take_id.is_some(),
    )
    .await?;
    #[cfg(feature = "measure")]
    let snapshot = assembled.snapshot;
    if let Some(mut published) = manifest {
        published.published = assembled
            .pieces
            .iter()
            .map(|piece| piece.blob_id.clone())
            .collect();
        write_manifest(area, &published).await?;
    }
    let mut runs = keep_runs(kept_runs, recording.fresh_applied, &next);
    runs.extend(assembled.runs);
    next.extend(assembled.pieces);
    staged.extend(assembled.blobs);
    let committed: Vec<&StagedBlob> = staged.iter().collect();
    let published = publish(storage, &committed, move |writer| {
        writer.replace_recording_pieces(recording_id, (&next, &runs), true)
    })
    .await;
    #[cfg(feature = "measure")]
    if let (Some(take_id), Some(saved_snapshot)) = (measure_take_id, snapshot) {
        let result = if published.is_ok() {
            saved_snapshot
        } else {
            Err(crate::measure_take::SnapshotFailure::Unavailable)
        };
        storage
            .measure
            .publish((recording.project_id, recording_id), &take_id, result);
    }
    published
}

pub(crate) async fn set_fresh_applied(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    applied: bool,
) -> Result<Option<History>, BoxedError> {
    let Some((recording, pieces)) = read_project_state(storage, project_id, recording_id).await?
    else {
        return Ok(None);
    };
    if fresh_pieces(&pieces).is_empty() || recording.fresh_applied == applied {
        return Ok(None);
    }
    write_database(storage, move |writer| {
        writer.set_recording_fresh_applied(recording_id, applied)
    })
    .await?;
    refresh_peaks(storage, recording_id).await;
    Ok(Some(History {
        can_undo: applied,
        can_redo: !applied,
    }))
}

#[cfg(all(test, feature = "measure"))]
mod measure_snapshot_tests {
    use super::{PcmCache, PlannedPiece, exact_frame, snapshot};
    use crate::{measure_take::SnapshotFailure, recording::plan::SourceRange};

    fn piece(blob: &str, start: i64, frames: i64, tempo: f64) -> PlannedPiece {
        PlannedPiece {
            sources: vec![SourceRange {
                blob_id: blob.to_owned(),
                start_frame: 0,
                frame_count: frames,
            }],
            song_start_frame: start,
            frame_count: frames,
            tempo,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: true,
        }
    }

    #[test]
    fn frame_coordinates_are_exact_and_bounded() {
        assert_eq!(
            exact_frame((1_i64 << 53) - 1).map(f64::to_bits),
            Some(9_007_199_254_740_991_f64.to_bits())
        );
        assert!(exact_frame(1_i64 << 53).is_none());
        assert!(exact_frame(-1).is_none());
    }

    #[test]
    fn takes_exact_planned_samples_and_accepts_a_rounded_tempo_boundary() {
        let plans = [piece("a", 7, 3, 0.75), piece("b", 9, 2, 0.75)];
        let mut pcm = PcmCache::new();
        pcm.insert("a".to_owned(), vec![1, -2, 3]);
        pcm.insert("b".to_owned(), vec![4, -5]);
        let result = snapshot(&plans, &pcm, 48_000)
            .unwrap_or_else(|_| panic!("snapshot should be available"));
        assert_eq!(result.header.pieces.len(), 2);
        assert_eq!(result.header.pieces[0].first_frame, 7);
        assert_eq!(result.header.pieces[1].first_frame, 9);
        let expected: Vec<u8> = [1_i16, -2, 3, 4, -5]
            .into_iter()
            .flat_map(i16::to_le_bytes)
            .collect();
        assert_eq!(result.pcm, expected);
    }

    #[test]
    fn rejects_overlap_missing_data_and_oversized_windows() {
        let mut pcm = PcmCache::new();
        pcm.insert("a".to_owned(), vec![1, 2, 3]);
        pcm.insert("b".to_owned(), vec![4, 5]);
        assert!(matches!(
            snapshot(
                &[piece("a", 7, 3, 0.75), piece("b", 8, 2, 0.75)],
                &pcm,
                48_000
            ),
            Err(SnapshotFailure::Ambiguous)
        ));
        assert!(matches!(
            snapshot(&[piece("missing", 0, 1, 1.0)], &pcm, 48_000),
            Err(SnapshotFailure::Unavailable)
        ));
        assert!(matches!(
            snapshot(&[piece("missing", 0, 1_048_577, 1.0)], &pcm, 48_000),
            Err(SnapshotFailure::Limit)
        ));
    }
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingLayer, RecordingPiece};

    use musetric_dsp::peaks::WAVE_PEAK_COUNT;

    use super::{PcmCache, frames_per_peak, measure_peaks, peak_index, render, sample_value};

    fn piece(blob_id: &str, song_start_frame: i64, frame_count: i64, tempo: f64) -> RecordingPiece {
        RecordingPiece {
            blob_id: blob_id.to_owned(),
            layer: RecordingLayer::Base,
            song_start_frame,
            frame_count,
            tempo,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: false,
        }
    }

    fn noise(length: usize, seed: u32) -> Vec<i16> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let [_, _, low, high] = state.to_le_bytes();
                i16::from_le_bytes([low, high])
            })
            .collect()
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "frame positions stay far below 2^53"
    )]
    fn measure_every_frame(samples: &[f32]) -> Vec<f32> {
        let step = frames_per_peak(i64::try_from(samples.len()).unwrap_or(i64::MAX));
        let mut peaks = vec![0.0_f32; WAVE_PEAK_COUNT * 2];
        let mut last_index = None;
        for (frame, sample) in samples.iter().enumerate() {
            let index = peak_index(frame as f64, step);
            if index >= WAVE_PEAK_COUNT {
                break;
            }
            let value = *sample;
            let base = index * 2;
            if last_index != Some(index) {
                peaks[base] = value;
                peaks[base + 1] = value;
                last_index = Some(index);
            }
            peaks[base] = peaks[base].min(value);
            peaks[base + 1] = peaks[base + 1].max(value);
        }
        peaks
    }

    fn bits(peaks: &[f32]) -> Vec<u32> {
        peaks.iter().map(|peak| peak.to_bits()).collect()
    }

    #[test]
    fn layers_the_fresh_take_over_the_base() {
        let base = RecordingPiece {
            blob_id: "base".to_owned(),
            layer: RecordingLayer::Base,
            song_start_frame: 0,
            frame_count: 6,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: false,
        };
        let fresh = RecordingPiece {
            blob_id: "fresh".to_owned(),
            layer: RecordingLayer::Fresh,
            song_start_frame: 2,
            frame_count: 2,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: false,
        };
        let mut pcm = PcmCache::new();
        pcm.insert("base".to_owned(), vec![1; 6]);
        pcm.insert("fresh".to_owned(), vec![9; 2]);

        let drawn = |samples: [i16; 8]| samples.map(|sample| sample_value(sample, 1.0));
        assert_eq!(render(8, &[&base], &pcm), drawn([1, 1, 1, 1, 1, 1, 0, 0]));
        assert_eq!(
            render(8, &[&base, &fresh], &pcm),
            drawn([1, 1, 9, 9, 1, 1, 0, 0])
        );
    }

    #[test]
    fn measures_the_peaks_of_every_frame_only_where_the_take_sounds() {
        for frame_count in [3_000_usize, 10_007, 480_013] {
            let length = i64::try_from(frame_count).expect("the song length should fit");
            let layers = [
                piece("early", -length / 50, length / 10, 1.0),
                piece("slow", length / 5, length / 8, 0.8),
                piece("fast", length / 4, length / 10, 1.25),
                piece("over", length / 3, length / 20, 1.0),
                piece("tail", length - length / 30, length / 10, 1.0),
            ];
            let mut pcm = PcmCache::new();
            for (seed, layer) in (1_u32..).zip(&layers) {
                let recorded = usize::try_from(layer.frame_count).expect("the piece should fit");
                pcm.insert(layer.blob_id.clone(), noise(recorded - recorded / 7, seed));
            }
            let sounding: Vec<&RecordingPiece> = layers.iter().collect();
            let samples = render(length, &sounding, &pcm);

            assert_eq!(
                bits(&measure_peaks(&samples, &sounding)),
                bits(&measure_every_frame(&samples))
            );
            assert_eq!(
                bits(&measure_peaks(&vec![0.0; frame_count], &[])),
                bits(&measure_every_frame(&vec![0.0; frame_count]))
            );
        }
    }
}
