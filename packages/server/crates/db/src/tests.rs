use std::{
    fs::{copy, create_dir_all, read_dir, remove_dir_all, write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicUsize, Ordering},
};

use crate::{
    MIGRATIONS, Migration, MigrationFailure, MigrationReport, OpenOptions, RecordingPiece,
    RecordingRun, create_backup_name, init_database, open_database, open_readonly,
    read_schema_version, run_migrations,
};
use rusqlite::Connection;
use time::macros::datetime;

const SCHEMA_QUERY: &str = "
  SELECT type, name, sql FROM sqlite_schema
  WHERE name NOT LIKE 'sqlite_%'
  ORDER BY type, name
";

const EXPECTED_FINGERPRINT: &str = include_str!("../schema.fingerprint.json");

const SECOND_STEP: Migration = &["ALTER TABLE Project ADD COLUMN note TEXT"];

const FAILING_SECOND_STEP: Migration = &[
    "ALTER TABLE Project ADD COLUMN note TEXT",
    "ALTER TABLE Missing ADD COLUMN note TEXT",
];

const FAILING_THIRD_STEP: Migration = &[
    "ALTER TABLE Project ADD COLUMN laterNote TEXT",
    "ALTER TABLE Missing ADD COLUMN note TEXT",
];

const DANGLING_STEP: Migration =
    &["INSERT INTO AudioMaster (projectId, type, blobId) VALUES (404, 'lead', 'orphan')"];

static WORKSPACE_COUNT: AtomicUsize = AtomicUsize::new(0);

struct Workspace {
    directory: PathBuf,
}

impl Workspace {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!(
            "musetric-db-{}-{:?}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            WORKSPACE_COUNT.fetch_add(1, Ordering::Relaxed)
        ));
        create_dir_all(&directory).unwrap();
        Self { directory }
    }

    fn database_path(&self) -> PathBuf {
        self.directory.join("db").join("app.db")
    }

    fn backups(&self) -> Vec<String> {
        let directory = self.directory.join("db").join("backups");
        if !directory.exists() {
            return Vec::new();
        }
        read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect()
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = remove_dir_all(&self.directory);
    }
}

fn with_steps(extra: &[Migration]) -> Vec<Migration> {
    MIGRATIONS
        .iter()
        .copied()
        .chain(extra.iter().copied())
        .collect()
}

fn migrate(
    workspace: &Workspace,
    steps: &[Migration],
) -> Result<MigrationReport, MigrationFailure> {
    run_migrations(&workspace.database_path(), steps)
}

fn failure(workspace: &Workspace, steps: &[Migration]) -> MigrationFailure {
    migrate(workspace, steps).expect_err("the migration was expected to fail")
}

fn read<T>(path: &Path, read: impl FnOnce(&Connection) -> T) -> T {
    read(&open_readonly(path).unwrap())
}

fn user_version(path: &Path) -> usize {
    read(path, |connection| read_schema_version(connection).unwrap())
}

fn journal_mode(path: &Path) -> String {
    read(path, |connection| {
        connection
            .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
            .unwrap()
    })
}

fn project_columns(path: &Path) -> Vec<String> {
    read(path, |connection| {
        let mut statement = connection.prepare("PRAGMA table_info(Project)").unwrap();

        statement
            .query_map([], |row| row.get::<_, String>(1))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    })
}

