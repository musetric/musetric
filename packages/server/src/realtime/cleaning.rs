use std::{
    collections::HashSet,
    sync::{
        Arc, Mutex, MutexGuard, Weak,
        atomic::{AtomicU64, Ordering},
    },
};

use musetric_db::{BoxedError, Reader, RecordingRun};
use tokio::{
    sync::{
        Mutex as TurnLock, MutexGuard as Turn,
        mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    },
    time::sleep,
};

use super::{Rooms, SAVE_POLL, announce_recordings, events, rooms::MemberId};
use crate::{
    recording::{
        CleanedRun, CleaningWorkers, PlayerBusy, clean_run_later, next_uncleaned_run,
        publish_cleaned, refresh_peaks, stage_cleaned,
    },
    storage::{Storage, read},
};

type Owner = (i64, i64);

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CleaningCounts {
    pub started: u64,
    pub done: u64,
}

#[derive(Default)]
pub(crate) struct Cleaning {
    jobs: Mutex<Option<UnboundedSender<Owner>>>,
    turn: TurnLock<()>,
    player: Mutex<Option<PlayerBusy>>,
    started: AtomicU64,
    done: AtomicU64,
}

impl Cleaning {
    fn jobs(&self) -> MutexGuard<'_, Option<UnboundedSender<Owner>>> {
        self.jobs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(crate) fn clean_later(&self, owner: Owner) {
        if let Some(jobs) = self.jobs().as_ref() {
            let _ = jobs.send(owner);
        }
    }

    pub(crate) async fn take_turn(&self) -> Turn<'_, ()> {
        self.turn.lock().await
    }

    pub(crate) fn follow_player(&self, busy: PlayerBusy) {
        *self
            .player
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(busy);
    }

    pub(crate) fn counts(&self) -> CleaningCounts {
        CleaningCounts {
            started: self.started.load(Ordering::Acquire),
            done: self.done.load(Ordering::Acquire),
        }
    }

    async fn clean(
        &self,
        storage: &Arc<Storage>,
        recording_id: i64,
        run: RecordingRun,
    ) -> Result<CleanedRun, BoxedError> {
        self.started.fetch_add(1, Ordering::AcqRel);
        let cleaned = clean_run_later(storage, recording_id, run, self.workers()).await;
        self.done.fetch_add(1, Ordering::AcqRel);
        cleaned
    }

    pub(crate) fn workers(&self) -> CleaningWorkers {
        let player = self
            .player
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        CleaningWorkers::new(player.clone())
    }
}

pub(crate) fn spawn_cleaning(rooms: &Arc<Rooms>, storage: &Arc<Storage>) {
    let (sender, receiver) = unbounded_channel();
    *rooms.cleaning().jobs() = Some(sender);
    tokio::spawn(run_cleaning(
        Arc::downgrade(rooms),
        Arc::clone(storage),
        receiver,
    ));
}

async fn run_cleaning(
    rooms: Weak<Rooms>,
    storage: Arc<Storage>,
    mut jobs: UnboundedReceiver<Owner>,
) {
    if let Ok(left) = read(&storage, Reader::uncleaned_recordings).await {
        for owner in left {
            clean_recording(&rooms, &storage, owner).await;
        }
    }
    while let Some(owner) = jobs.recv().await {
        clean_recording(&rooms, &storage, owner).await;
    }
}

async fn clean_recording(rooms: &Weak<Rooms>, storage: &Arc<Storage>, owner: Owner) {
    let mut failed = HashSet::new();
    loop {
        let Some(host) = rooms.upgrade() else {
            return;
        };
        if host.is_closing() {
            return;
        }
        let cleaned = {
            let _turn = host.cleaning().take_turn().await;
            let Ok(Some(run)) = next_uncleaned_run(storage, owner.1, &failed).await else {
                return;
            };
            let blob_id = run.piece.blob_id.clone();
            let Ok(cleaned) = host.cleaning().clean(storage, owner.1, run).await else {
                failed.insert(blob_id);
                continue;
            };
            cleaned
        };
        if !put_cleaned(&host, storage, owner, &cleaned).await {
            return;
        }
    }
}

async fn put_cleaned(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    owner: Owner,
    cleaned: &CleanedRun,
) -> bool {
    let (project_id, recording_id) = owner;
    loop {
        let staged = match stage_cleaned(storage, owner, cleaned).await {
            Ok(Some(staged)) => staged,
            Ok(None) => return true,
            Err(_) => return false,
        };
        let _live = rooms.enter();
        let Some(editor) = wait_for_room(rooms, project_id).await else {
            staged.discard().await;
            return false;
        };
        let published = publish_cleaned(storage, project_id, staged).await;
        if matches!(published, Ok(true)) {
            refresh_peaks(storage, recording_id).await;
            rooms.broadcast_event(project_id, &events::recording_changed(recording_id));
        }
        rooms.end_session(project_id, editor);
        match published {
            Ok(true) => {
                announce_recordings(rooms, storage, project_id).await;
                return true;
            }
            Ok(false) => {}
            Err(_) => return false,
        }
    }
}

pub(super) async fn wait_for_room(rooms: &Rooms, project_id: i64) -> Option<MemberId> {
    loop {
        if rooms.is_closing() {
            return None;
        }
        if let Some(editor) = rooms.begin_edit(project_id) {
            return Some(editor);
        }
        sleep(SAVE_POLL).await;
    }
}
