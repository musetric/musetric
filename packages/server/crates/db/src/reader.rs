use std::{collections::HashMap, path::Path, sync::Mutex};

use rusqlite::Connection;

use crate::{
    analysis::{
        Analysis, StemLoudness, read_all_stem_loudness, read_analysis_blob, read_stem_loudness,
    },
    audio::{MasterType, read_master_blob, read_wave_blob},
    blob::read_referenced_blob_ids,
    database::{OpenOptions, open_database},
    failure::BoxedError,
    preview::{Preview, read_preview},
    processing::{
        PendingJob, ProcessingStep, StepCheckpoint, StepState, read_all_states, read_checkpoint,
        read_pending, read_states,
    },
    project::{
        ProjectItem, read_processing_paused, read_project, read_project_ids, read_project_name,
        read_project_paused, read_projects,
    },
    recording::{
        Recording, RecordingPiece, RecordingRun, read_recording, read_recording_pieces,
        read_recording_runs, read_recordings, read_speaker_path, read_take_owner,
        read_uncleaned_recordings,
    },
};

pub struct Reader {
    connection: Mutex<Connection>,
}

pub struct ProjectOverview {
    pub projects: Vec<ProjectItem>,
    pub loudness: HashMap<i64, Vec<StemLoudness>>,
    pub states: HashMap<i64, Vec<StepState>>,
}

impl Reader {
    pub fn open(database_path: &Path) -> Result<Self, BoxedError> {
        let connection = open_database(
            database_path,
            &OpenOptions {
                foreign_keys: false,
            },
        )?;
        Ok(Self {
            connection: Mutex::new(connection),
        })
    }

    pub fn analysis_blob(
        &self,
        analysis: Analysis,
        project_id: i64,
    ) -> Result<Option<String>, BoxedError> {
        self.read(|connection| read_analysis_blob(connection, analysis, project_id))
    }

    pub fn project_name(&self, project_id: i64) -> Result<Option<String>, BoxedError> {
        self.read(|connection| read_project_name(connection, project_id))
    }

    pub fn project(&self, project_id: i64) -> Result<Option<ProjectItem>, BoxedError> {
        self.read(|connection| read_project(connection, project_id))
    }

    pub fn project_overview(&self) -> Result<ProjectOverview, BoxedError> {
        self.read(|connection| {
            Ok(ProjectOverview {
                projects: read_projects(connection)?,
                loudness: read_all_stem_loudness(connection)?,
                states: read_all_states(connection)?,
            })
        })
    }

    pub fn projects(&self) -> Result<Vec<ProjectItem>, BoxedError> {
        self.read(read_projects)
    }

    pub fn project_ids(&self) -> Result<Vec<i64>, BoxedError> {
        self.read(read_project_ids)
    }

    pub fn stem_loudness(&self, project_id: i64) -> Result<Vec<StemLoudness>, BoxedError> {
        self.read(|connection| read_stem_loudness(connection, project_id))
    }

    pub fn step_states(&self, project_id: i64) -> Result<Vec<StepState>, BoxedError> {
        self.read(|connection| read_states(connection, project_id))
    }

    pub fn pending_job(&self, step: ProcessingStep) -> Result<Option<PendingJob>, BoxedError> {
        self.read(|connection| read_pending(connection, step))
    }

    pub fn processing_paused(&self) -> Result<bool, BoxedError> {
        self.read(read_processing_paused)
    }

    pub fn project_paused(&self, project_id: i64) -> Result<bool, BoxedError> {
        self.read(|connection| read_project_paused(connection, project_id))
    }

    pub fn step_checkpoint(
        &self,
        project_id: i64,
        step: ProcessingStep,
    ) -> Result<Option<StepCheckpoint>, BoxedError> {
        self.read(move |connection| read_checkpoint(connection, project_id, step))
    }

    pub fn master_blob(
        &self,
        project_id: i64,
        master: MasterType,
    ) -> Result<Option<String>, BoxedError> {
        self.read(|connection| read_master_blob(connection, project_id, master))
    }

    pub fn wave_blob(
        &self,
        project_id: i64,
        master: MasterType,
    ) -> Result<Option<String>, BoxedError> {
        self.read(|connection| read_wave_blob(connection, project_id, master))
    }

    pub fn recording(&self, recording_id: i64) -> Result<Option<Recording>, BoxedError> {
        self.read(|connection| read_recording(connection, recording_id))
    }

    pub fn recordings(&self, project_id: i64) -> Result<Vec<Recording>, BoxedError> {
        self.read(|connection| read_recordings(connection, project_id))
    }

    pub fn recording_pieces(&self, recording_id: i64) -> Result<Vec<RecordingPiece>, BoxedError> {
        self.read(|connection| read_recording_pieces(connection, recording_id))
    }

    pub fn recording_runs(&self, recording_id: i64) -> Result<Vec<RecordingRun>, BoxedError> {
        self.read(|connection| read_recording_runs(connection, recording_id))
    }

    pub fn take_owner(&self, take_id: &str) -> Result<Option<i64>, BoxedError> {
        self.read(|connection| read_take_owner(connection, take_id))
    }

    pub fn speaker_path(&self, recording_id: i64) -> Result<Option<String>, BoxedError> {
        self.read(|connection| read_speaker_path(connection, recording_id))
    }

    pub fn preview(&self, preview_id: i64) -> Result<Option<Preview>, BoxedError> {
        self.read(|connection| read_preview(connection, preview_id))
    }

    pub fn uncleaned_recordings(&self) -> Result<Vec<(i64, i64)>, BoxedError> {
        self.read(read_uncleaned_recordings)
    }

    pub fn referenced_blob_ids(&self) -> Result<Vec<String>, BoxedError> {
        self.read(read_referenced_blob_ids)
    }

    fn read<Value>(
        &self,
        query: impl FnOnce(&Connection) -> Result<Value, rusqlite::Error>,
    ) -> Result<Value, BoxedError> {
        let connection = self
            .connection
            .lock()
            .map_err(|_| "the database connection is no longer usable")?;
        Ok(query(&connection)?)
    }
}
