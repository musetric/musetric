use std::{
    path::{Path, PathBuf},
    sync::{
        OnceLock,
        atomic::{AtomicI64, Ordering},
    },
};

use musetric_db::{BoxedError, RecordingTake, TakeChange};
use tokio::sync::Mutex;

use super::TakeStart;
use crate::recording::{TakeManifest, change_manifest, write_manifest};

pub(crate) struct RunningTake {
    pub(super) project_id: i64,
    start: TakeStart,
    octave: AtomicI64,
    moved_frames: i64,
    area: OnceLock<PathBuf>,
    changeable: Mutex<bool>,
}

impl RunningTake {
    pub(crate) fn create(project_id: i64, start: TakeStart) -> Self {
        Self {
            project_id,
            octave: AtomicI64::new(start.format.octave),
            moved_frames: 0,
            start,
            area: OnceLock::new(),
            changeable: Mutex::new(true),
        }
    }

    pub(super) fn moved_by(self, frames: i64) -> Self {
        Self {
            moved_frames: frames,
            ..self
        }
    }

    pub(super) fn id(&self) -> &str {
        &self.start.take_id
    }

    pub(super) const fn recording_id(&self) -> i64 {
        self.start.recording_id
    }

    pub(super) const fn owner(&self) -> (i64, i64) {
        (self.project_id, self.start.recording_id)
    }

    pub(super) fn start(&self) -> TakeStart {
        let mut start = self.start.clone();
        start.format.octave = self.octave.load(Ordering::SeqCst);
        start
    }

    pub(super) fn take(&self) -> RecordingTake {
        let start = self.start();
        RecordingTake {
            moved_frames: self.moved_frames,
            ..start.format.take(start.take_id)
        }
    }

    pub(super) async fn keep(
        &self,
        area: &Path,
        manifest: impl FnOnce() -> TakeManifest,
    ) -> Result<(), BoxedError> {
        let changeable = self.changeable.lock().await;
        self.area.get_or_init(|| area.to_owned());
        let kept = write_manifest(area, &manifest()).await;
        drop(changeable);
        kept
    }

    pub(super) async fn close(&self) {
        *self.changeable.lock().await = false;
    }

    pub(super) async fn change(
        &self,
        change: TakeChange,
    ) -> Result<Option<RecordingTake>, BoxedError> {
        let TakeChange {
            octave: Some(octave),
            gain_db: None,
            moved_frames: None,
        } = change
        else {
            return Ok(None);
        };
        let changeable = self.changeable.lock().await;
        if !*changeable {
            return Ok(None);
        }
        if let Some(area) = self.area.get() {
            change_manifest(area, self.id(), change).await?;
        }
        self.octave.store(octave, Ordering::SeqCst);
        drop(changeable);
        Ok(Some(self.take()))
    }
}
