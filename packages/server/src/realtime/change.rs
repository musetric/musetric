use std::{
    sync::Arc,
    time::{Duration, Instant},
};

use musetric_db::{BoxedError, RecordingTake, TakeChange, TakeChanged};
use tokio::time::sleep;

use super::{Rooms, begin_edit, events, rooms::MemberId};
use crate::{
    recording::{change_left_take, refresh_peaks},
    storage::{Storage, write_database},
};

const SETTLE_WAIT: Duration = Duration::from_secs(10);
const SETTLE_POLL: Duration = Duration::from_millis(100);

#[derive(Clone, Debug, PartialEq)]
pub(crate) enum TakeOutcome {
    Changed(RecordingTake),
    Missing,
    Busy,
}

pub(crate) async fn begin_settled_edit(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    project_id: i64,
) -> Option<MemberId> {
    let waited = Instant::now();
    loop {
        if let Some(editor) = begin_edit(rooms, storage, project_id).await {
            return Some(editor);
        }
        if waited.elapsed() >= SETTLE_WAIT {
            return None;
        }
        sleep(SETTLE_POLL).await;
    }
}

pub(crate) async fn change_take(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    (take_id, change): (String, TakeChange),
) -> Result<TakeOutcome, BoxedError> {
    if let Some(running) = rooms.running_take((project_id, recording_id), &take_id)
        && let Some(changed) = running.change(change).await?
    {
        return Ok(TakeOutcome::Changed(changed));
    }
    let Some(editor) = begin_settled_edit(rooms, storage, project_id).await else {
        return Ok(TakeOutcome::Busy);
    };
    let changed = write_change(storage, (project_id, recording_id), (take_id, change)).await;
    rooms.end_session(project_id, editor);
    let Some((take, tells)) = changed? else {
        return Ok(TakeOutcome::Missing);
    };
    if tells {
        rooms.broadcast_event(project_id, &events::recording_changed(recording_id));
    }
    Ok(TakeOutcome::Changed(take))
}

async fn write_change(
    storage: &Arc<Storage>,
    owner: (i64, i64),
    (take_id, change): (String, TakeChange),
) -> Result<Option<(RecordingTake, bool)>, BoxedError> {
    let asked = take_id.clone();
    let stored = write_database(storage, move |writer| {
        writer.change_take(owner, &asked, change)
    })
    .await?;
    let Some(TakeChanged { before, after }) = stored else {
        let left = change_left_take(storage, owner, &take_id, change).await?;
        return Ok(left.map(|changed| (changed.after, false)));
    };
    if before.gain_db.to_bits() != after.gain_db.to_bits()
        || before.moved_frames != after.moved_frames
    {
        refresh_peaks(storage, owner.1).await;
    }
    let tells = before != after;
    Ok(Some((after, tells)))
}
