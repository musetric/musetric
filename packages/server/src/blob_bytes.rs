use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
};

use musetric_db::{BoxedError, MasterType, blob_path};
use uuid::Uuid;

use crate::serve::EmbeddedServer;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ByteSpan {
    pub from: u64,
    pub to: Option<u64>,
}

pub struct ProjectLabel {
    pub name: String,
    pub preview: Option<Vec<u8>>,
}

impl EmbeddedServer {
    pub fn project_label(&self, project_id: i64) -> Result<ProjectLabel, BoxedError> {
        let database = &self.storage.database;
        let project = database
            .project(project_id)?
            .ok_or_else(|| format!("Project with id {project_id} not found"))?;
        let preview = project
            .preview_id
            .map(|preview_id| database.preview(preview_id))
            .transpose()?
            .flatten()
            .map(|found| self.blob_bytes(&found.blob_id, ByteSpan { from: 0, to: None }))
            .transpose()?;
        Ok(ProjectLabel {
            name: project.name,
            preview,
        })
    }

    pub fn master_bytes(
        &self,
        project_id: i64,
        master: MasterType,
        span: ByteSpan,
    ) -> Result<Vec<u8>, BoxedError> {
        let blob = self
            .storage
            .database
            .master_blob(project_id, master)?
            .ok_or_else(|| {
                format!(
                    "Audio master for project {project_id} and type {} not found",
                    master.name()
                )
            })?;
        self.blob_bytes(&blob, span)
    }

    pub fn blob_bytes(&self, blob_id: &str, span: ByteSpan) -> Result<Vec<u8>, BoxedError> {
        let parsed = Uuid::try_parse(blob_id)?;
        if parsed.hyphenated().to_string() != blob_id {
            return Err(format!("{blob_id} is not the id of a blob").into());
        }
        let ByteSpan { from, to } = span;
        let mut file = File::open(blob_path(&self.storage.blobs_path, blob_id))?;
        file.seek(SeekFrom::Start(from))?;
        let mut bytes = Vec::new();
        match to {
            Some(end) => {
                file.take(end.saturating_sub(from))
                    .read_to_end(&mut bytes)?;
            }
            None => {
                file.read_to_end(&mut bytes)?;
            }
        }
        Ok(bytes)
    }
}