fn normalize(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn fingerprint(path: &Path) -> Vec<String> {
    read(path, |connection| {
        let mut statement = connection.prepare(SCHEMA_QUERY).unwrap();

        statement
            .query_map([], |row| {
                let kind: String = row.get(0)?;
                let name: String = row.get(1)?;
                let sql: String = row.get(2)?;
                Ok(format!(
                    "{} {} {}",
                    normalize(&kind),
                    normalize(&name),
                    normalize(&sql)
                ))
            })
            .unwrap()
            .map(Result::unwrap)
            .collect()
    })
}

#[test]
fn creates_a_fresh_database_with_the_expected_physical_schema() {
    let workspace = Workspace::new();
    let path = workspace.database_path();

    let report = init_database(&path).unwrap();

    assert_eq!(report.from_version, 0);
    assert_eq!(report.to_version, MIGRATIONS.len());
    assert_eq!(report.backup_path, None);
    assert_eq!(user_version(&path), MIGRATIONS.len());
    assert_eq!(journal_mode(&path), "wal");
    assert_eq!(workspace.backups(), Vec::<String>::new());

    let expected: Vec<String> = serde_json::from_str(EXPECTED_FINGERPRINT).unwrap();
    assert_eq!(fingerprint(&path), expected);
}

#[test]
fn does_nothing_on_a_database_that_is_already_up_to_date() {
    let workspace = Workspace::new();
    migrate(&workspace, MIGRATIONS).unwrap();

    let report = migrate(&workspace, MIGRATIONS).unwrap();

    assert_eq!(report.from_version, MIGRATIONS.len());
    assert_eq!(report.to_version, MIGRATIONS.len());
    assert_eq!(workspace.backups(), Vec::<String>::new());
}

#[test]
fn refuses_a_database_newer_than_the_catalog_without_touching_it() {
    let workspace = Workspace::new();
    migrate(&workspace, &with_steps(&[SECOND_STEP])).unwrap();

    let failed = failure(&workspace, MIGRATIONS);

    assert_eq!(failed.backup_path(), None);
    assert_eq!(
        user_version(&workspace.database_path()),
        MIGRATIONS.len() + 1
    );
    assert_eq!(workspace.backups(), Vec::<String>::new());
}

#[test]
fn reports_a_damaged_file_without_attempting_a_backup() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    create_dir_all(path.parent().unwrap()).unwrap();
    write(&path, "this is not a database").unwrap();

    let failed = failure(&workspace, MIGRATIONS);

    assert_eq!(failed.backup_path(), None);
    assert_eq!(failed.committed_version(), None);
}

#[test]
fn rolls_a_failing_step_back_and_keeps_the_previous_version() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, MIGRATIONS).unwrap();

    let failed = failure(&workspace, &with_steps(&[FAILING_SECOND_STEP]));

    assert_eq!(failed.committed_version(), Some(MIGRATIONS.len()));
    assert_eq!(user_version(&path), MIGRATIONS.len());
    assert!(!project_columns(&path).contains(&"note".to_owned()));
    assert!(failed.backup_path().unwrap().exists());
}

#[test]
fn keeps_a_committed_earlier_step_when_a_later_step_fails() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, MIGRATIONS).unwrap();

    let failed = failure(&workspace, &with_steps(&[SECOND_STEP, FAILING_THIRD_STEP]));

    assert_eq!(failed.committed_version(), Some(MIGRATIONS.len() + 1));
    assert_eq!(user_version(&path), MIGRATIONS.len() + 1);

    let columns = project_columns(&path);
    assert!(columns.contains(&"note".to_owned()));
    assert!(!columns.contains(&"laterNote".to_owned()));
}

#[test]
fn leaves_a_restored_backup_in_wal_mode_once_it_is_opened_again() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, MIGRATIONS).unwrap();
    let report = migrate(&workspace, &with_steps(&[SECOND_STEP])).unwrap();
    let backup_path = report.backup_path.unwrap();

    assert_eq!(journal_mode(&backup_path), "delete");

    copy(&backup_path, &path).unwrap();
    drop(open_database(&path, &OpenOptions { foreign_keys: true }).unwrap());

    assert_eq!(journal_mode(&path), "wal");
}

#[test]
fn rejects_a_step_that_leaves_a_dangling_foreign_key() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, MIGRATIONS).unwrap();

    failure(&workspace, &with_steps(&[DANGLING_STEP]));

    assert_eq!(user_version(&path), MIGRATIONS.len());
    let orphan: Option<i64> = read(&path, |connection| {
        connection
            .query_row(
                "SELECT id FROM AudioMaster WHERE blobId = 'orphan'",
                [],
                |row| row.get(0),
            )
            .ok()
    });
    assert_eq!(orphan, None);
}

const PIECE_BEFORE_ITS_GAIN: &str = "
  INSERT INTO Project (name, sampleRate, frameCount) VALUES ('song', 44100, 100);
  INSERT INTO Recording (projectId, name, active) VALUES (1, 'Recording 1', 1);
  INSERT INTO RecordingPiece
    (recordingId, blobId, layer, songStartFrame, frameCount, tempo, transpose, octave)
    VALUES (1, 'sung', 'base', 10, 90, 0.5, 2, -1);
";

#[test]
fn reads_a_piece_kept_before_pieces_had_a_gain_or_a_route_at_zero_decibels_and_without_the_song() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, &MIGRATIONS[..1]).unwrap();
    open_database(&path, &OpenOptions { foreign_keys: true })
        .unwrap()
        .execute_batch(PIECE_BEFORE_ITS_GAIN)
        .unwrap();

    migrate(&workspace, MIGRATIONS).unwrap();

    let pieces = crate::Reader::open(&path)
        .unwrap()
        .recording_pieces(1)
        .unwrap();
    assert_eq!(
        pieces,
        [RecordingPiece {
            blob_id: "sung".to_owned(),
            song_start_frame: 10,
            frame_count: 90,
            tempo: 0.5,
            transpose: 2,
            octave: -1,
            gain_db: 0.0,
            song_reaches_microphone: false,
        }]
    );
}

