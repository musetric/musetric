pub type Migration = &'static [&'static str];

const CREATE_PROJECT: &str = "
  CREATE TABLE Project (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    sampleRate INTEGER NOT NULL,
    frameCount INTEGER NOT NULL,
    paused INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0
  );
";

const CREATE_PROCESSING_STEP: &str = "
  CREATE TABLE ProcessingStep (
    projectId INTEGER NOT NULL,
    step TEXT NOT NULL CHECK (
      step IN ('separation', 'transcription', 'rhythm', 'key', 'chords', 'voiceRange')
    ),
    status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'done', 'failed')),
    error TEXT,
    attemptId TEXT,
    computationId TEXT,
    checkpointGeneration INTEGER NOT NULL DEFAULT 0,
    pass TEXT,
    nextUnit INTEGER NOT NULL DEFAULT 0,
    unitCount INTEGER NOT NULL DEFAULT 0,
    prefixFrames INTEGER NOT NULL DEFAULT 0,
    tailHash TEXT,
    tailBytes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (projectId, step),
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_PROCESSING_STEP_INDEX: &str = "
  CREATE INDEX ProcessingStep_step_status_index ON ProcessingStep (step, status);
";

const CREATE_AUDIO_MASTER: &str = "
  CREATE TABLE AudioMaster (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('source', 'lead', 'backing', 'instrumental')),
    blobId TEXT NOT NULL UNIQUE,
    waveBlobId TEXT UNIQUE,
    UNIQUE(projectId, type),
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_AUDIO_MASTER_INDEX: &str = "
  CREATE INDEX AudioMaster_projectId_type_index ON AudioMaster (projectId, type);
";

