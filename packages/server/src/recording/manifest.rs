use std::{
    collections::HashMap,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::Arc,
};

use musetric_db::{BoxedError, RecordingPiece, RecordingTake, TakeChange, TakeChanged};
use musetric_dsp::render::CHANNELS;
use serde::{Deserialize, Serialize};
use tokio::{
    fs::{OpenOptions, read, read_dir, rename, try_exists, write},
    io::AsyncWriteExt,
};

use crate::{
    blobs::{StagedBlob, read_project_area_id, staged_blob},
    recording::{
        area::{
            EarlierTake, MANIFEST, StorageFault, keep_files, left_areas, recording_of, take_areas,
        },
        store::{FinishedTake, TakeRun, commit_take, has_file, refresh_peaks},
    },
    storage::{Storage, read_database},
    wav::{BYTES_PER_SAMPLE, HEADER_BYTE_LENGTH, create_header, create_stereo_header},
};

const NEXT_MANIFEST: &str = "take.json.next";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TakeManifest {
    pub(crate) take_id: String,
    pub(crate) recording_id: i64,
    pub(crate) sample_rate: i64,
    pub(crate) tempo: f64,
    pub(crate) transpose: i64,
    pub(crate) octave: i64,
    pub(crate) gain_db: f64,
    pub(crate) correction_db: f64,
    pub(crate) moved_frames: i64,
    pub(crate) song_reaches_microphone: bool,
    pub(crate) runs: Vec<ManifestRun>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) played: Vec<Option<ManifestPlayed>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) tap: Option<RunTap>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunTap {
    pub(crate) blob_id: String,
    pub(crate) offset: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestRun {
    pub(crate) blob_id: String,
    pub(crate) start_frame: i64,
    pub(crate) shift: i64,
    pub(crate) frame_count: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManifestPlayed {
    pub(crate) blob_id: String,
    pub(crate) start_frame: i64,
}

impl TakeManifest {
    fn take(&self) -> RecordingTake {
        RecordingTake {
            id: self.take_id.clone(),
            tempo: self.tempo,
            transpose: self.transpose,
            octave: self.octave,
            gain_db: self.gain_db,
            correction_db: self.correction_db,
            moved_frames: self.moved_frames,
            song_reaches_microphone: self.song_reaches_microphone,
        }
    }

    pub(super) async fn sweep(&self, area: &Path) {
        let mut kept = vec![MANIFEST];
        kept.extend(self.runs.iter().map(|run| run.blob_id.as_str()));
        kept.extend(self.played.iter().flatten().map(|run| run.blob_id.as_str()));
        keep_files(area, &kept).await;
    }

    fn played_beside(&self, index: usize, run: &ManifestRun) -> Option<&ManifestPlayed> {
        self.played
            .get(index)?
            .as_ref()
            .filter(|played| played.start_frame == run.start_frame)
    }
}

pub(crate) struct RecoveredTake {
    pub(crate) take_id: String,
    pub(crate) recording_id: i64,
}

pub(crate) async fn write_manifest(area: &Path, manifest: &TakeManifest) -> Result<(), BoxedError> {
    let next = area.join(NEXT_MANIFEST);
    write(&next, serde_json::to_vec(manifest)?).await?;
    rename(&next, area.join(MANIFEST)).await?;
    Ok(())
}

async fn read_manifest(area: &Path) -> Result<Option<TakeManifest>, BoxedError> {
    match read(area.join(MANIFEST)).await {
        Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn is_damaged(error: &BoxedError) -> bool {
    error.is::<serde_json::Error>()
}

async fn can_be_saved(area: &Path) -> bool {
    match read_manifest(area).await {
        Ok(manifest) => manifest.is_some(),
        Err(error) => !is_damaged(&error),
    }
}

pub(crate) async fn unsaved_recordings(
    storage: &Storage,
    project_id: i64,
) -> HashMap<i64, Vec<StorageFault>> {
    let mut recordings: HashMap<i64, Vec<StorageFault>> = HashMap::new();
    for area in left_areas(storage, project_id).await {
        if matches!(try_exists(area.join(MANIFEST)).await, Ok(false)) {
            continue;
        }
        if let Some(recording_id) = recording_of(&area) {
            let fault = if can_be_saved(&area).await {
                storage.takes.fault(&area)
            } else {
                StorageFault::Damaged
            };
            recordings.entry(recording_id).or_default().push(fault);
        }
    }
    recordings
}

async fn left_areas_of(storage: &Storage, (project_id, recording_id): (i64, i64)) -> Vec<PathBuf> {
    let mut areas = left_areas(storage, project_id).await;
    areas.retain(|area| recording_of(area) == Some(recording_id));
    areas
}

pub(crate) async fn require_earlier_takes(
    storage: &Storage,
    owner: (i64, i64),
) -> Result<(), EarlierTake> {
    for area in left_areas_of(storage, owner).await {
        if can_be_saved(&area).await {
            return Err(EarlierTake(storage.takes.fault(&area)));
        }
    }
    Ok(())
}

pub(crate) async fn remove_left_takes(storage: &Storage, owner: (i64, i64)) {
    for area in left_areas_of(storage, owner).await {
        storage.takes.remove(&area).await;
    }
}

pub(crate) async fn has_left_takes(storage: &Storage, project_id: i64) -> bool {
    !left_areas(storage, project_id).await.is_empty()
}

pub(crate) async fn holds_take(storage: &Storage, project_id: i64, take_id: &str) -> bool {
    for area in take_areas(storage, project_id).await {
        if let Ok(Some(manifest)) = read_manifest(&area).await
            && manifest.take_id == take_id
        {
            return true;
        }
    }
    false
}

pub(crate) async fn change_manifest(
    area: &Path,
    take_id: &str,
    change: TakeChange,
) -> Result<Option<TakeChanged>, BoxedError> {
    let Ok(Some(mut manifest)) = read_manifest(area).await else {
        return Ok(None);
    };
    if manifest.take_id != take_id {
        return Ok(None);
    }
    let before = manifest.take();
    let after = change.of(before.clone());
    manifest.octave = after.octave;
    manifest.gain_db = after.gain_db;
    manifest.correction_db = after.correction_db;
    manifest.moved_frames = after.moved_frames;
    write_manifest(area, &manifest).await?;
    Ok(Some(TakeChanged { before, after }))
}

pub(crate) async fn change_left_take(
    storage: &Storage,
    owner: (i64, i64),
    take_id: &str,
    change: TakeChange,
) -> Result<Option<TakeChanged>, BoxedError> {
    for area in left_areas_of(storage, owner).await {
        if let Some(changed) = change_manifest(&area, take_id, change).await? {
            return Ok(Some(changed));
        }
    }
    Ok(None)
}

pub(crate) async fn recover_takes(storage: &Arc<Storage>) -> Vec<RecoveredTake> {
    let mut recovered = Vec::new();
    let Ok(mut entries) = read_dir(&storage.work_path).await else {
        return recovered;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let Some(project_id) = read_project_area_id(&entry.path()) else {
            continue;
        };
        recovered.extend(save_left_takes(storage, project_id).await);
    }
    recovered
}

pub(crate) async fn save_left_takes(storage: &Arc<Storage>, project_id: i64) -> Vec<RecoveredTake> {
    let mut recovered = Vec::new();
    let mut waiting: HashMap<i64, StorageFault> = HashMap::new();
    for area in left_areas(storage, project_id).await {
        let recording_id = recording_of(&area);
        let earlier = recording_id.and_then(|id| waiting.get(&id).copied());
        let saved = match earlier {
            Some(fault) => Err(EarlierTake(fault).into()),
            None => recover_area(storage, &area).await,
        };
        match saved {
            Ok(take) => {
                storage.takes.remove(&area).await;
                recovered.extend(take);
            }
            Err(error) => {
                storage.takes.leave(&area, &error);
                if let Some(id) = recording_id.filter(|_| !is_damaged(&error)) {
                    waiting.insert(id, storage.takes.fault(&area));
                }
            }
        }
    }
    recovered
}

async fn recover_area(
    storage: &Arc<Storage>,
    area: &Path,
) -> Result<Option<RecoveredTake>, BoxedError> {
    if let Some(recording_id) = recording_of(area)
        && is_removed(storage, recording_id).await?
    {
        return Ok(None);
    }
    let Some(manifest) = read_manifest(area).await? else {
        return Ok(None);
    };
    let take = RecoveredTake {
        take_id: manifest.take_id.clone(),
        recording_id: manifest.recording_id,
    };
    let recovered = recover_take(storage, area, manifest).await?;
    Ok(recovered.then_some(take))
}

async fn is_removed(storage: &Arc<Storage>, recording_id: i64) -> Result<bool, BoxedError> {
    let found = read_database(storage, move |database| database.recording(recording_id)).await?;
    Ok(found.is_none())
}

async fn is_published(storage: &Arc<Storage>, manifest: &TakeManifest) -> Result<bool, BoxedError> {
    let recording_id = manifest.recording_id;
    let stored = read_database(storage, move |database| {
        database.recording_pieces(recording_id)
    })
    .await?;
    let mut published = false;
    for piece in stored {
        if piece.take.id != manifest.take_id {
            continue;
        }
        if !has_file(storage, &piece.blob_id).await? {
            return Ok(false);
        }
        published = true;
    }
    Ok(published)
}

async fn reclaim_runs<'run>(
    storage: &Storage,
    area: &Path,
    runs: &'run [ManifestRun],
) -> Result<Vec<(StagedBlob, usize, &'run ManifestRun)>, BoxedError> {
    let mut held = Vec::with_capacity(runs.len());
    let mut failed = None;
    for (index, run) in runs.iter().enumerate() {
        let blob = staged_blob(area, &storage.blobs_path, run.blob_id.clone());
        match blob.reclaim().await {
            Ok(true) => held.push((blob, index, run)),
            Ok(false) => {}
            Err(error) => failed = Some(error),
        }
    }
    failed.map_or(Ok(held), Err)
}

async fn recover_take(
    storage: &Arc<Storage>,
    area: &Path,
    manifest: TakeManifest,
) -> Result<bool, BoxedError> {
    let recording_id = manifest.recording_id;
    if is_published(storage, &manifest).await? {
        return Ok(false);
    }
    let held = reclaim_runs(storage, area, &manifest.runs).await?;
    let mut runs = Vec::with_capacity(held.len());
    for (blob, index, run) in held {
        let frame_count = settle_run(&blob, run.frame_count, manifest.sample_rate).await?;
        if frame_count == 0 {
            continue;
        }
        let beside = manifest
            .played_beside(index, run)
            .map(|played| staged_blob(area, &storage.blobs_path, played.blob_id.clone()));
        let played = reclaim_played(beside, frame_count, manifest.sample_rate).await?;
        runs.push(TakeRun {
            played,
            piece: RecordingPiece {
                take: manifest.take(),
                blob_id: run.blob_id.clone(),
                song_start_frame: run.start_frame + run.shift + manifest.moved_frames,
                frame_count,
            },
            blob,
        });
    }
    if runs.is_empty() {
        return Ok(false);
    }
    let take = FinishedTake {
        area,
        runs,
        tap: manifest.tap.clone(),
        manifest: Some(manifest),
    };
    let committed = commit_take(storage, recording_id, take).await?;
    if committed {
        refresh_peaks(storage, recording_id).await;
    }
    Ok(committed)
}

async fn reclaim_played(
    beside: Option<StagedBlob>,
    frame_count: i64,
    sample_rate: i64,
) -> Result<Option<StagedBlob>, BoxedError> {
    let Some(blob) = beside else {
        return Ok(None);
    };
    if !blob.reclaim().await? {
        return Ok(None);
    }
    settle_played(&blob, frame_count, sample_rate).await?;
    Ok(Some(blob))
}

pub(crate) async fn settle_played(
    blob: &StagedBlob,
    frame_count: i64,
    sample_rate: i64,
) -> Result<(), BoxedError> {
    let mut audio = OpenOptions::new().write(true).open(blob.path()).await?;
    let header_length = u64::try_from(HEADER_BYTE_LENGTH)?;
    let frame_length = u64::from(BYTES_PER_SAMPLE) * u64::try_from(CHANNELS)?;
    audio
        .set_len(header_length + u64::try_from(frame_count)? * frame_length)
        .await?;
    audio
        .write_all(&create_stereo_header(
            u32::try_from(frame_count)?,
            u32::try_from(sample_rate)?,
        ))
        .await?;
    audio.flush().await?;
    Ok(())
}

async fn settle_run(
    blob: &StagedBlob,
    frame_count: i64,
    sample_rate: i64,
) -> Result<i64, BoxedError> {
    let mut audio = OpenOptions::new().write(true).open(blob.path()).await?;
    let header_length = u64::try_from(HEADER_BYTE_LENGTH)?;
    let sample_length = u64::from(BYTES_PER_SAMPLE);
    let length = audio.metadata().await?.len();
    let on_disk = i64::try_from(length.saturating_sub(header_length) / sample_length)?;
    let frames = frame_count.min(on_disk);
    audio
        .set_len(header_length + u64::try_from(frames)? * sample_length)
        .await?;
    audio
        .write_all(&create_header(
            u32::try_from(frames)?,
            u32::try_from(sample_rate)?,
        ))
        .await?;
    audio.flush().await?;
    Ok(frames)
}
