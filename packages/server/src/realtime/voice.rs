use std::{
    collections::HashSet,
    future::Future,
    path::Path,
    pin::Pin,
    sync::{Arc, Mutex, MutexGuard, PoisonError, Weak},
};

use musetric_db::BoxedError;
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use super::{Rooms, announce_recordings, cleaning::wait_for_room, events};
use crate::{
    blobs::voice_separation_area,
    recording::{
        RecordingSummary, RunChange, RunVersions, TakeVersions, TakeVoice, hush_lost,
        publish_cleaned, read_take_versions, refresh_peaks, stage_change,
    },
    storage::Storage,
};

type Owner = (i64, i64);

const UNASKED: &str = "the separation answered for a run it was not given";

pub(crate) type Separated = UnboundedSender<(usize, Vec<i16>)>;

pub(crate) type Separation<'a> = Pin<Box<dyn Future<Output = Result<(), BoxedError>> + Send + 'a>>;

pub(crate) struct TakeSound<'a> {
    pub(crate) runs: Vec<&'a [i16]>,
    pub(crate) sample_rate: u32,
}

pub(crate) trait Separator: Send + Sync {
    fn separate<'a>(
        &'a self,
        area: &'a Path,
        take: TakeSound<'a>,
        separated: Separated,
    ) -> Separation<'a>;
}

#[derive(Clone, Copy)]
struct VoiceJob {
    owner: Owner,
    voice: bool,
}

#[derive(Default)]
pub(crate) struct Voices {
    jobs: Mutex<Option<UnboundedSender<VoiceJob>>>,
    working: Mutex<HashSet<i64>>,
}

impl Voices {
    fn jobs(&self) -> MutexGuard<'_, Option<UnboundedSender<VoiceJob>>> {
        self.jobs.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn working(&self) -> MutexGuard<'_, HashSet<i64>> {
        self.working.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn switch_later(&self, owner: Owner, voice: bool) -> bool {
        let queue = self.jobs();
        let Some(sender) = queue.as_ref() else {
            return false;
        };
        if !self.working().insert(owner.1) {
            return false;
        }
        if sender.send(VoiceJob { owner, voice }).is_err() {
            self.working().remove(&owner.1);
            return false;
        }
        true
    }

    #[cfg(test)]
    pub(crate) fn is_working(&self, recording_id: i64) -> bool {
        self.working().contains(&recording_id)
    }

    pub(crate) fn mark(&self, recordings: &mut [RecordingSummary]) {
        let working = self.working();
        for recording in recordings {
            if recording.voice != TakeVoice::None && working.contains(&recording.id) {
                recording.voice = TakeVoice::Working;
            }
        }
    }
}

pub(crate) fn spawn_voices(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    separator: Arc<dyn Separator>,
) {
    let (sender, receiver) = unbounded_channel();
    *rooms.voices().jobs() = Some(sender);
    tokio::spawn(run_voices(
        Arc::downgrade(rooms),
        Arc::clone(storage),
        separator,
        receiver,
    ));
}

async fn run_voices(
    rooms: Weak<Rooms>,
    storage: Arc<Storage>,
    separator: Arc<dyn Separator>,
    mut jobs: UnboundedReceiver<VoiceJob>,
) {
    while let Some(job) = jobs.recv().await {
        let Some(host) = rooms.upgrade() else {
            return;
        };
        let switched = switch_voice(&host, &storage, separator.as_ref(), job).await;
        host.voices().working().remove(&job.owner.1);
        let (project_id, recording_id) = job.owner;
        if switched.is_err() {
            host.broadcast_event(project_id, &events::voice_failed(recording_id));
        }
        announce_recordings(&host, &storage, project_id).await;
    }
}