#[test]
fn keeps_the_runs_sung_on_the_speaker_and_their_path_with_the_pieces_and_drops_them_with_the_recording()
 {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    init_database(&path).unwrap();
    open_database(&path, &OpenOptions { foreign_keys: true })
        .unwrap()
        .execute_batch(
            "INSERT INTO Project (name, sampleRate, frameCount) VALUES ('song', 48000, 960000);
             INSERT INTO Recording (projectId, name, active) VALUES (1, 'Recording 1', 1);
             INSERT INTO Recording (projectId, name) VALUES (1, 'Recording 2');",
        )
        .unwrap();
    let piece = |blob_id: &str| RecordingPiece {
        blob_id: blob_id.to_owned(),
        song_start_frame: 4_800,
        frame_count: 96_000,
        tempo: 0.8,
        transpose: -2,
        octave: 1,
        gain_db: 12.0,
        song_reaches_microphone: true,
    };
    let run = RecordingRun {
        piece: piece("sung"),
        played_blob_id: "played".to_owned(),
        cleaned: false,
        cleaned_blob_id: None,
        voice_blob_id: None,
        voice_shown: false,
    };

    let writer = crate::Writer::open(&path).unwrap();
    writer
        .replace_recording_pieces(1, (&[piece("cut")], std::slice::from_ref(&run)))
        .unwrap();
    let reader = crate::Reader::open(&path).unwrap();
    assert_eq!(
        reader.recording_runs(1).unwrap(),
        std::slice::from_ref(&run)
    );
    assert_eq!(reader.uncleaned_recordings().unwrap(), [(1, 1)]);
    let mut blob_ids = reader.referenced_blob_ids().unwrap();
    blob_ids.sort();
    assert_eq!(blob_ids, ["cut", "played", "sung"]);

    let cleaned = RecordingRun {
        cleaned: true,
        cleaned_blob_id: Some("cleaned".to_owned()),
        voice_blob_id: Some("voice".to_owned()),
        voice_shown: true,
        ..run
    };
    assert_eq!(reader.speaker_path(1).unwrap(), None);
    writer
        .replace_cleaned_pieces(
            1,
            (&[piece("clean")], std::slice::from_ref(&cleaned)),
            Some("path"),
        )
        .unwrap();
    assert_eq!(reader.recording_runs(1).unwrap(), [cleaned]);
    assert_eq!(reader.uncleaned_recordings().unwrap(), []);
    let mut kept = reader.referenced_blob_ids().unwrap();
    kept.sort();
    assert_eq!(
        kept,
        ["clean", "cleaned", "path", "played", "sung", "voice"]
    );
    assert_eq!(reader.speaker_path(1).unwrap().as_deref(), Some("path"));
    writer
        .replace_cleaned_pieces(1, (&[piece("clean")], &[]), None)
        .unwrap();
    assert_eq!(reader.speaker_path(1).unwrap().as_deref(), Some("path"));

    writer.remove_recording(1, 1).unwrap();
    assert_eq!(reader.recording_runs(1).unwrap(), []);
}

const TAKES_IN_LAYERS: &str = "
  INSERT INTO Project (name, sampleRate, frameCount) VALUES ('song', 48000, 960000);
  INSERT INTO Recording (projectId, name, active, waveBlobId, sampleRate, frameCount, freshApplied)
    VALUES (1, 'Kept', 1, 'kept-wave', 48000, 960000, 1),
      (1, 'Undone', 0, 'undone-wave', 48000, 960000, 0);
  INSERT INTO RecordingPiece
    (recordingId, blobId, layer, songStartFrame, frameCount, tempo, transpose, octave, gainDb,
     songReachesMicrophone)
    VALUES (1, 'kept-later', 'fresh', 100, 50, 1.0, 0, 0, 12.0, 1),
      (1, 'kept-second', 'base', 400, 200, 1.0, 0, 0, 0.0, 0),
      (1, 'kept-first', 'base', 0, 300, 1.0, 0, 0, 0.0, 0),
      (2, 'undone-later', 'fresh', 100, 50, 0.8, 2, -1, 6.0, 1),
      (2, 'undone-first', 'base', 0, 300, 1.0, 0, 0, 0.0, 0);
  INSERT INTO RecordingRun
    (recordingId, blobId, playedBlobId, layer, songStartFrame, frameCount, tempo, transpose,
     octave, gainDb, cleaned)
    VALUES (2, 'undone-first-run', 'undone-first-played', 'base', 0, 300, 1.0, 0, 0, 0.0, 1),
      (2, 'undone-later-run', 'undone-later-played', 'fresh', 100, 50, 0.8, 2, -1, 6.0, 0);
