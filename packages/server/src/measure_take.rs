use std::{
    collections::HashSet,
    sync::{
        Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
};

use musetric_db::RecordingOutcome;
use serde::Serialize;
use tokio::sync::Notify;

use crate::{
    realtime::{announce_recordings, begin_edit},
    recording::remove_left_takes,
    serve::EmbeddedServer,
    storage::{Storage, read_database, write_database},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotPiece {
    pub(crate) first_frame: i64,
    pub(crate) frame_count: i64,
    pub(crate) tempo: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SnapshotHeader {
    pub(crate) sample_rate: i64,
    pub(crate) pieces: Vec<SnapshotPiece>,
}

pub(crate) struct Snapshot {
    pub(crate) header: SnapshotHeader,
    pub(crate) pcm: Vec<u8>,
}

#[derive(Clone, Copy)]
pub(crate) enum SnapshotFailure {
    Limit,
    Ambiguous,
    Unavailable,
}

impl SnapshotFailure {
    const fn message(self) -> &'static str {
        match self {
            Self::Limit => "MEASURE_FRESH_LIMIT",
            Self::Ambiguous => "MEASURE_FRESH_AMBIGUOUS",
            Self::Unavailable => "The measure take is not available",
        }
    }
}

enum Phase {
    Creating,
    Awaiting,
    Armed(String),
    Started(String),
    Ready {
        snapshot: Snapshot,
        expires: std::time::Instant,
    },
    Used,
    Failed(SnapshotFailure),
    Cancelled,
    Cleaning,
    Retained,
}

struct Owner {
    nonce: uuid::Uuid,
    generation: u64,
    expires: std::time::Instant,
    project: i64,
    original: Option<i64>,
    recording: Option<i64>,
    cancelled: bool,
    protected: bool,
    phase: Phase,
}

enum Cleanup {
    None,
    Foreign,
    Retained,
    Waiting,
    Owned {
        project: i64,
        original: i64,
        recording: i64,
        generation: u64,
    },
}

#[derive(Clone, Copy)]
struct Binding {
    project: i64,
    recording: i64,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct MeasureTake {
    state: Mutex<Option<Owner>>,
    removed: Mutex<HashSet<(i64, i64)>>,
    generation: AtomicU64,
    pub(crate) changed: Notify,
}

impl MeasureTake {
    fn lock(&self) -> MutexGuard<'_, Option<Owner>> {
        self.state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn reserve(&self, project: i64, nonce: uuid::Uuid) -> Result<u64, &'static str> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "The measure take is not available")?;
        if self
            .removed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .len()
            >= 4096
        {
            return Err("The measure take is not available");
        }
        if state
            .as_ref()
            .is_some_and(|owner| !matches!(owner.phase, Phase::Retained))
        {
            return Err("A measure take is already active");
        }
        let generation = self.generation.fetch_add(1, Ordering::Relaxed);
        *state = Some(Owner {
            nonce,
            generation,
            expires: std::time::Instant::now() + std::time::Duration::from_secs(120),
            project,
            original: None,
            recording: None,
            cancelled: false,
            protected: false,
            phase: Phase::Creating,
        });
        Ok(generation)
    }

    pub(crate) fn created(
        &self,
        (project, nonce, generation): (i64, uuid::Uuid, u64),
        (original, recording): (i64, i64),
    ) -> bool {
        let mut state = self.lock();
        let Some(owner) = state.as_mut().filter(|owner| {
            owner.project == project && owner.nonce == nonce && owner.generation == generation
        }) else {
            return false;
        };
        if !matches!(owner.phase, Phase::Creating) {
            return false;
        }
        owner.original = Some(original);
        owner.recording = Some(recording);
        owner.phase = if owner.cancelled {
            Phase::Cancelled
        } else {
            Phase::Awaiting
        };
        self.changed.notify_waiters();
        !owner.cancelled
    }

    pub(crate) fn create_failed(&self, project: i64, nonce: uuid::Uuid, generation: u64) {
        let mut state = self.lock();
        if state.as_ref().is_some_and(|owner| {
            owner.project == project
                && owner.nonce == nonce
                && owner.generation == generation
                && matches!(owner.phase, Phase::Creating)
        }) {
            *state = None;
        }
        self.changed.notify_waiters();
    }

    pub(crate) fn started(&self, project: i64, recording: i64, take_id: &str) {
        let mut state = self.lock();
        let Some(owner) = state.as_mut().filter(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && !matches!(owner.phase, Phase::Retained)
        }) else {
            return;
        };
        if matches!(&owner.phase, Phase::Armed(expected) if expected == take_id) && !owner.cancelled
        {
            owner.phase = Phase::Started(take_id.to_owned());
        } else {
            owner.protected = true;
            owner.cancelled = true;
            if !matches!(owner.phase, Phase::Cleaning) {
                owner.phase = Phase::Failed(SnapshotFailure::Unavailable);
            }
        }
    }

    fn binding(&self, nonce: uuid::Uuid) -> Result<Binding, &'static str> {
        let state = self
            .state
            .try_lock()
            .map_err(|_| "The measure take is not available")?;
        let owner = state.as_ref().ok_or("The measure take is not available")?;
        if owner.nonce != nonce || owner.cancelled || !matches!(owner.phase, Phase::Awaiting) {
            return Err("The measure take is not available");
        }
        Ok(Binding {
            project: owner.project,
            recording: owner.recording.ok_or("The measure take is not available")?,
            generation: owner.generation,
        })
    }

    fn finish_binding(
        &self,
        (nonce, take_id): (uuid::Uuid, uuid::Uuid),
        binding: Binding,
        active: bool,
    ) -> Result<(), &'static str> {
        let mut state = self
            .state
            .try_lock()
            .map_err(|_| "The measure take is not available")?;
        let owner = state.as_mut().ok_or("The measure take is not available")?;
        if !active
            || owner.nonce != nonce
            || owner.generation != binding.generation
            || owner.project != binding.project
            || owner.recording != Some(binding.recording)
            || owner.cancelled
            || !matches!(owner.phase, Phase::Awaiting)
        {
            return Err("The measure take is not available");
        }
        owner.phase = Phase::Armed(take_id.hyphenated().to_string());
        Ok(())
    }

    #[cfg(test)]
    fn bind(
        &self,
        database: &musetric_db::Reader,
        nonce: uuid::Uuid,
        take_id: uuid::Uuid,
    ) -> Result<(), &'static str> {
        let binding = self.binding(nonce)?;
        let active = database
            .recording(binding.recording)
            .map_err(|_| "The measure take is not available")?
            .is_some_and(|found| found.project_id == binding.project && found.active);
        self.finish_binding((nonce, take_id), binding, active)
    }

    fn permits_start_in(
        state: &mut Option<Owner>,
        project: i64,
        recording: i64,
        take_id: &str,
    ) -> bool {
        let Some(owner) = state.as_mut() else {
            return true;
        };
        if matches!(owner.phase, Phase::Retained) {
            return true;
        }
        if matches!(&owner.phase, Phase::Armed(expected) | Phase::Started(expected) if expected == take_id)
        {
            return !owner.cancelled
                && matches!(owner.phase, Phase::Armed(_))
                && owner.project == project
                && owner.recording == Some(recording);
        }
        if owner.project == project && owner.recording == Some(recording) {
            owner.protected = true;
            owner.cancelled = true;
            if !matches!(owner.phase, Phase::Cleaning) {
                owner.phase = Phase::Failed(SnapshotFailure::Unavailable);
            }
        }
        true
    }

    pub(crate) fn permits_start(&self, project: i64, recording: i64, take_id: &str) -> bool {
        Self::permits_start_in(&mut self.lock(), project, recording, take_id)
    }

    fn queue_start<Value>(
        &self,
        (project, recording): (i64, i64),
        take_id: &str,
        queue: impl FnOnce() -> Value,
    ) -> Result<Value, &'static str> {
        let mut state = match self.state.try_lock() {
            Ok(state) => state,
            Err(std::sync::TryLockError::Poisoned(_) | std::sync::TryLockError::WouldBlock) => {
                return Err("The recording is not available");
            }
        };
        let removed = self
            .removed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .contains(&(project, recording));
        let invalidated = state.as_ref().is_some_and(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && owner.cancelled
                && !owner.protected
        });
        if removed
            || invalidated
            || !Self::permits_start_in(&mut state, project, recording, take_id)
        {
            return Err("The recording is not available");
        }
        Ok(queue())
    }

    pub(crate) fn matches(&self, project: i64, recording: i64, take_id: &str) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        state.as_ref().is_some_and(|owner| {
            !owner.cancelled
                && owner.project == project
                && owner.recording == Some(recording)
                && matches!(&owner.phase, Phase::Started(expected) if expected == take_id)
        })
    }

    pub(crate) fn publish(
        &self,
        (project, recording): (i64, i64),
        take_id: &str,
        snapshot: Result<Snapshot, SnapshotFailure>,
    ) -> bool {
        let Ok(mut state) = self.state.lock() else {
            return false;
        };
        let Some(owner) = state.as_mut().filter(|owner| {
            !owner.cancelled
                && owner.project == project
                && owner.recording == Some(recording)
                && matches!(&owner.phase, Phase::Started(expected) if expected == take_id)
        }) else {
            return false;
        };
        owner.phase = snapshot.map_or_else(Phase::Failed, |ready| Phase::Ready {
            snapshot: ready,
            expires: owner.expires,
        });
        matches!(owner.phase, Phase::Ready { .. })
    }

    fn take(
        &self,
        database: &musetric_db::Reader,
        nonce: uuid::Uuid,
    ) -> Result<Snapshot, &'static str> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| "The measure take is not available")?;
        let owner = state.as_mut().ok_or("No measure take is active")?;
        if owner.nonce != nonce {
            return Err("The measure take is not available");
        }
        if owner.cancelled {
            return Err("The measure take was cancelled");
        }
        let recording = owner.recording.ok_or("The measure take is not available")?;
        let found = database
            .recording(recording)
            .map_err(|_| "The measure take is not available")?;
        if !found.is_some_and(|item| item.project_id == owner.project && item.active) {
            owner.phase = Phase::Failed(SnapshotFailure::Unavailable);
            return Err("The measure take is not available");
        }
        match std::mem::replace(&mut owner.phase, Phase::Used) {
            Phase::Ready {
                snapshot, expires, ..
            } if std::time::Instant::now() < expires => Ok(snapshot),
            Phase::Ready { .. } => Err("The measure take has expired"),
            Phase::Failed(failure) => Err(failure.message()),
            phase => {
                owner.phase = phase;
                Err("The measure take is not available")
            }
        }
    }

    fn begin_cleanup(&self, nonce: uuid::Uuid, generation: Option<u64>) -> Cleanup {
        let Ok(mut state) = self.state.lock() else {
            return Cleanup::Retained;
        };
        let Some(owner) = state.as_mut() else {
            return Cleanup::None;
        };
        if owner.nonce != nonce || generation.is_some_and(|expected| expected != owner.generation) {
            return Cleanup::Foreign;
        }
        if owner.protected || matches!(owner.phase, Phase::Retained) {
            owner.phase = Phase::Retained;
            return Cleanup::Retained;
        }
        owner.cancelled = true;
        if matches!(owner.phase, Phase::Creating | Phase::Cleaning) {
            return Cleanup::Waiting;
        }
        let (Some(original), Some(recording)) = (owner.original, owner.recording) else {
            *state = None;
            return Cleanup::None;
        };
        owner.phase = Phase::Cleaning;
        Cleanup::Owned {
            project: owner.project,
            original,
            recording,
            generation: owner.generation,
        }
    }

    fn cleanup_done(
        &self,
        (project, recording): (i64, i64),
        (nonce, generation): (uuid::Uuid, u64),
        done: bool,
    ) -> bool {
        let mut state = self.lock();
        let mut retained = false;
        if let Some(owner) = state.as_mut().filter(|owner| {
            owner.project == project
                && owner.nonce == nonce
                && owner.generation == generation
                && owner.recording == Some(recording)
                && matches!(owner.phase, Phase::Cleaning)
        }) {
            if owner.protected {
                retained = true;
                owner.phase = Phase::Retained;
            } else if done {
                *state = None;
            } else {
                owner.phase = Phase::Cancelled;
            }
        }
        self.changed.notify_waiters();
        retained
    }

    fn abandon_expired(&self, nonce: uuid::Uuid, generation: u64) {
        let mut state = self.lock();
        if state.as_ref().is_some_and(|owner| {
            owner.nonce == nonce
                && owner.generation == generation
                && std::time::Instant::now() >= owner.expires
        }) {
            if let Some(owner) = state.as_mut() {
                owner.cancelled = true;
                owner.phase = Phase::Retained;
            }
            self.changed.notify_waiters();
        }
    }

    pub(crate) fn invalidate_project(&self, project: i64) {
        let mut state = self.lock();
        if let Some(owner) = state
            .as_mut()
            .filter(|owner| owner.project == project && !matches!(owner.phase, Phase::Retained))
        {
            owner.cancelled = true;
            if !matches!(owner.phase, Phase::Creating | Phase::Cleaning) {
                owner.phase = Phase::Cancelled;
            }
            self.changed.notify_waiters();
        }
    }

    pub(crate) fn invalidate_recording(&self, project: i64, recording: i64) {
        let mut state = self.lock();
        if let Some(owner) = state.as_mut().filter(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && !matches!(owner.phase, Phase::Retained)
        }) {
            owner.cancelled = true;
            if !matches!(owner.phase, Phase::Cleaning) {
                owner.phase = Phase::Cancelled;
            }
            self.changed.notify_waiters();
        }
    }

    pub(crate) fn protect_recording(&self, project: i64, recording: i64) {
        let mut state = self.lock();
        if let Some(owner) = state.as_mut().filter(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && !matches!(owner.phase, Phase::Retained)
        }) {
            owner.protected = true;
            owner.cancelled = true;
            if !matches!(owner.phase, Phase::Cleaning) {
                owner.phase = Phase::Cancelled;
            }
        }
    }

    fn may_cleanup(
        &self,
        (project, recording): (i64, i64),
        (nonce, generation): (uuid::Uuid, u64),
    ) -> bool {
        let Ok(state) = self.state.lock() else {
            return false;
        };
        state.as_ref().is_some_and(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && owner.nonce == nonce
                && owner.generation == generation
                && !owner.protected
                && matches!(owner.phase, Phase::Cleaning)
        })
    }

    fn remove_owned(
        &self,
        writer: &musetric_db::Writer,
        (project, recording, original, restore): (i64, i64, i64, bool),
        (nonce, generation): (uuid::Uuid, u64),
    ) -> Result<Option<(bool, RecordingOutcome)>, musetric_db::BoxedError> {
        let Ok(state) = self.state.lock() else {
            return Ok(None);
        };
        let permitted = state.as_ref().is_some_and(|owner| {
            owner.project == project
                && owner.recording == Some(recording)
                && owner.nonce == nonce
                && owner.generation == generation
                && !owner.protected
                && matches!(owner.phase, Phase::Cleaning)
        });
        if !permitted {
            return Ok(None);
        }
        let restored = !restore
            || matches!(
                writer.activate_recording(project, original),
                Ok(RecordingOutcome::Done | RecordingOutcome::Missing)
            );
        let removed = writer.remove_recording(project, recording)?;
        if matches!(removed, RecordingOutcome::Done | RecordingOutcome::Missing) {
            self.removed
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .insert((project, recording));
        }
        Ok(Some((restored, removed)))
    }
}