async fn switch_voice(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    separator: &dyn Separator,
    VoiceJob { owner, voice }: VoiceJob,
) -> Result<(), BoxedError> {
    let Some(take) = read_take_versions(storage, owner, voice).await? else {
        return Ok(());
    };
    if voice && !keep_voices(rooms, storage, separator, (owner, &take)).await? {
        return Ok(());
    }
    for run in &take.runs {
        let change = RunChange::Show {
            run: &run.run,
            voice,
        };
        if !put_version(rooms, storage, owner, change).await? {
            return Ok(());
        }
    }
    Ok(())
}

async fn keep_voices(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    separator: &dyn Separator,
    (owner, take): (Owner, &TakeVersions),
) -> Result<bool, BoxedError> {
    let missing: Vec<&RunVersions> = take.runs.iter().filter(|run| !run.has_voice).collect();
    if missing.is_empty() {
        return Ok(true);
    }
    let (sender, mut separated) = unbounded_channel();
    let area = voice_separation_area(&storage.work_path, owner.0);
    let sound = TakeSound {
        runs: missing.iter().map(|run| run.cleaned.as_slice()).collect(),
        sample_rate: take.sample_rate,
    };
    let separating = separator.separate(&area, sound, sender);
    let keeping = async {
        let mut failed = None;
        while let Some((index, sung)) = separated.recv().await {
            match keep_voice(rooms, storage, owner, (missing.get(index), sung)).await {
                Ok(true) => {}
                Ok(false) => return Ok(false),
                Err(error) => failed = failed.or(Some(error)),
            }
        }
        failed.map_or(Ok(true), Err)
    };
    let (ran, kept) = tokio::join!(separating, keeping);
    if !kept? {
        return Ok(false);
    }
    ran?;
    Ok(true)
}

async fn keep_voice(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    owner: Owner,
    (asked, mut sung): (Option<&&RunVersions>, Vec<i16>),
) -> Result<bool, BoxedError> {
    let run = asked.ok_or(UNASKED)?;
    hush_lost(&run.cleaned, &mut sung);
    let change = RunChange::Keep {
        run: &run.run,
        voice: &sung,
    };
    put_version(rooms, storage, owner, change).await
}

async fn put_version(
    rooms: &Arc<Rooms>,
    storage: &Arc<Storage>,
    owner: Owner,
    change: RunChange<'_>,
) -> Result<bool, BoxedError> {
    let (project_id, recording_id) = owner;
    loop {
        let Some(staged) = stage_change(storage, owner, change).await? else {
            return Ok(true);
        };
        let _live = rooms.enter();
        let Some(editor) = wait_for_room(rooms, project_id).await else {
            staged.discard().await;
            return Ok(false);
        };
        let published = publish_cleaned(storage, project_id, staged).await;
        if change.shows() && matches!(published, Ok(true)) {
            refresh_peaks(storage, recording_id).await;
            rooms.broadcast_event(project_id, &events::recording_changed(recording_id));
        }
        rooms.end_session(project_id, editor);
        if published? {
            return Ok(true);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Voices;
    use crate::{
        realtime::events::recording_item,
        recording::{History, RecordingSummary, TakeVoice},
    };

    fn listed(id: i64, voice: TakeVoice) -> RecordingSummary {
        RecordingSummary {
            id,
            name: format!("Recording {id}"),
            active: id == 1,
            history: History::default(),
            voice,
            empty: false,
            lost: false,
            unsaved: Vec::new(),
        }
    }

    #[test]
    fn shows_a_take_at_work_only_while_it_still_offers_its_voice() {
        let voices = Voices::default();
        voices.working().extend([1, 2]);
        let mut recordings = [
            listed(1, TakeVoice::Cleaned),
            listed(2, TakeVoice::None),
            listed(3, TakeVoice::Voice),
        ];

        voices.mark(&mut recordings);

        let shown: Vec<_> = recordings
            .iter()
            .map(|recording| recording_item(recording)["voice"].clone())
            .collect();
        assert_eq!(shown, ["working", "none", "voice"]);
    }
}