";

#[test]
fn lays_the_takes_kept_in_layers_in_order_and_gives_an_undone_one_a_recording_of_its_own() {
    let workspace = Workspace::new();
    let path = workspace.database_path();
    migrate(&workspace, &MIGRATIONS[..7]).unwrap();
    open_database(&path, &OpenOptions { foreign_keys: true })
        .unwrap()
        .execute_batch(TAKES_IN_LAYERS)
        .unwrap();
    let held = || {
        let reader = crate::Reader::open(&path).unwrap();
        let mut blob_ids = reader.referenced_blob_ids().unwrap();
        blob_ids.sort();
        blob_ids
    };
    let before = held();

    migrate(&workspace, MIGRATIONS).unwrap();

    let reader = crate::Reader::open(&path).unwrap();
    let recordings = reader.recordings(1).unwrap();
    let listed: Vec<(i64, &str, bool)> = recordings
        .iter()
        .map(|recording| (recording.id, recording.name.as_str(), recording.active))
        .collect();
    assert_eq!(
        listed,
        [
            (1, "Kept", true),
            (2, "Undone", false),
            (3, "Undone (undone take)", false),
        ]
    );
    let laid = |recording_id| -> Vec<String> {
        let pieces = reader.recording_pieces(recording_id).unwrap();
        pieces.into_iter().map(|piece| piece.blob_id).collect()
    };
    assert_eq!(laid(1), ["kept-first", "kept-second", "kept-later"]);
    assert_eq!(laid(2), ["undone-first"]);
    let undone = RecordingPiece {
        blob_id: "undone-later".to_owned(),
        song_start_frame: 100,
        frame_count: 50,
        tempo: 0.8,
        transpose: 2,
        octave: -1,
        gain_db: 6.0,
        song_reaches_microphone: true,
    };
    assert_eq!(reader.recording_pieces(3).unwrap(), [undone]);
    let runs = |recording_id| -> Vec<String> {
        let kept = reader.recording_runs(recording_id).unwrap();
        kept.into_iter().map(|run| run.piece.blob_id).collect()
    };
    assert_eq!(runs(2), ["undone-first-run"]);
    assert_eq!(runs(3), ["undone-later-run"]);
    assert_eq!(reader.uncleaned_recordings().unwrap(), [(1, 3)]);
    let own = recordings[2].audio.clone().unwrap();
    assert_eq!((own.sample_rate, own.frame_count), (48_000, 960_000));
    let mut after = held();
    after.retain(|blob_id| *blob_id != own.wave_blob_id);
    assert_eq!(after, before);
}

#[test]
fn avoids_characters_that_no_windows_file_name_may_hold() {
    let name = create_backup_name(3, datetime!(2026-08-08 09:14:16.123 UTC)).unwrap();

    assert_eq!(name, "app-2026-08-08T09-14-16-123Z-v3.db");
    assert!(!name.contains([':', '*', '?', '"', '<', '>', '|']));
}

#[test]
fn shards_a_blob_path_by_the_first_two_byte_pairs() {
    let path = crate::blob_path(Path::new("root"), "1f2e3d4c-0000-4000-8000-000000000001");

    assert_eq!(
        path,
        Path::new("root")
            .join("1f")
            .join("2e")
            .join("1f2e3d4c-0000-4000-8000-000000000001")
    );
}

const BLOB_COLUMNS: [&str; 15] = [
    "AudioMaster.blobId",
    "AudioMaster.waveBlobId",
    "Chords.blobId",
    "Key.blobId",
    "Preview.blobId",
    "Recording.speakerPathBlobId",
    "Recording.waveBlobId",
    "RecordingPiece.blobId",
    "RecordingRun.blobId",
    "RecordingRun.cleanedBlobId",
    "RecordingRun.playedBlobId",
    "RecordingRun.voiceBlobId",
    "Rhythm.blobId",
    "Subtitle.blobId",
    "VoiceRange.blobId",
];