impl EmbeddedServer {
    pub fn measure_start_take(
        &self,
        project: i64,
        start: crate::realtime::TakeStart,
    ) -> Result<crate::realtime::HostedTake, &'static str> {
        let take_id = start.take_id.clone();
        self.storage
            .measure
            .queue_start((project, start.recording_id), &take_id, || {
                self.start_take(project, start)
            })
    }

    pub async fn measure_create(&self, project: i64, nonce: &str) -> Result<i64, &'static str> {
        let token = parse_nonce(nonce)?;
        let generation = self.storage.measure.reserve(project, token)?;
        let storage = self.storage.clone();
        let rooms = self.rooms.clone();
        let expiring_storage = storage.clone();
        let expiring_rooms = rooms.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(120)).await;
            let _ = cancel(&expiring_storage, &expiring_rooms, token, Some(generation)).await;
            expiring_storage.measure.abandon_expired(token, generation);
        });
        tokio::spawn(async move {
            let created = create(&storage, &rooms, (project, token, generation)).await;
            if created.is_err() {
                storage.measure.create_failed(project, token, generation);
            }
            created
        })
        .await
        .map_err(|_| "The measure recording could not be created")?
    }

    pub fn measure_fresh(&self, nonce: &str) -> Result<Vec<u8>, &'static str> {
        let snapshot = self
            .storage
            .measure
            .take(&self.storage.database, parse_nonce(nonce)?)?;
        let header =
            serde_json::to_vec(&snapshot.header).map_err(|_| "The measure snapshot is invalid")?;
        let length = u32::try_from(header.len()).map_err(|_| "The measure snapshot is invalid")?;
        let mut bytes = Vec::with_capacity(4 + header.len() + snapshot.pcm.len());
        bytes.extend_from_slice(&length.to_le_bytes());
        bytes.extend_from_slice(&header);
        bytes.extend_from_slice(&snapshot.pcm);
        Ok(bytes)
    }

    pub async fn measure_bind(&self, nonce: &str, take_id: &str) -> Result<(), &'static str> {
        bind(&self.storage, parse_nonce(nonce)?, parse_nonce(take_id)?).await
    }

    pub async fn measure_cancel(&self, nonce: &str) -> Result<(), &'static str> {
        cancel(&self.storage, &self.rooms, parse_nonce(nonce)?, None).await
    }
}