const CREATE_STEM_LOUDNESS: &str = "
  CREATE TABLE StemLoudness (
    projectId INTEGER NOT NULL,
    stemType TEXT NOT NULL CHECK (stemType IN ('source', 'lead', 'backing', 'instrumental')),
    integratedLufs REAL NOT NULL,
    truePeakDb REAL NOT NULL,
    p95RmsDb REAL,
    PRIMARY KEY (projectId, stemType),
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_PREVIEW: &str = "
  CREATE TABLE Preview (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    filename TEXT NOT NULL,
    contentType TEXT NOT NULL,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_SUBTITLE: &str = "
  CREATE TABLE Subtitle (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_RHYTHM: &str = "
  CREATE TABLE Rhythm (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_KEY: &str = "
  CREATE TABLE Key (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_CHORDS: &str = "
  CREATE TABLE Chords (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_VOICE_RANGE: &str = "
  CREATE TABLE VoiceRange (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING: &str = "
  CREATE TABLE Recording (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL,
    name TEXT NOT NULL COLLATE NOCASE,
    active INTEGER NOT NULL DEFAULT 0,
    waveBlobId TEXT UNIQUE,
    sampleRate INTEGER,
    frameCount INTEGER,
    freshApplied INTEGER NOT NULL DEFAULT 1,
    UNIQUE(projectId, name),
    CHECK ((waveBlobId IS NULL) = (sampleRate IS NULL) AND (sampleRate IS NULL) = (frameCount IS NULL)),
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_ACTIVE_INDEX: &str =
    "CREATE UNIQUE INDEX Recording_active_index ON Recording (projectId) WHERE active = 1;";

const CREATE_RECORDING_PIECE: &str = "
  CREATE TABLE RecordingPiece (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recordingId INTEGER NOT NULL,
    blobId TEXT NOT NULL UNIQUE,
    layer TEXT NOT NULL CHECK (layer IN ('base', 'fresh')),
    songStartFrame INTEGER NOT NULL,
    frameCount INTEGER NOT NULL,
    tempo REAL NOT NULL,
    transpose INTEGER NOT NULL,
    octave INTEGER NOT NULL,
    FOREIGN KEY (recordingId) REFERENCES Recording(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_PIECE_INDEX: &str =
    "CREATE INDEX RecordingPiece_recordingId_index ON RecordingPiece (recordingId);";

const CREATE_PROCESSING: &str = "
  CREATE TABLE Processing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paused INTEGER NOT NULL DEFAULT 0
  );
";

const INSERT_PROCESSING: &str = "INSERT INTO Processing (id, paused) VALUES (1, 0);";

const V001_INITIAL: Migration = &[
    CREATE_PROJECT,
    CREATE_PROCESSING_STEP,
    CREATE_PROCESSING_STEP_INDEX,
    CREATE_AUDIO_MASTER,
    CREATE_AUDIO_MASTER_INDEX,
    CREATE_STEM_LOUDNESS,
    CREATE_PREVIEW,
    CREATE_SUBTITLE,
    CREATE_RHYTHM,
    CREATE_KEY,
    CREATE_CHORDS,
    CREATE_VOICE_RANGE,
    CREATE_RECORDING,
    CREATE_RECORDING_ACTIVE_INDEX,
    CREATE_RECORDING_PIECE,
    CREATE_RECORDING_PIECE_INDEX,
    CREATE_PROCESSING,
    INSERT_PROCESSING,
];

const ADD_RECORDING_PIECE_GAIN: &str =
    "ALTER TABLE RecordingPiece ADD COLUMN gainDb REAL NOT NULL DEFAULT 0;";

const V002_RECORDING_PIECE_GAIN: Migration = &[ADD_RECORDING_PIECE_GAIN];

const ADD_RECORDING_PIECE_SONG: &str =
    "ALTER TABLE RecordingPiece ADD COLUMN songReachesMicrophone INTEGER NOT NULL DEFAULT 0;";

const V003_RECORDING_PIECE_SONG: Migration = &[ADD_RECORDING_PIECE_SONG];

const CREATE_RECORDING_RUN: &str = "
  CREATE TABLE RecordingRun (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    recordingId INTEGER NOT NULL,
    blobId TEXT NOT NULL UNIQUE,
    playedBlobId TEXT NOT NULL UNIQUE,
    layer TEXT NOT NULL CHECK (layer IN ('base', 'fresh')),
    songStartFrame INTEGER NOT NULL,
    frameCount INTEGER NOT NULL,
    tempo REAL NOT NULL,
    transpose INTEGER NOT NULL,
    octave INTEGER NOT NULL,
    gainDb REAL NOT NULL,
    FOREIGN KEY (recordingId) REFERENCES Recording(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_RUN_INDEX: &str =
    "CREATE INDEX RecordingRun_recordingId_index ON RecordingRun (recordingId);";

const V004_RECORDING_RUN: Migration = &[CREATE_RECORDING_RUN, CREATE_RECORDING_RUN_INDEX];

const ADD_RECORDING_RUN_CLEANED: &str =
    "ALTER TABLE RecordingRun ADD COLUMN cleaned INTEGER NOT NULL DEFAULT 0;";

const V005_RECORDING_RUN_CLEANED: Migration = &[ADD_RECORDING_RUN_CLEANED];

const ADD_RECORDING_SPEAKER_PATH: &str = "ALTER TABLE Recording ADD COLUMN speakerPathBlobId TEXT;";

const V006_RECORDING_SPEAKER_PATH: Migration = &[ADD_RECORDING_SPEAKER_PATH];

const ADD_RECORDING_RUN_CLEANED_BLOB: &str =
    "ALTER TABLE RecordingRun ADD COLUMN cleanedBlobId TEXT;";

const ADD_RECORDING_RUN_VOICE_BLOB: &str = "ALTER TABLE RecordingRun ADD COLUMN voiceBlobId TEXT;";

const ADD_RECORDING_RUN_VOICE_SHOWN: &str =
    "ALTER TABLE RecordingRun ADD COLUMN voiceShown INTEGER NOT NULL DEFAULT 0;";

const V007_RECORDING_RUN_VERSIONS: Migration = &[
    ADD_RECORDING_RUN_CLEANED_BLOB,
    ADD_RECORDING_RUN_VOICE_BLOB,
    ADD_RECORDING_RUN_VOICE_SHOWN,
];

pub const MIGRATIONS: &[Migration] = &[
    V001_INITIAL,
    V002_RECORDING_PIECE_GAIN,
    V003_RECORDING_PIECE_SONG,
    V004_RECORDING_RUN,
    V005_RECORDING_RUN_CLEANED,
    V006_RECORDING_SPEAKER_PATH,
    V007_RECORDING_RUN_VERSIONS,
];