const BLOB_SEED: &str = "
  INSERT INTO Project (name, sampleRate, frameCount) VALUES ('song', 44100, 100);
  INSERT INTO AudioMaster (projectId, type, blobId, waveBlobId)
    VALUES (1, 'lead', 'AudioMaster.blobId', 'AudioMaster.waveBlobId');
  INSERT INTO Preview (projectId, blobId, filename, contentType)
    VALUES (1, 'Preview.blobId', 'cover.png', 'image/png');
  INSERT INTO Subtitle (projectId, blobId) VALUES (1, 'Subtitle.blobId');
  INSERT INTO Rhythm (projectId, blobId) VALUES (1, 'Rhythm.blobId');
  INSERT INTO Key (projectId, blobId) VALUES (1, 'Key.blobId');
  INSERT INTO Chords (projectId, blobId) VALUES (1, 'Chords.blobId');
  INSERT INTO VoiceRange (projectId, blobId) VALUES (1, 'VoiceRange.blobId');
  INSERT INTO Recording
    (projectId, name, active, waveBlobId, sampleRate, frameCount, speakerPathBlobId)
    VALUES (1, 'Recording 1', 1, 'Recording.waveBlobId', 44100, 100, 'Recording.speakerPathBlobId');
  INSERT INTO Recording (projectId, name) VALUES (1, 'Recording 2');
  INSERT INTO RecordingPiece
    (recordingId, blobId, songStartFrame, frameCount, tempo, transpose, octave)
    VALUES (1, 'RecordingPiece.blobId', 0, 100, 1.0, 0, 0);
  INSERT INTO RecordingRun
    (recordingId, blobId, playedBlobId, songStartFrame, frameCount, tempo, transpose, octave,
     gainDb, cleanedBlobId, voiceBlobId)
    VALUES (1, 'RecordingRun.blobId', 'RecordingRun.playedBlobId', 0, 100, 1.0, 0, 0, 12.0,
      'RecordingRun.cleanedBlobId', 'RecordingRun.voiceBlobId');
";

fn schema_columns(path: &Path) -> Vec<(String, String)> {
    let tables: Vec<String> = read(path, |connection| {
        let mut statement = connection
            .prepare(
                "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
            )
            .unwrap();
        statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .map(Result::unwrap)
            .collect()
    });
    let mut columns: Vec<(String, String)> = tables
        .iter()
        .flat_map(|table| {
            read(path, |connection| {
                let mut statement = connection
                    .prepare(&format!("PRAGMA table_info({table})"))
                    .unwrap();
                statement
                    .query_map([], |row| {
                        Ok((row.get::<_, String>(1)?, row.get::<_, String>(2)?))
                    })
                    .unwrap()
                    .map(Result::unwrap)
                    .map(|(column, kind)| (format!("{table}.{column}"), kind))
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    columns.sort();
    columns
}

fn blob_columns(path: &Path) -> Vec<String> {
    schema_columns(path)
        .into_iter()
        .map(|(column, _)| column)
        .filter(|column| column.to_lowercase().ends_with("blobid"))
        .collect()
}

const OTHER_ID_COLUMNS: [&str; 2] = ["ProcessingStep.attemptId", "ProcessingStep.computationId"];

#[test]
fn names_every_text_id_column_that_holds_no_blob() {
    let workspace = Workspace::new();
    init_database(&workspace.database_path()).unwrap();

    let others: Vec<String> = schema_columns(&workspace.database_path())
        .into_iter()
        .filter(|(column, kind)| {
            let lower = column.to_lowercase();
            let text = ["CHAR", "CLOB", "TEXT"]
                .iter()
                .any(|affinity| kind.to_uppercase().contains(affinity));
            text && lower.ends_with("id") && !lower.ends_with("blobid")
        })
        .map(|(column, _)| column)
        .collect();

    assert_eq!(others, OTHER_ID_COLUMNS);
}

#[test]
fn covers_every_blob_column_the_schema_declares() {
    let workspace = Workspace::new();
    init_database(&workspace.database_path()).unwrap();

    assert_eq!(blob_columns(&workspace.database_path()), BLOB_COLUMNS);
}

#[test]
fn lists_a_value_stored_in_every_blob_column() {
    let workspace = Workspace::new();
    init_database(&workspace.database_path()).unwrap();
    let options = OpenOptions { foreign_keys: true };
    open_database(&workspace.database_path(), &options)
        .unwrap()
        .execute_batch(BLOB_SEED)
        .unwrap();

    let reader = crate::Reader::open(&workspace.database_path()).unwrap();
    let mut blob_ids = reader.referenced_blob_ids().unwrap();
    blob_ids.sort();

    assert_eq!(blob_ids, BLOB_COLUMNS);
}