async fn bind(
    storage: &std::sync::Arc<Storage>,
    nonce: uuid::Uuid,
    take_id: uuid::Uuid,
) -> Result<(), &'static str> {
    bind_with(
        storage,
        (nonce, take_id),
        std::time::Duration::from_millis(500),
        |binding| async move {
            read_database(storage, move |database| {
                database.recording(binding.recording)
            })
            .await
            .map(|found| {
                found.is_some_and(|item| item.project_id == binding.project && item.active)
            })
            .map_err(|_| ())
        },
    )
    .await
}

async fn bind_with<F, Fut>(
    storage: &std::sync::Arc<Storage>,
    (nonce, take_id): (uuid::Uuid, uuid::Uuid),
    limit: std::time::Duration,
    query: F,
) -> Result<(), &'static str>
where
    F: FnOnce(Binding) -> Fut,
    Fut: std::future::Future<Output = Result<bool, ()>>,
{
    let binding = storage.measure.binding(nonce)?;
    let active = tokio::time::timeout(limit, query(binding))
        .await
        .map_err(|_| "The measure take is not available")?
        .map_err(|()| "The measure take is not available")?;
    storage
        .measure
        .finish_binding((nonce, take_id), binding, active)
}

async fn create(
    storage: &std::sync::Arc<Storage>,
    rooms: &std::sync::Arc<crate::realtime::Rooms>,
    (project, nonce, generation): (i64, uuid::Uuid, u64),
) -> Result<i64, &'static str> {
    let Some(editor) = begin_edit(rooms, storage, project).await else {
        return Err("The measure recording could not be created");
    };
    let original = read_database(storage, move |database| database.recordings(project))
        .await
        .ok()
        .and_then(|recordings| recordings.into_iter().find(|recording| recording.active))
        .map(|recording| recording.id);
    let created = if original.is_some() {
        write_database(storage, move |writer| writer.create_recording(project))
            .await
            .ok()
            .flatten()
    } else {
        None
    };
    let accepted = match (original, created) {
        (Some(previous), Some(recording)) => storage
            .measure
            .created((project, nonce, generation), (previous, recording)),
        _ => false,
    };
    rooms.end_session(project, editor);
    if created.is_some() {
        announce_recordings(rooms, storage, project).await;
    }
    if !accepted {
        if created.is_some() {
            let _ = cancel(storage, rooms, nonce, Some(generation)).await;
        }
        return Err("The measure recording could not be created");
    }
    created.ok_or("The measure recording could not be created")
}

