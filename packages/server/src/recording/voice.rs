use std::{path::Path, sync::Arc};

use musetric_db::{BoxedError, RecordingLayer, RecordingPiece, RecordingRun, blob_path};
use tokio::fs::{remove_dir_all, try_exists};

use super::{
    clean::{CleanedPieces, LOST_FRAMES, stretches},
    place::{Placed, place_pieces},
    store::{read_pcm, read_project_state, write_samples},
};
use crate::{
    blobs::{StagedBlob, stage_blob, voice_area},
    storage::{Storage, read_database},
};

const MISSING_CLEANED: &str = "The cleaned run is missing";
const MISSING_VOICE: &str = "The separated voice is missing";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum TakeVoice {
    #[default]
    None,
    Cleaned,
    Voice,
    Working,
}

impl TakeVoice {
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Cleaned => "cleaned",
            Self::Voice => "voice",
            Self::Working => "working",
        }
    }
}

pub(crate) fn last_take(fresh_applied: bool, runs: &[RecordingRun]) -> Vec<&RecordingRun> {
    if !fresh_applied {
        return Vec::new();
    }
    runs.iter()
        .filter(|run| run.piece.layer == RecordingLayer::Fresh)
        .collect()
}

pub(crate) fn voice_of(fresh_applied: bool, runs: &[RecordingRun]) -> TakeVoice {
    let take = last_take(fresh_applied, runs);
    let ready =
        |run: &&RecordingRun| run.piece.song_reaches_microphone && run.cleaned_blob_id.is_some();
    if take.is_empty() || !take.iter().all(ready) {
        return TakeVoice::None;
    }
    if take.iter().all(|run| run.voice_shown) {
        TakeVoice::Voice
    } else {
        TakeVoice::Cleaned
    }
}

pub(crate) struct RunVersions {
    pub(crate) run: RecordingRun,
    pub(crate) cleaned: Vec<i16>,
    pub(crate) has_voice: bool,
}

pub(crate) struct TakeVersions {
    pub(crate) sample_rate: u32,
    pub(crate) runs: Vec<RunVersions>,
}

#[derive(Clone, Copy)]
pub(crate) enum RunChange<'a> {
    Keep {
        run: &'a RecordingRun,
        voice: &'a [i16],
    },
    Show {
        run: &'a RecordingRun,
        voice: bool,
    },
}

impl RunChange<'_> {
    pub(crate) const fn shows(self) -> bool {
        matches!(self, Self::Show { .. })
    }

    const fn run(&self) -> &RecordingRun {
        match self {
            Self::Keep { run, .. } | Self::Show { run, .. } => run,
        }
    }
}

pub(crate) async fn read_take_versions(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    voice: bool,
) -> Result<Option<TakeVersions>, BoxedError> {
    let Some((recording, _)) = read_project_state(storage, project_id, recording_id).await? else {
        return Ok(None);
    };
    let runs = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    let shown = voice_of(recording.fresh_applied, &runs);
    let wanted = if voice {
        TakeVoice::Cleaned
    } else {
        TakeVoice::Voice
    };
    if shown != wanted {
        return Ok(None);
    }
    let sample_rate = recording
        .audio
        .as_ref()
        .ok_or("The recording is missing")?
        .sample_rate;
    let mut versions = Vec::new();
    for run in last_take(recording.fresh_applied, &runs) {
        versions.push(read_versions(storage, run.clone()).await?);
    }
    Ok(Some(TakeVersions {
        sample_rate: u32::try_from(sample_rate)?,
        runs: versions,
    }))
}

async fn read_stored(
    storage: &Arc<Storage>,
    stored_id: Option<&str>,
    missing: &str,
) -> Result<Vec<i16>, BoxedError> {
    let blob_id = stored_id.ok_or(missing)?;
    Ok(read_pcm(&blob_path(&storage.blobs_path, blob_id))
        .await?
        .ok_or(missing)?)
}

async fn read_versions(
    storage: &Arc<Storage>,
    run: RecordingRun,
) -> Result<RunVersions, BoxedError> {
    let cleaned = read_stored(storage, run.cleaned_blob_id.as_deref(), MISSING_CLEANED).await?;
    let has_voice = match run.voice_blob_id.as_deref() {
        Some(voice_id) => try_exists(blob_path(&storage.blobs_path, voice_id))
            .await
            .unwrap_or(false),
        None => false,
    };
    Ok(RunVersions {
        run,
        cleaned,
        has_voice,
    })
}

type Staged = (Vec<RecordingPiece>, Vec<RecordingRun>, Vec<StagedBlob>);

async fn keep_voice(
    storage: &Arc<Storage>,
    (area, sample_rate): (&Path, i64),
    (pieces, runs, at): (&[RecordingPiece], &[RecordingRun], usize),
    sung: &[i16],
) -> Result<Option<Staged>, BoxedError> {
    if runs[at].voice_shown {
        return Err(MISSING_VOICE.into());
    }
    let blob = stage_blob(area, &storage.blobs_path);
    write_samples(&blob, sung, sample_rate).await?;
    let mut next = runs.to_vec();
    next[at].voice_blob_id = Some(blob.blob_id().to_owned());
    Ok(Some((pieces.to_vec(), next, vec![blob])))
}

