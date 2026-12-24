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
      step IN ('separation', 'transcription', 'rhythm', 'key', 'chords', 'leadPitch')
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

const CREATE_LEAD_PITCH: &str = "
  CREATE TABLE LeadPitch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    projectId INTEGER NOT NULL UNIQUE,
    blobId TEXT NOT NULL UNIQUE,
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_LEAD_LOUDNESS: &str = "
  CREATE TABLE LeadLoudness (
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
    speakerPathBlobId TEXT,
    UNIQUE(projectId, name),
    CHECK ((waveBlobId IS NULL) = (sampleRate IS NULL) AND (sampleRate IS NULL) = (frameCount IS NULL)),
    FOREIGN KEY (projectId) REFERENCES Project(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_ACTIVE_INDEX: &str =
    "CREATE UNIQUE INDEX Recording_active_index ON Recording (projectId) WHERE active = 1;";

const CREATE_RECORDING_TAKE: &str = "
  CREATE TABLE RecordingTake (
    id TEXT NOT NULL PRIMARY KEY,
    recordingId INTEGER NOT NULL,
    tempo REAL NOT NULL,
    transpose INTEGER NOT NULL,
    octave INTEGER NOT NULL,
    gainDb REAL NOT NULL,
    correctionDb REAL NOT NULL DEFAULT 0,
    movedFrames INTEGER NOT NULL DEFAULT 0,
    songReachesMicrophone INTEGER NOT NULL,
    FOREIGN KEY (recordingId) REFERENCES Recording(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_TAKE_INDEX: &str =
    "CREATE INDEX RecordingTake_recordingId_index ON RecordingTake (recordingId);";

const CREATE_RECORDING_PIECE: &str = "
  CREATE TABLE RecordingPiece (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    takeId TEXT NOT NULL,
    blobId TEXT NOT NULL UNIQUE,
    songStartFrame INTEGER NOT NULL,
    frameCount INTEGER NOT NULL,
    FOREIGN KEY (takeId) REFERENCES RecordingTake(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_PIECE_INDEX: &str =
    "CREATE INDEX RecordingPiece_takeId_index ON RecordingPiece (takeId);";

const CREATE_RECORDING_RUN: &str = "
  CREATE TABLE RecordingRun (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    takeId TEXT NOT NULL,
    blobId TEXT NOT NULL UNIQUE,
    playedBlobId TEXT NOT NULL UNIQUE,
    songStartFrame INTEGER NOT NULL,
    frameCount INTEGER NOT NULL,
    cleaned INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (takeId) REFERENCES RecordingTake(id) ON DELETE CASCADE
  );
";

const CREATE_RECORDING_RUN_INDEX: &str =
    "CREATE INDEX RecordingRun_takeId_index ON RecordingRun (takeId);";

const CREATE_PROCESSING: &str = "
  CREATE TABLE Processing (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    paused INTEGER NOT NULL DEFAULT 0
  );
";

const INSERT_PROCESSING: &str = "INSERT INTO Processing (id, paused) VALUES (1, 0);";

const V009_INITIAL: Migration = &[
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
    CREATE_LEAD_PITCH,
    CREATE_LEAD_LOUDNESS,
    CREATE_RECORDING,
    CREATE_RECORDING_ACTIVE_INDEX,
    CREATE_RECORDING_TAKE,
    CREATE_RECORDING_TAKE_INDEX,
    CREATE_RECORDING_PIECE,
    CREATE_RECORDING_PIECE_INDEX,
    CREATE_RECORDING_RUN,
    CREATE_RECORDING_RUN_INDEX,
    CREATE_PROCESSING,
    INSERT_PROCESSING,
];

pub const FIRST_VERSION: usize = 9;

pub const MIGRATIONS: &[Migration] = &[V009_INITIAL];
