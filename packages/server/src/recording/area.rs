use std::{
    collections::{HashMap, HashSet},
    error::Error,
    fmt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use musetric_db::{BoxedError, is_disk_full};
use tokio::fs::{create_dir_all, read_dir, remove_dir, remove_file, try_exists};
use uuid::Uuid;

use crate::{blobs::recording_area, storage::Storage};

pub(super) const MANIFEST: &str = "take.json";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StorageFault {
    DiskFull,
    Failed,
    Damaged,
}

impl StorageFault {
    pub(crate) fn of(error: &BoxedError) -> Self {
        if let Some(earlier) = error.downcast_ref::<EarlierTake>() {
            earlier.0
        } else if is_disk_full(error.as_ref()) {
            Self::DiskFull
        } else {
            Self::Failed
        }
    }

    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::DiskFull => "diskFull",
            Self::Failed => "failed",
            Self::Damaged => "damaged",
        }
    }
}

#[derive(Debug)]
pub(crate) struct EarlierTake(pub(crate) StorageFault);

impl fmt::Display for EarlierTake {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an earlier take of its recording is not saved yet")
    }
}

impl Error for EarlierTake {}

#[derive(Default)]
struct Known {
    held: HashSet<PathBuf>,
    faults: HashMap<PathBuf, StorageFault>,
}

#[derive(Default)]
pub(crate) struct TakeAreas(Mutex<Known>);

impl TakeAreas {
    fn lock(&self) -> MutexGuard<'_, Known> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn fault(&self, area: &Path) -> StorageFault {
        self.lock()
            .faults
            .get(area)
            .copied()
            .unwrap_or(StorageFault::Failed)
    }

    pub(super) fn leave(&self, area: &Path, error: &BoxedError) {
        log::warn!("the take in {} is not saved yet: {error}", area.display());
        self.lock()
            .faults
            .insert(area.to_owned(), StorageFault::of(error));
    }

    pub(super) async fn remove(&self, area: &Path) {
        let _ = remove_file(area.join(MANIFEST)).await;
        keep_files(area, &[]).await;
        let _ = remove_dir(area).await;
        if let Some(takes) = area.parent() {
            let _ = remove_dir(takes).await;
        }
        self.lock().faults.remove(area);
    }
}

pub(crate) struct TakeArea {
    path: PathBuf,
    storage: Arc<Storage>,
}

impl TakeArea {
    pub(crate) async fn open(
        storage: &Arc<Storage>,
        (project_id, recording_id): (i64, i64),
    ) -> Result<Self, BoxedError> {
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
        let areas = take_areas(storage, project_id).await;
        let millis = areas
            .iter()
            .filter_map(|area| sung_at(area))
            .fold(now, |millis, sung| millis.max(sung + 1));
        let path = recording_area(&storage.work_path, project_id)
            .join(format!("{millis:013}-{recording_id}-{}", Uuid::new_v4()));
        storage.takes.lock().held.insert(path.clone());
        let area = Self {
            path,
            storage: Arc::clone(storage),
        };
        create_dir_all(&area.path).await?;
        Ok(area)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) async fn close(self) {
        self.storage.takes.remove(&self.path).await;
    }

    pub(crate) fn leave(self, error: &BoxedError) {
        self.storage.takes.leave(&self.path, error);
    }
}

impl Drop for TakeArea {
    fn drop(&mut self) {
        self.storage.takes.lock().held.remove(&self.path);
    }
}

fn sung_at(area: &Path) -> Option<u128> {
    let name = area.file_name()?.to_str()?;
    name.split('-').next()?.parse().ok()
}

pub(super) fn recording_of(area: &Path) -> Option<i64> {
    let name = area.file_name()?.to_str()?;
    name.split('-').nth(1)?.parse().ok()
}

pub(super) async fn take_areas(storage: &Storage, project_id: i64) -> Vec<PathBuf> {
    let takes = recording_area(&storage.work_path, project_id);
    let Ok(mut entries) = read_dir(&takes).await else {
        return Vec::new();
    };
    let mut areas = Vec::new();
    if !matches!(try_exists(takes.join(MANIFEST)).await, Ok(false)) {
        areas.push(takes);
    }
    while let Ok(Some(entry)) = entries.next_entry().await {
        let area = entry.path();
        if recording_of(&area).is_some() {
            areas.push(area);
        }
    }
    areas.sort();
    areas
}

pub(super) async fn left_areas(storage: &Storage, project_id: i64) -> Vec<PathBuf> {
    let mut areas = take_areas(storage, project_id).await;
    let known = storage.takes.lock();
    areas.retain(|area| !known.held.contains(area));
    areas
}

pub(super) async fn keep_files(area: &Path, kept: &[&str]) {
    let Ok(mut entries) = read_dir(area).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let file = entry.file_name();
        let is_kept = file.to_str().is_some_and(|name| kept.contains(&name));
        if !is_kept {
            let _ = remove_file(entry.path()).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{
        io,
        sync::Arc,
        time::{SystemTime, UNIX_EPOCH},
    };

    use musetric_db::BoxedError;
    use serde_json::json;
    use tokio::fs::{create_dir_all, write};

    use super::{MANIFEST, StorageFault, TakeArea, take_areas};
    use crate::{
        blobs::recording_area, recording::read_recordings, storage::Storage,
        test_workspace::Workspace,
    };

    async fn leave_take(storage: &Arc<Storage>, kind: io::ErrorKind) {
        let area = TakeArea::open(storage, (1, 1))
            .await
            .expect("the take should have a folder");
        let listed = json!({
            "takeId": "take",
            "recordingId": 1,
            "sampleRate": 48000,
            "tempo": 1.0,
            "transpose": 0,
            "octave": 0,
            "runs": [],
            "published": [],
        });
        write(area.path().join(MANIFEST), listed.to_string())
            .await
            .expect("the take should be listed");
        let error: BoxedError = io::Error::from(kind).into();
        area.leave(&error);
    }

    #[tokio::test]
    async fn names_the_fault_of_every_take_that_is_not_saved() {
        let workspace = Workspace::new();
        workspace.seed(
            "INSERT INTO Project (id, name, sampleRate, frameCount)
             VALUES (1, 'Fixture project', 48000, 480000);
             INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'Recording 1', 1);",
        );
        let storage = workspace.create_storage();
        leave_take(&storage, io::ErrorKind::StorageFull).await;
        leave_take(&storage, io::ErrorKind::PermissionDenied).await;

        let recordings = read_recordings(&storage, 1)
            .await
            .expect("the recordings should be readable");

        assert_eq!(
            recordings[0].unsaved,
            [StorageFault::DiskFull, StorageFault::Failed]
        );
    }

    #[tokio::test]
    async fn puts_a_new_take_after_those_that_wait_when_the_clock_went_back() {
        let workspace = Workspace::new();
        let storage = workspace.create_storage();
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock should be after 1970");
        let later = now.as_millis() + 3_600_000;
        let left = recording_area(&storage.work_path, 1).join(format!("{later}-1-take"));
        create_dir_all(&left)
            .await
            .expect("the folder should be created");

        let first = TakeArea::open(&storage, (1, 1)).await;
        let second = TakeArea::open(&storage, (1, 1)).await;

        let opened = [first, second].map(|opening| {
            let area = opening.expect("the take should have a folder");
            area.path().to_owned()
        });
        assert_eq!(take_areas(&storage, 1).await[1..], opened);
    }
}