async fn show_voice(
    storage: &Arc<Storage>,
    (area, sample_rate): (&Path, i64),
    (pieces, runs, at): (&[RecordingPiece], &[RecordingRun], usize),
    voice: bool,
) -> Result<Option<Staged>, BoxedError> {
    let stored = &runs[at];
    if stored.voice_shown == voice {
        return Ok(None);
    }
    let cleaned = read_stored(storage, stored.cleaned_blob_id.as_deref(), MISSING_CLEANED).await?;
    let sung = read_stored(storage, stored.voice_blob_id.as_deref(), MISSING_VOICE).await?;
    let (from, to) = if voice {
        (cleaned.as_slice(), sung.as_slice())
    } else {
        (sung.as_slice(), cleaned.as_slice())
    };
    let take: Vec<RecordingPiece> = runs
        .iter()
        .filter(|run| run.piece.layer == RecordingLayer::Fresh)
        .map(|run| run.piece.clone())
        .collect();
    let placed = Placed {
        run: &stored.piece,
        from,
        to,
    };
    let (placed_pieces, blobs) =
        place_pieces(storage, (area, sample_rate), (pieces, &take), &placed).await?;
    let mut next = runs.to_vec();
    next[at].voice_shown = voice;
    Ok(Some((placed_pieces, next, blobs)))
}

pub(crate) async fn stage_change(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    change: RunChange<'_>,
) -> Result<Option<CleanedPieces>, BoxedError> {
    let Some((recording, pieces)) = read_project_state(storage, project_id, recording_id).await?
    else {
        return Ok(None);
    };
    let runs = read_database(storage, move |database| {
        database.recording_runs(recording_id)
    })
    .await?;
    let asked = change.run();
    let Some(at) = runs.iter().position(|run| {
        run.piece.layer == RecordingLayer::Fresh
            && run.piece.blob_id == asked.piece.blob_id
            && run.cleaned_blob_id == asked.cleaned_blob_id
    }) else {
        return Ok(None);
    };
    let sample_rate = recording
        .audio
        .as_ref()
        .ok_or("The recording is missing")?
        .sample_rate;
    let area = voice_area(&storage.work_path, project_id);
    let _ = remove_dir_all(&area).await;
    let place = (area.as_path(), sample_rate);
    let held = (pieces.as_slice(), runs.as_slice(), at);
    let staged = match change {
        RunChange::Keep { voice, .. } => keep_voice(storage, place, held, voice).await?,
        RunChange::Show { voice, .. } => show_voice(storage, place, held, voice).await?,
    };
    Ok(staged.map(|(next_pieces, next_runs, blobs)| CleanedPieces {
        recording_id,
        seen: (pieces, runs),
        pieces: next_pieces,
        runs: next_runs,
        fresh_applied: recording.fresh_applied,
        speaker_path: None,
        blobs,
    }))
}

pub(crate) fn hush_lost(cleaned: &[i16], voice: &mut [i16]) {
    for (start, end) in stretches(cleaned.len().min(voice.len()), |index| cleaned[index] == 0) {
        if end - start >= LOST_FRAMES {
            voice[start..end].fill(0);
        }
    }
}

#[cfg(test)]
mod tests {
    use musetric_db::{RecordingLayer, RecordingPiece, RecordingRun};

    use super::{TakeVoice, hush_lost, voice_of};

    fn run(layer: RecordingLayer, cleaned: bool, voice_shown: bool) -> RecordingRun {
        on(layer, (cleaned, voice_shown), true)
    }

    fn on(
        layer: RecordingLayer,
        (cleaned, voice_shown): (bool, bool),
        song_reaches_microphone: bool,
    ) -> RecordingRun {
        RecordingRun {
            piece: RecordingPiece {
                blob_id: "sung".to_owned(),
                layer,
                song_start_frame: 0,
                frame_count: 1_000,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                song_reaches_microphone,
            },
            played_blob_id: "played".to_owned(),
            cleaned,
            cleaned_blob_id: cleaned.then(|| "cleaned".to_owned()),
            voice_blob_id: voice_shown.then(|| "voice".to_owned()),
            voice_shown,
        }
    }

    #[test]
    fn offers_the_voice_only_for_the_last_take_once_it_is_cleaned() {
        let fresh = RecordingLayer::Fresh;
        assert_eq!(
            voice_of(true, &[run(fresh, true, false)]),
            TakeVoice::Cleaned
        );
        assert_eq!(voice_of(true, &[run(fresh, true, true)]), TakeVoice::Voice);
        assert_eq!(voice_of(true, &[run(fresh, false, false)]), TakeVoice::None);
        assert_eq!(voice_of(false, &[run(fresh, true, false)]), TakeVoice::None);
        assert_eq!(
            voice_of(true, &[run(RecordingLayer::Base, true, false)]),
            TakeVoice::None
        );
        assert_eq!(
            voice_of(true, &[run(fresh, true, true), run(fresh, false, false)]),
            TakeVoice::None,
            "a take waits until each of its runs is cleaned"
        );
        assert_eq!(voice_of(true, &[]), TakeVoice::None);
        assert_eq!(
            voice_of(true, &[on(fresh, (true, false), false)]),
            TakeVoice::None,
            "a take in the headphones holds no song to take away"
        );
    }

    #[test]
    fn keeps_the_voice_silent_where_the_microphone_lost_the_take() {
        let mut cleaned = vec![100_i16; 400];
        cleaned[100..200].fill(0);
        cleaned[300..310].fill(0);
        let mut voice = vec![7_i16; 400];

        hush_lost(&cleaned, &mut voice);

        assert!(voice[100..200].iter().all(|sample| *sample == 0));
        assert!(
            voice[300..310].iter().all(|sample| *sample == 7),
            "a short pause is the voice's own"
        );
        assert!(voice[..100].iter().all(|sample| *sample == 7));
    }
}