async fn cancel(
    storage: &std::sync::Arc<Storage>,
    rooms: &std::sync::Arc<crate::realtime::Rooms>,
    nonce: uuid::Uuid,
    generation: Option<u64>,
) -> Result<(), &'static str> {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        match storage.measure.begin_cleanup(nonce, generation) {
            Cleanup::None => return Ok(()),
            Cleanup::Foreign => return Err("The measure take is not available"),
            Cleanup::Retained => return Err("The measure recording was retained"),
            Cleanup::Waiting => {
                if tokio::time::Instant::now() >= deadline {
                    return Err("The measure cleanup is pending");
                }
                let _ = tokio::time::timeout(
                    std::time::Duration::from_millis(50),
                    storage.measure.changed.notified(),
                )
                .await;
            }
            Cleanup::Owned {
                project,
                original,
                recording,
                generation: owned_generation,
            } => {
                let done = cleanup_recording(
                    storage,
                    rooms,
                    (project, original, recording),
                    (nonce, owned_generation),
                )
                .await;
                let retained = storage.measure.cleanup_done(
                    (project, recording),
                    (nonce, owned_generation),
                    done,
                );
                return if retained {
                    Err("The measure recording was retained")
                } else if done {
                    Ok(())
                } else {
                    Err("The measure cleanup is pending")
                };
            }
        }
    }
}

