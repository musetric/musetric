use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

use musetric_db::{BoxedError, MasterType, ProcessingStep, Reader, StepStatus, blob_path};
use musetric_dsp::loudness::{Loudness, LoudnessMeter};
use musetric_media::{PcmChunks, PcmRequest, PcmSource};
use tokio::{
    fs::{try_exists, write},
    task::spawn_blocking,
};

use crate::{
    analysis::gains::plain_loudness,
    storage::{Storage, read_database, write_database},
};

#[cfg(test)]
mod tests;

const MEASURED: &str = "stemsSum";
const STEMS: [MasterType; 3] = [
    MasterType::Instrumental,
    MasterType::Lead,
    MasterType::Backing,
];

struct Separated {
    project_id: i64,
    sample_rate: u32,
    stems: Vec<PathBuf>,
}

pub(crate) fn spawn_stems_sum(storage: Arc<Storage>) {
    tokio::spawn(async move {
        if let Err(error) = measure_once(&storage).await {
            log::warn!("could not measure the source rows on the stems: {error}");
        }
    });
}

pub(crate) async fn measure_once(storage: &Arc<Storage>) -> Result<(), BoxedError> {
    let marker = storage.work_path.join(MEASURED);
    if try_exists(&marker).await? {
        return Ok(());
    }
    for project in read_separated(storage).await? {
        let project_id = project.project_id;
        if let Err(error) = measure_project(storage, project).await {
            log::warn!("could not measure the stems of project {project_id}: {error}");
        }
    }
    write(&marker, b"").await?;
    Ok(())
}

async fn measure_project(storage: &Arc<Storage>, project: Separated) -> Result<(), BoxedError> {
    let Separated {
        project_id,
        sample_rate,
        stems,
    } = project;
    let pcm = Arc::clone(&storage.pcm);
    let loudness = spawn_blocking(move || measure_sum(pcm.as_ref(), &stems, sample_rate)).await??;
    let row = plain_loudness(MasterType::Source, loudness);
    write_database(storage, move |writer| {
        writer.set_stem_loudness(project_id, &row)
    })
    .await
}

async fn read_separated(storage: &Arc<Storage>) -> Result<Vec<Separated>, BoxedError> {
    let blobs_path = storage.blobs_path.clone();
    read_database(storage, move |reader| {
        let mut separated = Vec::new();
        for project in reader.projects()? {
            let done = reader.step_states(project.id)?.iter().any(|state| {
                state.step == ProcessingStep::Separation && state.status == StepStatus::Done
            });
            if !done {
                continue;
            }
            let stems = stem_paths(reader, project.id, &blobs_path)?;
            if stems.len() == STEMS.len() {
                separated.push(Separated {
                    project_id: project.id,
                    sample_rate: u32::try_from(project.sample_rate)?,
                    stems,
                });
            }
        }
        Ok(separated)
    })
    .await
}

fn stem_paths(
    reader: &Reader,
    project_id: i64,
    blobs_path: &Path,
) -> Result<Vec<PathBuf>, BoxedError> {
    let mut stems = Vec::with_capacity(STEMS.len());
    for stem in STEMS {
        if let Some(blob_id) = reader.master_blob(project_id, stem)? {
            stems.push(blob_path(blobs_path, &blob_id));
        }
    }
    Ok(stems)
}

fn measure_sum(
    pcm: &dyn PcmSource,
    stems: &[PathBuf],
    sample_rate: u32,
) -> Result<Loudness, BoxedError> {
    let mut streams = stems
        .iter()
        .map(|from| {
            pcm.stream_pcm(PcmRequest { from, sample_rate })
                .map(Stream::new)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut meter = LoudnessMeter::create(sample_rate)?;
    let mut sum = Vec::new();
    while add_next(&mut streams, &mut sum)? {
        meter.push(&sum);
    }
    meter.finish()
}

fn add_next(streams: &mut [Stream], sum: &mut Vec<f32>) -> Result<bool, BoxedError> {
    for stream in streams.iter_mut() {
        stream.fill()?;
    }
    let open = streams.iter().filter(|stream| !stream.ended);
    let count = open
        .map(Stream::held)
        .min()
        .unwrap_or_else(|| streams.iter().map(Stream::held).max().unwrap_or(0));
    sum.clear();
    sum.resize(count, 0.0);
    for stream in streams.iter_mut() {
        stream.add_to(sum);
    }
    Ok(count > 0)
}

struct Stream {
    chunks: PcmChunks,
    samples: Vec<f32>,
    at: usize,
    ended: bool,
}

impl Stream {
    fn new(chunks: PcmChunks) -> Self {
        Self {
            chunks,
            samples: Vec::new(),
            at: 0,
            ended: false,
        }
    }

    fn held(&self) -> usize {
        self.samples.len() - self.at
    }

    fn fill(&mut self) -> Result<(), BoxedError> {
        while !self.ended && self.held() == 0 {
            match self.chunks.recv() {
                Ok(chunk) => {
                    self.samples = chunk?;
                    self.at = 0;
                }
                Err(_) => self.ended = true,
            }
        }
        Ok(())
    }

    fn add_to(&mut self, sum: &mut [f32]) {
        let taken = sum.len().min(self.held());
        let held = &self.samples[self.at..self.at + taken];
        for (total, sample) in sum.iter_mut().zip(held) {
            *total += sample;
        }
        self.at += taken;
    }
}
