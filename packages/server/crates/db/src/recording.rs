use rusqlite::{Connection, OptionalExtension, Result, Row, Transaction};

const NAME_PREFIX: &str = "recording ";
const RECORDING_COLUMNS: &str = "id, projectId, name, active, waveBlobId, sampleRate, frameCount";
const TAKE_COLUMNS: &str = "RecordingTake.id, tempo, transpose, octave, gainDb, correctionDb,
  movedFrames, songReachesMicrophone";
const PIECE_COLUMNS: &str = "blobId, songStartFrame, frameCount";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecordingAudio {
    pub wave_blob_id: String,
    pub sample_rate: i64,
    pub frame_count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recording {
    pub id: i64,
    pub project_id: i64,
    pub name: String,
    pub active: bool,
    pub audio: Option<RecordingAudio>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RecordingTake {
    pub id: String,
    pub tempo: f64,
    pub transpose: i64,
    pub octave: i64,
    pub gain_db: f64,
    pub correction_db: f64,
    pub moved_frames: i64,
    pub song_reaches_microphone: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TakeChange {
    pub octave: Option<i64>,
    pub gain_db: Option<f64>,
    pub moved_frames: Option<i64>,
}

impl TakeChange {
    #[must_use]
    pub fn of(self, take: RecordingTake) -> RecordingTake {
        let gain_db = self.gain_db.unwrap_or(take.gain_db);
        RecordingTake {
            octave: self.octave.unwrap_or(take.octave),
            correction_db: take.correction_db + (gain_db - take.gain_db),
            gain_db,
            moved_frames: self.moved_frames.unwrap_or(take.moved_frames),
            ..take
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct TakeChanged {
    pub before: RecordingTake,
    pub after: RecordingTake,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RecordingPiece {
    pub take: RecordingTake,
    pub blob_id: String,
    pub song_start_frame: i64,
    pub frame_count: i64,
}

impl RecordingPiece {
    const fn recorded_at(&self) -> i64 {
        self.song_start_frame - self.take.moved_frames
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct RecordingRun {
    pub piece: RecordingPiece,
    pub played_blob_id: String,
    pub cleaned: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordingOutcome {
    Done,
    Missing,
    Refused,
}

fn read_row(row: &Row) -> Result<Recording> {
    let stored: (Option<String>, Option<i64>, Option<i64>) =
        (row.get(4)?, row.get(5)?, row.get(6)?);
    let audio = match stored {
        (Some(wave_blob_id), Some(sample_rate), Some(frame_count)) => Some(RecordingAudio {
            wave_blob_id,
            sample_rate,
            frame_count,
        }),
        _ => None,
    };
    Ok(Recording {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        active: row.get(3)?,
        audio,
    })
}

pub(crate) fn read_recording(
    connection: &Connection,
    recording_id: i64,
) -> Result<Option<Recording>> {
    connection
        .query_row(
            &format!("SELECT {RECORDING_COLUMNS} FROM Recording WHERE id = ?1"),
            [recording_id],
            read_row,
        )
        .optional()
}

pub(crate) fn read_recordings(connection: &Connection, project_id: i64) -> Result<Vec<Recording>> {
    let mut statement = connection.prepare(&format!(
        "SELECT {RECORDING_COLUMNS} FROM Recording WHERE projectId = ?1 ORDER BY id"
    ))?;
    let rows = statement.query_map([project_id], read_row)?;
    rows.collect()
}

fn read_take(row: &Row) -> Result<RecordingTake> {
    Ok(RecordingTake {
        id: row.get(0)?,
        tempo: row.get(1)?,
        transpose: row.get(2)?,
        octave: row.get(3)?,
        gain_db: row.get(4)?,
        correction_db: row.get(5)?,
        moved_frames: row.get(6)?,
        song_reaches_microphone: row.get(7)?,
    })
}

fn read_piece(row: &Row) -> Result<RecordingPiece> {
    let take = read_take(row)?;
    let recorded_at: i64 = row.get(9)?;
    Ok(RecordingPiece {
        blob_id: row.get(8)?,
        song_start_frame: recorded_at + take.moved_frames,
        frame_count: row.get(10)?,
        take,
    })
}

pub(crate) fn read_recording_pieces(
    connection: &Connection,
    recording_id: i64,
) -> Result<Vec<RecordingPiece>> {
    let mut statement = connection.prepare(&format!(
        "SELECT {TAKE_COLUMNS}, {PIECE_COLUMNS}
         FROM RecordingPiece JOIN RecordingTake ON RecordingTake.id = takeId
         WHERE recordingId = ?1 ORDER BY RecordingTake.rowid, RecordingPiece.id"
    ))?;
    let rows = statement.query_map([recording_id], read_piece)?;
    rows.collect()
}

pub(crate) fn read_recording_runs(
    connection: &Connection,
    recording_id: i64,
) -> Result<Vec<RecordingRun>> {
    let mut statement = connection.prepare(&format!(
        "SELECT {TAKE_COLUMNS}, {PIECE_COLUMNS}, playedBlobId, cleaned
         FROM RecordingRun JOIN RecordingTake ON RecordingTake.id = takeId
         WHERE recordingId = ?1 ORDER BY RecordingRun.id"
    ))?;
    let rows = statement.query_map([recording_id], |row| {
        Ok(RecordingRun {
            piece: read_piece(row)?,
            played_blob_id: row.get(11)?,
            cleaned: row.get(12)?,
        })
    })?;
    rows.collect()
}

pub(crate) fn read_take_owner(connection: &Connection, take_id: &str) -> Result<Option<i64>> {
    connection
        .query_row(
            "SELECT recordingId FROM RecordingTake WHERE id = ?1",
            [take_id],
            |row| row.get(0),
        )
        .optional()
}

pub(crate) fn read_uncleaned_recordings(connection: &Connection) -> Result<Vec<(i64, i64)>> {
    let mut statement = connection.prepare(
        "SELECT DISTINCT Recording.projectId, Recording.id
         FROM RecordingRun
           JOIN RecordingTake ON RecordingTake.id = takeId
           JOIN Recording ON Recording.id = recordingId
         WHERE RecordingRun.cleaned = 0
         ORDER BY Recording.id",
    )?;
    let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    rows.collect()
}

fn next_name(names: &[String]) -> String {
    let last = names
        .iter()
        .filter_map(|name| {
            name.to_lowercase()
                .strip_prefix(NAME_PREFIX)?
                .parse::<u32>()
                .ok()
        })
        .max()
        .unwrap_or(0);
    format!("Recording {}", last.saturating_add(1))
}

pub(crate) fn insert_recording(transaction: &Transaction, project_id: i64) -> Result<i64> {
    let names = {
        let mut statement =
            transaction.prepare("SELECT name FROM Recording WHERE projectId = ?1")?;
        let rows = statement.query_map([project_id], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>>>()?
    };
    transaction.execute(
        "UPDATE Recording SET active = 0 WHERE projectId = ?1 AND active = 1",
        [project_id],
    )?;
    transaction.execute(
        "INSERT INTO Recording (projectId, name, active) VALUES (?1, ?2, 1)",
        (project_id, next_name(&names)),
    )?;
    Ok(transaction.last_insert_rowid())
}

fn read_active(
    transaction: &Transaction,
    project_id: i64,
    recording_id: i64,
) -> Result<Option<bool>> {
    transaction
        .query_row(
            "SELECT active FROM Recording WHERE id = ?1 AND projectId = ?2",
            (recording_id, project_id),
            |row| row.get(0),
        )
        .optional()
}

pub(crate) fn write_recording_name(
    transaction: &Transaction,
    project_id: i64,
    recording_id: i64,
    name: &str,
) -> Result<RecordingOutcome> {
    if read_active(transaction, project_id, recording_id)?.is_none() {
        return Ok(RecordingOutcome::Missing);
    }
    let taken = transaction
        .query_row(
            "SELECT 1 FROM Recording WHERE projectId = ?1 AND id <> ?2 AND name = ?3",
            (project_id, recording_id, name),
            |_| Ok(()),
        )
        .optional()?;
    if taken.is_some() {
        return Ok(RecordingOutcome::Refused);
    }
    transaction.execute(
        "UPDATE Recording SET name = ?2 WHERE id = ?1",
        (recording_id, name),
    )?;
    Ok(RecordingOutcome::Done)
}

pub(crate) fn write_active_recording(
    transaction: &Transaction,
    project_id: i64,
    recording_id: i64,
) -> Result<RecordingOutcome> {
    if read_active(transaction, project_id, recording_id)?.is_none() {
        return Ok(RecordingOutcome::Missing);
    }
    transaction.execute(
        "UPDATE Recording SET active = 0 WHERE projectId = ?1 AND active = 1 AND id <> ?2",
        (project_id, recording_id),
    )?;
    transaction.execute(
        "UPDATE Recording SET active = 1 WHERE id = ?1",
        [recording_id],
    )?;
    Ok(RecordingOutcome::Done)
}

pub(crate) fn delete_recording(
    transaction: &Transaction,
    project_id: i64,
    recording_id: i64,
) -> Result<RecordingOutcome> {
    let Some(active) = read_active(transaction, project_id, recording_id)? else {
        return Ok(RecordingOutcome::Missing);
    };
    let Some(neighbour) = transaction
        .query_row(
            "SELECT id FROM Recording WHERE projectId = ?1 AND id <> ?2
             ORDER BY id < ?2 DESC, ABS(id - ?2) LIMIT 1",
            (project_id, recording_id),
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    else {
        return Ok(RecordingOutcome::Refused);
    };
    transaction.execute("DELETE FROM Recording WHERE id = ?1", [recording_id])?;
    if active {
        transaction.execute("UPDATE Recording SET active = 1 WHERE id = ?1", [neighbour])?;
    }
    Ok(RecordingOutcome::Done)
}

pub(crate) fn write_recording_audio(
    transaction: &Transaction,
    recording_id: i64,
    audio: &RecordingAudio,
) -> Result<()> {
    transaction.execute(
        "UPDATE Recording SET waveBlobId = ?2, sampleRate = ?3, frameCount = ?4 WHERE id = ?1",
        (
            recording_id,
            &audio.wave_blob_id,
            audio.sample_rate,
            audio.frame_count,
        ),
    )?;
    Ok(())
}

pub(crate) fn read_speaker_path(
    connection: &Connection,
    recording_id: i64,
) -> Result<Option<String>> {
    connection
        .query_row(
            "SELECT speakerPathBlobId FROM Recording WHERE id = ?1",
            [recording_id],
            |row| row.get(0),
        )
        .optional()
        .map(Option::flatten)
}

pub(crate) fn write_speaker_path(
    transaction: &Transaction,
    recording_id: i64,
    blob_id: &str,
) -> Result<()> {
    transaction.execute(
        "UPDATE Recording SET speakerPathBlobId = ?2 WHERE id = ?1",
        (recording_id, blob_id),
    )?;
    Ok(())
}

fn write_take(transaction: &Transaction, recording_id: i64, take: &RecordingTake) -> Result<()> {
    if read_take_owner(transaction, &take.id)? == Some(recording_id) {
        return Ok(());
    }
    transaction.execute(
        "INSERT INTO RecordingTake
           (id, recordingId, tempo, transpose, octave, gainDb, correctionDb, movedFrames,
            songReachesMicrophone)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        (
            &take.id,
            recording_id,
            take.tempo,
            take.transpose,
            take.octave,
            take.gain_db,
            take.correction_db,
            take.moved_frames,
            take.song_reaches_microphone,
        ),
    )?;
    Ok(())
}

pub(crate) fn write_take_change(
    transaction: &Transaction,
    (project_id, recording_id): (i64, i64),
    take_id: &str,
    change: TakeChange,
) -> Result<Option<TakeChanged>> {
    let found = transaction
        .query_row(
            &format!(
                "SELECT {TAKE_COLUMNS}
                 FROM RecordingTake JOIN Recording ON Recording.id = recordingId
                 WHERE RecordingTake.id = ?1 AND recordingId = ?2 AND projectId = ?3"
            ),
            (take_id, recording_id, project_id),
            read_take,
        )
        .optional()?;
    let Some(before) = found else {
        return Ok(None);
    };
    let after = change.of(before.clone());
    transaction.execute(
        "UPDATE RecordingTake
         SET octave = ?2, gainDb = ?3, correctionDb = ?4, movedFrames = ?5 WHERE id = ?1",
        (
            take_id,
            after.octave,
            after.gain_db,
            after.correction_db,
            after.moved_frames,
        ),
    )?;
    Ok(Some(TakeChanged { before, after }))
}

pub(crate) fn write_recording_pieces(
    transaction: &Transaction,
    recording_id: i64,
    pieces: &[RecordingPiece],
    runs: &[RecordingRun],
) -> Result<()> {
    for table in ["RecordingPiece", "RecordingRun"] {
        transaction.execute(
            &format!(
                "DELETE FROM {table}
                 WHERE takeId IN (SELECT id FROM RecordingTake WHERE recordingId = ?1)"
            ),
            [recording_id],
        )?;
    }
    for piece in pieces {
        write_take(transaction, recording_id, &piece.take)?;
        transaction.execute(
            "INSERT INTO RecordingPiece (takeId, blobId, songStartFrame, frameCount)
             VALUES (?1, ?2, ?3, ?4)",
            (
                &piece.take.id,
                &piece.blob_id,
                piece.recorded_at(),
                piece.frame_count,
            ),
        )?;
    }
    transaction.execute(
        "DELETE FROM RecordingTake
         WHERE recordingId = ?1 AND id NOT IN (SELECT takeId FROM RecordingPiece)",
        [recording_id],
    )?;
    for run in runs {
        let piece = &run.piece;
        transaction.execute(
            "INSERT INTO RecordingRun
               (takeId, blobId, playedBlobId, songStartFrame, frameCount, cleaned)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            (
                &piece.take.id,
                &piece.blob_id,
                &run.played_blob_id,
                piece.recorded_at(),
                piece.frame_count,
                run.cleaned,
            ),
        )?;
    }
    Ok(())
}