fn parse_nonce(nonce: &str) -> Result<uuid::Uuid, &'static str> {
    let parsed = uuid::Uuid::parse_str(nonce).map_err(|_| "The measure request is invalid")?;
    if parsed.get_version_num() != 4 || parsed.hyphenated().to_string() != nonce {
        return Err("The measure request is invalid");
    }
    Ok(parsed)
}

async fn cleanup_recording(
    storage: &std::sync::Arc<Storage>,
    rooms: &std::sync::Arc<crate::realtime::Rooms>,
    (project, original, recording): (i64, i64, i64),
    (nonce, generation): (uuid::Uuid, u64),
) -> bool {
    let Some(editor) = begin_edit(rooms, storage, project).await else {
        return false;
    };
    if !storage
        .measure
        .may_cleanup((project, recording), (nonce, generation))
    {
        rooms.end_session(project, editor);
        return false;
    }
    let current = read_database(storage, move |database| database.recording(recording)).await;
    let restore = match current {
        Ok(Some(item)) => item.project_id == project && item.active,
        Ok(None) => false,
        Err(_) => {
            rooms.end_session(project, editor);
            return false;
        }
    };
    let owned_storage = storage.clone();
    let removed = write_database(storage, move |writer| {
        owned_storage.measure.remove_owned(
            writer,
            (project, recording, original, restore),
            (nonce, generation),
        )
    })
    .await;
    rooms.end_session(project, editor);
    if matches!(
        removed,
        Ok(Some((
            _,
            RecordingOutcome::Done | RecordingOutcome::Missing
        )))
    ) {
        remove_left_takes(storage, (project, recording)).await;
    }
    announce_recordings(rooms, storage, project).await;
    matches!(
        removed,
        Ok(Some((
            true,
            RecordingOutcome::Done | RecordingOutcome::Missing
        )))
    )
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use crate::{realtime::Rooms, test_workspace::Workspace};

    use super::{
        Cleanup, Phase, Snapshot, SnapshotHeader, SnapshotPiece, bind_with, cancel, create,
    };

    fn fixture() -> (Workspace, Arc<crate::storage::Storage>, Arc<Rooms>) {
        let workspace = Workspace::new();
        workspace.seed("INSERT INTO Project (id, name, sampleRate, frameCount) VALUES (1, 'test', 48000, 480000); INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'original', 1);");
        let storage = workspace.create_storage();
        (workspace, storage, Arc::new(Rooms::create()))
    }

    fn sample() -> Snapshot {
        Snapshot {
            header: SnapshotHeader {
                sample_rate: 48_000,
                pieces: vec![SnapshotPiece {
                    first_frame: 10,
                    frame_count: 2,
                    tempo: 1.0,
                }],
            },
            pcm: vec![0, 0, 1, 0],
        }
    }

    fn protect_user_change(storage: &crate::storage::Storage, recording: i64, edit: bool) {
        if edit {
            storage.measure.protect_recording(1, recording);
        } else {
            storage
                .measure
                .started(1, recording, &uuid::Uuid::new_v4().to_string());
        }
    }

    fn bind_when_requested(storage: &crate::storage::Storage, nonce: uuid::Uuid, bound: bool) {
        if bound {
            storage
                .measure
                .bind(&storage.database, nonce, uuid::Uuid::new_v4())
                .unwrap();
        }
    }

    async fn delayed_answer(
        started: tokio::sync::oneshot::Sender<()>,
        waiting: tokio::sync::oneshot::Receiver<()>,
    ) -> Result<bool, ()> {
        let _ = started.send(());
        waiting.await.map_err(|_| ())?;
        Ok(true)
    }

    async fn wait_for_saved(take: &crate::realtime::HostedTake) {
        use crate::realtime::{TakeKept, TakeState};

        loop {
            match take.state() {
                TakeState::Ended(end) if end.kept == TakeKept::Recording => break,
                TakeState::Ended(_) | TakeState::Refused(_) => panic!("take was not saved"),
                _ => tokio::time::sleep(std::time::Duration::from_millis(10)).await,
            }
        }
    }

    #[tokio::test]
    async fn only_the_owner_can_bind_read_once_and_remove_the_created_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let stranger = uuid::Uuid::new_v4();
        let take_id = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        assert!(
            storage
                .measure
                .bind(&storage.database, stranger, take_id)
                .is_err()
        );
        assert!(matches!(
            storage.measure.begin_cleanup(stranger, None),
            Cleanup::Foreign
        ));
        assert!(storage.database.recording(recording).unwrap().is_some());
        storage
            .measure
            .bind(&storage.database, nonce, take_id)
            .unwrap();
        assert!(
            storage
                .measure
                .bind(&storage.database, nonce, take_id)
                .is_err()
        );
        storage.measure.started(1, recording, &take_id.to_string());
        assert!(
            storage
                .measure
                .publish((1, recording), &take_id.to_string(), Ok(sample()))
        );
        assert!(storage.measure.take(&storage.database, stranger).is_err());
        assert_eq!(
            storage.measure.take(&storage.database, nonce).unwrap().pcm,
            [0, 0, 1, 0]
        );
        assert!(storage.measure.take(&storage.database, nonce).is_err());
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(storage.database.recording(recording).unwrap().is_none());
        assert!(storage.database.recording(1).unwrap().unwrap().active);
        cancel(&storage, &rooms, nonce, None).await.unwrap();
    }

    #[tokio::test]
    async fn an_unbound_user_take_or_edit_is_never_deleted() {
        for edit in [false, true] {
            let (_workspace, storage, rooms) = fixture();
            let nonce = uuid::Uuid::new_v4();
            let generation = storage.measure.reserve(1, nonce).unwrap();
            let recording = create(&storage, &rooms, (1, nonce, generation))
                .await
                .unwrap();
            protect_user_change(&storage, recording, edit);
            assert!(cancel(&storage, &rooms, nonce, None).await.is_err());
            assert!(storage.database.recording(recording).unwrap().is_some());
        }
    }

    #[tokio::test]
    async fn cleanup_does_not_override_a_new_active_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let other = storage.writer.create_recording(1).unwrap().unwrap();
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(storage.database.recording(recording).unwrap().is_none());
        assert!(storage.database.recording(other).unwrap().unwrap().active);
    }

    #[tokio::test]
    async fn a_measured_start_never_targets_a_different_active_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let take_id = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        storage
            .measure
            .bind(&storage.database, nonce, take_id)
            .unwrap();
        let other = storage.writer.create_recording(1).unwrap().unwrap();
        assert!(
            !storage
                .measure
                .permits_start(1, other, &take_id.to_string())
        );
        assert!(
            storage
                .measure
                .permits_start(1, other, &uuid::Uuid::new_v4().to_string())
        );
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(storage.database.recording(recording).unwrap().is_none());
        assert!(storage.database.recording(other).unwrap().unwrap().active);
    }

    #[tokio::test]
    async fn binding_fails_if_the_user_already_selected_a_different_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let other = storage.writer.create_recording(1).unwrap().unwrap();
        assert!(
            storage
                .measure
                .bind(&storage.database, nonce, uuid::Uuid::new_v4())
                .is_err()
        );
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(storage.database.recording(recording).unwrap().is_none());
        assert!(storage.database.recording(other).unwrap().unwrap().active);
    }

    #[tokio::test]
    async fn delayed_binding_times_out_without_arming_a_later_generation() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let take_id = uuid::Uuid::new_v4();
        let stale = storage.measure.binding(nonce).unwrap();
        let (answer, waiting) = tokio::sync::oneshot::channel::<()>();
        let result = bind_with(
            &storage,
            (nonce, take_id),
            std::time::Duration::from_millis(10),
            |_| async move {
                waiting.await.map_err(|_| ())?;
                Ok(true)
            },
        )
        .await;
        assert!(result.is_err());
        assert!(answer.send(()).is_err());
        assert!(matches!(
            storage.measure.lock().as_ref().unwrap().phase,
            Phase::Awaiting
        ));
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(storage.database.recording(recording).unwrap().is_none());
        let next = storage.measure.reserve(1, nonce).unwrap();
        assert_ne!(generation, next);
        let next_recording = create(&storage, &rooms, (1, nonce, next)).await.unwrap();
        assert!(
            storage
                .measure
                .finish_binding((nonce, take_id), stale, true)
                .is_err()
        );
        assert!(
            storage
                .database
                .recording(next_recording)
                .unwrap()
                .is_some()
        );
        cancel(&storage, &rooms, nonce, None).await.unwrap();
    }

    #[tokio::test]
    async fn cancelling_during_binding_prevents_a_late_arm() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let (started, reached) = tokio::sync::oneshot::channel();
        let (answer, waiting) = tokio::sync::oneshot::channel();
        let owned = storage.clone();
        let binding = tokio::spawn(async move {
            bind_with(
                &owned,
                (nonce, uuid::Uuid::new_v4()),
                std::time::Duration::from_secs(5),
                |_| delayed_answer(started, waiting),
            )
            .await
        });
        reached.await.unwrap();
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        answer.send(()).unwrap();
        assert!(binding.await.unwrap().is_err());
        assert!(storage.database.recording(recording).unwrap().is_none());
    }

    #[tokio::test]
    async fn user_recording_before_or_after_binding_is_preserved() {
        for bound in [false, true] {
            let (_workspace, storage, rooms) = fixture();
            let nonce = uuid::Uuid::new_v4();
            let generation = storage.measure.reserve(1, nonce).unwrap();
            let recording = create(&storage, &rooms, (1, nonce, generation))
                .await
                .unwrap();
            bind_when_requested(&storage, nonce, bound);
            assert!(
                storage
                    .measure
                    .permits_start(1, recording, &uuid::Uuid::new_v4().to_string())
            );
            assert!(cancel(&storage, &rooms, nonce, None).await.is_err());
            assert!(cancel(&storage, &rooms, nonce, None).await.is_err());
            assert!(storage.database.recording(recording).unwrap().is_some());
        }
    }

    #[tokio::test]
    async fn queued_user_take_and_cleanup_are_ordered_before_samples_are_accepted() {
        use crate::realtime::{HostedTake, TakeStart};
        use crate::recording::TakeFormat;

        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let editor = rooms.begin_edit(1).unwrap();
        let start = TakeStart {
            take_id: uuid::Uuid::new_v4().to_string(),
            recording_id: recording,
            format: TakeFormat {
                sample_rate: 48_000,
                frame_count: 480_000,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                song_reaches_microphone: false,
            },
        };
        let mut take = storage
            .measure
            .queue_start((1, recording), &start.take_id, || {
                HostedTake::start(
                    &tokio::runtime::Handle::current(),
                    (rooms.clone(), storage.clone()),
                    1,
                    start.clone(),
                )
            })
            .unwrap();
        take.write(100, 0, vec![0.25, -0.25, 0.5, -0.5]);
        take.finish();
        assert!(cancel(&storage, &rooms, nonce, None).await.is_err());
        assert!(storage.database.recording(recording).unwrap().is_some());
        rooms.end_session(1, editor);
        tokio::time::timeout(std::time::Duration::from_secs(5), wait_for_saved(&take))
            .await
            .unwrap();
        assert_ne!(
            storage.database.recording_pieces(recording).unwrap(),
            Vec::new()
        );
    }

    #[tokio::test]
    async fn deleted_or_invalidated_measure_recording_refuses_a_late_start() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        storage.measure.invalidate_recording(1, recording);
        assert!(
            storage
                .measure
                .queue_start((1, recording), "user", || ())
                .is_err()
        );
        cancel(&storage, &rooms, nonce, None).await.unwrap();
        assert!(
            storage
                .measure
                .queue_start((1, recording), "user", || ())
                .is_err()
        );
        assert!(storage.measure.queue_start((1, 1), "user", || ()).is_ok());
    }

    #[test]
    fn a_busy_cleanup_refuses_the_start_without_waiting_for_storage() {
        let (_workspace, storage, _rooms) = fixture();
        let _cleanup_lock = storage.measure.lock();
        assert!(storage.measure.queue_start((1, 1), "user", || ()).is_err());
    }

    #[test]
    fn a_full_removed_set_refuses_new_measurements_but_not_other_recordings() {
        let (_workspace, storage, _rooms) = fixture();
        {
            let mut removed = storage.measure.removed.lock().unwrap();
            removed.extend((2..4098).map(|id| (1, id)));
        }
        assert!(storage.measure.reserve(1, uuid::Uuid::new_v4()).is_err());
        assert!(storage.measure.queue_start((1, 1), "user", || ()).is_ok());
    }

    #[tokio::test]
    async fn poisoned_ownership_never_starts_or_deletes_a_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        let other = storage.clone();
        assert!(
            std::thread::spawn(move || {
                let _state = other.measure.lock();
                panic!("poison the ownership state");
            })
            .join()
            .is_err()
        );
        assert!(
            storage
                .measure
                .queue_start((1, recording), "user", || ())
                .is_err()
        );
        assert!(cancel(&storage, &rooms, nonce, None).await.is_err());
        assert!(storage.database.recording(recording).unwrap().is_some());
    }

    #[tokio::test]
    async fn cancellation_during_creation_cleans_only_its_recording() {
        let (_workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        assert!(matches!(
            storage.measure.begin_cleanup(nonce, None),
            Cleanup::Waiting
        ));
        assert!(
            create(&storage, &rooms, (1, nonce, generation))
                .await
                .is_err()
        );
        assert_eq!(storage.database.recordings(1).unwrap().len(), 1);
        assert!(storage.database.recording(1).unwrap().unwrap().active);
    }

    #[tokio::test]
    async fn a_successfully_saved_take_keeps_its_pre_clean_fresh_samples() {
        use crate::realtime::{HostedTake, TakeStart};
        use crate::recording::TakeFormat;

        let (workspace, storage, rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let take_id = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = create(&storage, &rooms, (1, nonce, generation))
            .await
            .unwrap();
        super::bind(&storage, nonce, take_id).await.unwrap();
        let start = TakeStart {
            take_id: take_id.to_string(),
            recording_id: recording,
            format: TakeFormat {
                sample_rate: 48_000,
                frame_count: 480_000,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                song_reaches_microphone: true,
            },
        };
        let mut take = HostedTake::start(
            &tokio::runtime::Handle::current(),
            (rooms.clone(), storage.clone()),
            1,
            start,
        );
        take.write(100, 0, vec![0.25, -0.25, 0.5, -0.5]);
        take.write_played(100, 0, vec![0.0; 8]);
        take.finish();
        tokio::time::timeout(std::time::Duration::from_secs(5), wait_for_saved(&take))
            .await
            .unwrap();
        let mut pieces = storage.database.recording_pieces(recording).unwrap();
        let original = std::fs::read(musetric_db::blob_path(
            &workspace.blobs_path(),
            &pieces[0].blob_id,
        ))
        .unwrap();
        let mut changed = original.clone();
        *changed.last_mut().unwrap() ^= 1;
        let replacement = uuid::Uuid::new_v4().to_string();
        let path = musetric_db::blob_path(&workspace.blobs_path(), &replacement);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, &changed).unwrap();
        pieces[0].blob_id = replacement;
        let runs = storage.database.recording_runs(recording).unwrap();
        storage
            .writer
            .replace_recording_pieces(recording, (&pieces, &runs), true)
            .unwrap();
        let snapshot = storage.measure.take(&storage.database, nonce).unwrap();
        assert_eq!(snapshot.header.sample_rate, 48_000);
        assert_eq!(snapshot.header.pieces.len(), 1);
        assert_eq!(
            snapshot.header.pieces[0].first_frame,
            pieces[0].song_start_frame
        );
        assert_eq!(snapshot.header.pieces[0].frame_count, pieces[0].frame_count);
        assert_eq!(
            snapshot.header.pieces[0].tempo.to_bits(),
            pieces[0].take.tempo.to_bits()
        );
        assert_eq!(snapshot.pcm, original[crate::wav::HEADER_BYTE_LENGTH..]);
        cancel(&storage, &rooms, nonce, None).await.unwrap();
    }

    #[test]
    fn expiry_and_deletion_drop_the_snapshot() {
        let (_workspace, storage, _rooms) = fixture();
        let nonce = uuid::Uuid::new_v4();
        let take_id = uuid::Uuid::new_v4();
        let generation = storage.measure.reserve(1, nonce).unwrap();
        let recording = storage.writer.create_recording(1).unwrap().unwrap();
        assert!(
            storage
                .measure
                .created((1, nonce, generation), (1, recording))
        );
        storage
            .measure
            .bind(&storage.database, nonce, take_id)
            .unwrap();
        storage.measure.started(1, recording, &take_id.to_string());
        assert!(
            storage
                .measure
                .publish((1, recording), &take_id.to_string(), Ok(sample()))
        );
        {
            let mut state = storage.measure.lock();
            let owner = state.as_mut().unwrap();
            owner.expires = std::time::Instant::now();
            if let Phase::Ready { expires, .. } = &mut owner.phase {
                *expires = std::time::Instant::now();
            } else {
                panic!("snapshot was not ready");
            }
        }
        assert!(matches!(
            storage.measure.take(&storage.database, nonce),
            Err("The measure take has expired")
        ));
        storage.measure.abandon_expired(nonce, generation);
        let next_generation = storage.measure.reserve(1, nonce).unwrap();
        assert_ne!(generation, next_generation);
        assert!(matches!(
            storage.measure.begin_cleanup(nonce, Some(generation)),
            Cleanup::Foreign
        ));
        storage.measure.invalidate_project(1);
        assert!(storage.measure.take(&storage.database, nonce).is_err());
    }
}
