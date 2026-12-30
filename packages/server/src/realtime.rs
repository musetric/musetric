mod change;
mod channel;
mod cleaning;
mod cut;
mod events;
mod hosted;
mod packet;
mod rooms;
mod running;
mod session;

use std::{
    num::ParseIntError,
    sync::Arc,
    time::{Duration, Instant},
};

use axum::{
    Router,
    extract::{Path, State, WebSocketUpgrade, ws::Message, ws::WebSocket},
    response::{IntoResponse, Response},
    routing::get,
};
use musetric_db::BoxedError;
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::{
    realtime::channel::{CLOSE_GOING_AWAY, CLOSE_POLICY, CLOSE_UNSUPPORTED, Channel},
    recording::{
        StorageFault, TakeFormat, has_left_takes, holds_take, is_active_recording, read_recordings,
        recover_takes, refresh_peaks, save_left_takes,
    },
    routes::{RouteState, read_stem_files},
    storage::{Storage, read, read_database},
};

pub(crate) use change::{TakeOutcome, begin_settled_edit, change_take};
pub use cleaning::CleaningCounts;
pub(crate) use cleaning::spawn_cleaning;
pub(crate) use events::recording_item;
pub use hosted::{HostedTake, ShownTake, TakeEnd, TakeKept, TakeState};
pub(crate) use rooms::Rooms;
use rooms::{Begin, Live, MemberId, Resumption};
use running::RunningTake;
use session::TakeSource;

const SAVE_WAIT: Duration = Duration::from_secs(30);
const SAVE_POLL: Duration = Duration::from_millis(50);

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new().route("/api/project/{projectId}/realtime", get(upgrade))
}

async fn upgrade(
    Path(raw_project_id): Path<String>,
    State(state): State<RouteState>,
    upgrade: WebSocketUpgrade,
) -> Response {
    let parsed_project_id = raw_project_id.parse::<i64>();
    upgrade
        .on_upgrade(move |connected_socket| serve(connected_socket, state, parsed_project_id))
        .into_response()
}

async fn serve(
    socket: WebSocket,
    state: RouteState,
    parsed_project_id: Result<i64, ParseIntError>,
) {
    let Ok(project_id) = parsed_project_id else {
        let mut refused = socket;
        let _ = refused
            .send(events::close(
                CLOSE_POLICY,
                "Invalid project realtime request",
            ))
            .await;
        return;
    };
    let _live = state.rooms.enter();
    let (member, outgoing) = state.rooms.join(project_id);
    let mut channel = Channel::create(
        socket,
        outgoing,
        state.rooms.closing(),
        state.rooms.heartbeat(),
    );
    let mut connection = Connection::new(project_id, member, Arc::clone(&state.storage));
    let opened = open_project(&mut channel, &state.storage, project_id).await;
    let parting = if let Some(stem_files) = opened {
        let told = events::project_opened(&stem_files);
        state.rooms.send_to(project_id, member, &told);
        let live = state.rooms.enter();
        tokio::spawn(save_left_on_opening(live, state.clone(), project_id));
        run_connection(&mut channel, &state.rooms, &mut connection).await
    } else {
        Parting::Ended
    };
    state.rooms.leave(project_id, member);
    if parting != Parting::Ended && !state.rooms.is_closing() {
        let since = channel.heard();
        drop(channel);
        if parting == Parting::Left {
            commit_left(&state.rooms, connection).await;
        } else {
            park_take(&state.rooms, connection, since).await;
        }
        return;
    }
    finish_session(&mut channel, &state.rooms, &mut connection).await;
    if state.rooms.is_closing() {
        channel.close(CLOSE_GOING_AWAY, "The host is closing").await;
    }
}

async fn commit_left(rooms: &Rooms, connection: Connection) {
    if let Some(take) = connection.take {
        let owner = (connection.project_id, connection.member);
        commit_cut(rooms, &connection.storage, owner, take).await;
    }
}

async fn park_take(rooms: &Rooms, connection: Connection, dropped: tokio::time::Instant) {
    let Some(take) = connection.take else {
        return;
    };
    let owner = (connection.project_id, connection.member);
    let released = rooms.park(owner, take, dropped);
    let mut closing = rooms.closing();
    tokio::select! {
        () = tokio::time::sleep_until(dropped + rooms.parking_window()) => {}
        _ = closing.wait_for(|closed| *closed) => {}
        _ = released => {}
    }
    if let Some(parked) = rooms.unpark(owner.0, owner.1) {
        commit_cut(rooms, &connection.storage, owner, *parked).await;
    }
}

async fn claim_room(rooms: &Rooms, storage: &Arc<Storage>, project_id: i64) -> bool {
    let Some((member, parked)) = rooms.claim_parked(project_id) else {
        return false;
    };
    commit_cut(rooms, storage, (project_id, member), *parked).await;
    true
}

async fn commit_cut(rooms: &Rooms, storage: &Arc<Storage>, owner: (i64, MemberId), take: Take) {
    rooms
        .remember_cut(&storage.work_path, take.running.id())
        .await;
    let saved = save_take(rooms, storage, owner, take).await;
    settle_take(rooms, storage, owner, &saved).await;
}

pub(crate) async fn recover_takes_as_cut(rooms: &Rooms, storage: &Arc<Storage>) {
    for take in recover_takes(storage).await {
        rooms.remember_cut(&storage.work_path, &take.take_id).await;
    }
}

async fn save_left_on_opening(live: Live, state: RouteState, project_id: i64) {
    let RouteState { rooms, storage, .. } = state;
    save_left_between_takes(&rooms, &storage, project_id).await;
    drop(live);
}

async fn save_left_between_takes(rooms: &Rooms, storage: &Arc<Storage>, project_id: i64) {
    if has_left_takes(storage, project_id).await
        && let Some(editor) = rooms.begin_edit(project_id)
    {
        save_left(rooms, storage, project_id).await;
        rooms.end_session(project_id, editor);
    }
}

async fn save_left(rooms: &Rooms, storage: &Arc<Storage>, project_id: i64) {
    if !has_left_takes(storage, project_id).await {
        return;
    }
    for take in save_left_takes(storage, project_id).await {
        let finished = events::recording_finished(&take.take_id, false, false);
        rooms.broadcast_event(project_id, &finished);
        let changed = events::recording_changed(take.recording_id);
        rooms.broadcast_event(project_id, &changed);
        rooms
            .cleaning()
            .clean_later((project_id, take.recording_id));
    }
    announce_recordings(rooms, storage, project_id).await;
}

pub(crate) async fn begin_edit(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    project_id: i64,
) -> Option<MemberId> {
    claim_room(rooms, storage, project_id).await;
    let editor = rooms.begin_edit(project_id)?;
    save_left(rooms, storage, project_id).await;
    Some(editor)
}

async fn open_project(
    channel: &mut Channel,
    storage: &Arc<Storage>,
    project_id: i64,
) -> Option<Map<String, Value>> {
    let found = read(storage, move |database| {
        if database.project_name(project_id)?.is_none() {
            return Ok(None);
        }
        read_stem_files(database, project_id).map(Some)
    })
    .await;
    match found {
        Ok(Some(stem_files)) => return Some(stem_files),
        Ok(None) => {
            channel
                .close(
                    CLOSE_POLICY,
                    &format!("Project with id {project_id} not found"),
                )
                .await;
        }
        Err(_) => {
            channel
                .fail("Failed to open project realtime session")
                .await;
        }
    }
    None
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Parting {
    Ended,
    Left,
    Dropped,
}

async fn run_connection(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
) -> Parting {
    while let Some(incoming) = channel.receive().await {
        if let Message::Close(frame) = incoming {
            return match frame {
                Some(close) if close.code == CLOSE_GOING_AWAY => Parting::Left,
                _ => Parting::Dropped,
            };
        }
        if !receive_message(channel, rooms, connection, incoming).await {
            return Parting::Ended;
        }
    }
    Parting::Dropped
}

struct Connection {
    project_id: i64,
    member: MemberId,
    storage: Arc<Storage>,
    take: Option<Take>,
    refused: Option<String>,
}

#[derive(Clone, Debug)]
pub struct TakeStart {
    pub take_id: String,
    pub recording_id: i64,
    pub format: TakeFormat,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TakeTap {
    pub start_frame: u32,
    pub offset: u32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TakeRefusal {
    Invalid,
    Busy,
    Held,
    Inactive,
}

struct Take {
    session: session::Session,
    running: Arc<RunningTake>,
}

impl Connection {
    fn new(project_id: i64, member: MemberId, storage: Arc<Storage>) -> Self {
        Self {
            project_id,
            member,
            storage,
            take: None,
            refused: None,
        }
    }
}

async fn receive_message(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    incoming: Message,
) -> bool {
    match incoming {
        Message::Text(message) => handle_text(channel, rooms, connection, &message).await,
        Message::Binary(packet) => handle_packet(channel, rooms, connection, &packet).await,
        Message::Ping(_) | Message::Pong(_) => true,
        Message::Close(_) => false,
    }
}

async fn handle_text(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    message: &str,
) -> bool {
    let parsed_event: Value = if let Ok(event) = serde_json::from_str(message) {
        event
    } else {
        channel.fail("Invalid project realtime message").await;
        return false;
    };
    let Some(event) = parsed_event.as_object() else {
        return true;
    };
    let Some(kind) = event.get("type").and_then(Value::as_str) else {
        return true;
    };
    match kind {
        "recording.start" => {
            let Some(start) = read_recording_start(event) else {
                channel
                    .close(CLOSE_POLICY, "Invalid recording start message")
                    .await;
                return false;
            };
            start_recording(channel, rooms, connection, start).await;
            true
        }
        "recording.resume" => {
            let Some(session_id) = event.get("sessionId").and_then(Value::as_str) else {
                channel
                    .close(CLOSE_POLICY, "Invalid recording resume message")
                    .await;
                return false;
            };
            resume_recording(channel, rooms, connection, session_id).await;
            true
        }
        "recording.finish" => {
            finish_recording(channel, rooms, connection, read_tap(event)).await;
            true
        }
        "recording.saveLeft" => {
            save_left_between_takes(rooms, &connection.storage, connection.project_id).await;
            true
        }
        _ => true,
    }
}

async fn start_recording(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    start: TakeStart,
) {
    finish_session(channel, rooms, connection).await;
    let (project_id, member) = (connection.project_id, connection.member);
    if take_back(rooms, connection, &start).await {
        return;
    }
    claim_room(rooms, &connection.storage, project_id).await;
    let begun = begin_after_save(|| rooms.begin_session(project_id, member)).await;
    if begun != Begin::Started {
        if !take_back(rooms, connection, &start).await {
            refuse_recording(rooms, connection, start.take_id, begun == Begin::Held);
        }
        return;
    }
    save_left(rooms, &connection.storage, project_id).await;
    let running = Arc::new(RunningTake::create(project_id, start));
    match open_take(&connection.storage, &running).await {
        Ok(Some(take)) => {
            rooms.run_page_take(member, &running);
            connection.refused = None;
            connection.take = Some(take);
        }
        Ok(None) => {
            rooms.end_session(project_id, member);
            refuse_recording(rooms, connection, running.id().to_owned(), false);
        }
        Err(error) => {
            rooms.end_session(project_id, member);
            let failed = events::failed(&format!("Failed to start recording session: {error}"));
            rooms.send_to(project_id, member, &failed);
            connection.refused = Some(running.id().to_owned());
        }
    }
}

async fn take_back(rooms: &Rooms, connection: &mut Connection, start: &TakeStart) -> bool {
    let owner = (connection.project_id, connection.member);
    let Resumption::Taken(take) = resume_once_let_go(rooms, owner, &start.take_id).await else {
        return false;
    };
    let started = events::recording_started(&take.running.start());
    rooms.send_to(owner.0, owner.1, &started);
    connection.refused = None;
    connection.take = Some(*take);
    true
}

async fn read_take_owner(storage: &Arc<Storage>, take_id: &str) -> Result<Option<i64>, BoxedError> {
    let asked = take_id.to_owned();
    read_database(storage, move |database| database.take_owner(&asked)).await
}

async fn open_take(
    storage: &Arc<Storage>,
    running: &Arc<RunningTake>,
) -> Result<Option<Take>, BoxedError> {
    let (project_id, recording_id, take_id) =
        (running.project_id, running.recording_id(), running.id());
    #[cfg(feature = "measure")]
    if !storage
        .measure
        .permits_start(project_id, recording_id, take_id)
    {
        return Ok(None);
    }
    if !is_active_recording(storage, project_id, recording_id).await?
        || read_take_owner(storage, take_id).await?.is_some()
    {
        return Ok(None);
    }
    let session =
        session::Session::create(storage, Arc::clone(running), TakeSource::Microphone).await?;
    #[cfg(feature = "measure")]
    storage.measure.started(project_id, recording_id, take_id);
    Ok(Some(Take {
        session,
        running: Arc::clone(running),
    }))
}

async fn resume_recording(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    session_id: &str,
) {
    finish_session(channel, rooms, connection).await;
    let (project_id, member) = (connection.project_id, connection.member);
    let answer = match resume_once_let_go(rooms, (project_id, member), session_id).await {
        Resumption::Taken(take) => {
            let runs = take.session.held_runs();
            let resumed = events::recording_resumed(&take.running.start(), &runs);
            connection.refused = None;
            connection.take = Some(*take);
            resumed
        }
        Resumption::Hosted(started) => started,
        Resumption::Held | Resumption::Gone => {
            let storage = &connection.storage;
            let unsaved = holds_take(storage, project_id, session_id).await;
            let cut = rooms.was_cut(&storage.work_path, session_id).await;
            events::recording_finished(session_id, unsaved, cut)
        }
    };
    rooms.send_to(project_id, member, &answer);
}

async fn resume_once_let_go(
    rooms: &Rooms,
    (project_id, member): (i64, MemberId),
    session_id: &str,
) -> Resumption {
    let deadline = Instant::now() + SAVE_WAIT;
    loop {
        let resumption = rooms.resume(project_id, session_id, member);
        if !matches!(resumption, Resumption::Held) || Instant::now() >= deadline {
            return resumption;
        }
        tokio::time::sleep(SAVE_POLL).await;
    }
}

async fn begin_after_save(begin: impl Fn() -> Begin) -> Begin {
    let deadline = Instant::now() + SAVE_WAIT;
    loop {
        let answer = begin();
        if answer != Begin::Saving || Instant::now() >= deadline {
            return answer;
        }
        tokio::time::sleep(SAVE_POLL).await;
    }
}

fn refuse_recording(rooms: &Rooms, connection: &mut Connection, session_id: String, held: bool) {
    rooms.send_to(
        connection.project_id,
        connection.member,
        &events::recording_refused(&session_id, held),
    );
    connection.refused = Some(session_id);
}

async fn finish_recording(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    tap: Option<TakeTap>,
) {
    if let Some(refused) = connection.refused.take() {
        rooms.send_to(
            connection.project_id,
            connection.member,
            &events::recording_finished(&refused, false, false),
        );
        return;
    }
    if let (Some(take), Some(found)) = (connection.take.as_mut(), tap) {
        let _ = take.session.end_at_tap(found).await;
    }
    finish_session(channel, rooms, connection).await;
}

fn read_tap(event: &serde_json::Map<String, Value>) -> Option<TakeTap> {
    let tap = event.get("tap")?;
    let start_frame = u32::try_from(read_integer(tap.get("startFrame")?)?).ok()?;
    let offset = u32::try_from(read_integer(tap.get("offset")?)?).ok()?;
    Some(TakeTap {
        start_frame,
        offset,
    })
}

async fn handle_packet(
    channel: &mut Channel,
    rooms: &Rooms,
    connection: &mut Connection,
    raw_packet: &[u8],
) -> bool {
    if connection.refused.is_some() {
        return true;
    }
    let Some(Take { session, running }) = connection.take.as_mut() else {
        channel
            .close(
                CLOSE_UNSUPPORTED,
                "Recording packet must follow recording start",
            )
            .await;
        return false;
    };
    let Ok(written) = write_packet(session, raw_packet).await else {
        channel.fail("Failed to write recording packet").await;
        return false;
    };
    if let Some(patch) = written {
        rooms.send_to(
            connection.project_id,
            connection.member,
            &events::peaks_changed(running.recording_id(), patch.start_peak_index, &patch.peaks),
        );
    }
    for moved in session.take_moved() {
        rooms.send_to(
            connection.project_id,
            connection.member,
            &events::run_moved(running.id(), moved),
        );
    }
    true
}

async fn write_packet(
    session: &mut session::Session,
    raw_packet: &[u8],
) -> Result<Option<session::PeakPatch>, BoxedError> {
    let stream = packet::parse(raw_packet)?;
    let written = session
        .write_chunk(stream.start_frame, stream.offset, &stream.samples)
        .await?;
    if written == 0 {
        return Ok(None);
    }
    let samples = &stream.samples[..written];
    session
        .patch_peaks(stream.start_frame, stream.offset, samples)
        .await
}

async fn finish_session(channel: &mut Channel, rooms: &Rooms, connection: &mut Connection) {
    let Some(mut take) = connection.take.take() else {
        return;
    };
    let owner = (connection.project_id, connection.member);
    for moved in take.session.settle().await {
        rooms.send_to(
            owner.0,
            owner.1,
            &events::run_moved(take.running.id(), moved),
        );
    }
    let saved = save_take(rooms, &connection.storage, owner, take).await;
    channel.flush().await;
    settle_take(rooms, &connection.storage, owner, &saved).await;
}

struct SavedTake {
    recording_id: i64,
    has_sound: bool,
    fault: Option<StorageFault>,
}

async fn save_take(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    (project_id, member): (i64, MemberId),
    take: Take,
) -> SavedTake {
    rooms.save_session(project_id, member);
    save_left(rooms, storage, project_id).await;
    let finished = take.session.finish(storage).await;
    let cut = rooms.was_cut(&storage.work_path, take.running.id()).await;
    rooms.broadcast_event(
        project_id,
        &events::recording_finished(take.running.id(), finished.is_err(), cut),
    );
    SavedTake {
        recording_id: take.running.recording_id(),
        has_sound: !matches!(finished, Ok(false)),
        fault: finished.err().map(|error| StorageFault::of(&error)),
    }
}

async fn settle_take(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    (project_id, member): (i64, MemberId),
    saved: &SavedTake,
) {
    if saved.has_sound {
        refresh_peaks(storage, saved.recording_id).await;
        let changed = events::recording_changed(saved.recording_id);
        rooms.broadcast_event(project_id, &changed);
    }
    rooms.end_session(project_id, member);
    if saved.has_sound {
        announce_recordings(rooms, storage, project_id).await;
        rooms
            .cleaning()
            .clean_later((project_id, saved.recording_id));
    }
}

pub(crate) struct InsertedTake {
    pub(crate) id: String,
    pub(crate) format: TakeFormat,
    pub(crate) start_frame: u32,
    pub(crate) moved_frames: i64,
    pub(crate) samples: Vec<f32>,
    pub(crate) played: Vec<f32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TakeInsert {
    Inserted,
    Busy,
    Inactive,
    Elsewhere,
}

pub(crate) async fn insert_take(
    rooms: &Rooms,
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    take: InsertedTake,
) -> Result<TakeInsert, BoxedError> {
    let Some(editor) = begin_edit(rooms, storage, project_id).await else {
        return Ok(TakeInsert::Busy);
    };
    let written = write_inserted_take(storage, (project_id, recording_id), take).await;
    rooms.end_session(project_id, editor);
    let outcome = written?;
    if outcome == TakeInsert::Inserted {
        rooms.broadcast_event(project_id, &events::recording_changed(recording_id));
        announce_recordings(rooms, storage, project_id).await;
        rooms.cleaning().clean_later((project_id, recording_id));
    }
    Ok(outcome)
}

async fn write_inserted_take(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    take: InsertedTake,
) -> Result<TakeInsert, BoxedError> {
    match read_take_owner(storage, &take.id).await? {
        Some(owner) if owner == recording_id => return Ok(TakeInsert::Inserted),
        Some(_) => return Ok(TakeInsert::Elsewhere),
        None => {}
    }
    if !is_active_recording(storage, project_id, recording_id).await? {
        return Ok(TakeInsert::Inactive);
    }
    let start = TakeStart {
        take_id: take.id,
        recording_id,
        format: take.format,
    };
    let running = Arc::new(RunningTake::create(project_id, start).moved_by(take.moved_frames));
    let mut session = session::Session::create(storage, running, TakeSource::LoopTry).await?;
    session
        .write_chunk(take.start_frame, 0, &take.samples)
        .await?;
    session
        .write_played(take.start_frame, 0, &take.played)
        .await;
    if session.finish(storage).await? {
        refresh_peaks(storage, recording_id).await;
    }
    Ok(TakeInsert::Inserted)
}

pub(crate) async fn announce_recordings(rooms: &Rooms, storage: &Arc<Storage>, project_id: i64) {
    if let Ok(recordings) = read_recordings(storage, project_id).await {
        rooms.broadcast_event(project_id, &events::recording_list(&recordings));
    }
}

fn read_recording_start(event: &serde_json::Map<String, Value>) -> Option<TakeStart> {
    let recording_id = read_integer(event.get("recordingId")?)?;
    let sample_rate = read_integer(event.get("sampleRate")?)?;
    let frame_count = read_integer(event.get("frameCount")?)?;
    let latency_frame_count = read_integer(event.get("latencyFrameCount")?)?;
    let take_id = match event.get("sessionId") {
        Some(id) => id.as_str()?.to_owned(),
        None => Uuid::new_v4().to_string(),
    };
    let tempo = event.get("tempo").map_or(Some(1.0), Value::as_f64)?;
    let transpose = event.get("transpose").map_or(Some(0), read_integer)?;
    let octave = event.get("octave").map_or(Some(0), read_integer)?;
    let gain_db = event.get("gainDb").map_or(Some(0.0), Value::as_f64)?;
    let format = TakeFormat {
        sample_rate,
        frame_count,
        tempo,
        transpose,
        octave,
        gain_db,
        song_reaches_microphone: false,
    };
    (latency_frame_count >= 0 && format.is_valid()).then_some(TakeStart {
        take_id,
        recording_id,
        format,
    })
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the WebSocket protocol accepts integer JavaScript numbers"
)]
fn read_integer(json_value: &Value) -> Option<i64> {
    const MIN_INTEGER: f64 = -9_223_372_036_854_775_808.0;
    const MAX_INTEGER_EXCLUSIVE: f64 = 9_223_372_036_854_775_808.0;
    let number = json_value.as_f64()?;
    if !number.is_finite()
        || number.fract() != 0.0
        || !(MIN_INTEGER..MAX_INTEGER_EXCLUSIVE).contains(&number)
    {
        return None;
    }
    Some(number as i64)
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        mem::replace,
        path::{Path, PathBuf},
        sync::Arc,
        time::Duration,
    };

    use axum::{
        Router,
        body::Body,
        http::{Request, StatusCode},
    };
    use futures_util::{SinkExt, StreamExt};
    use serde_json::{Value, json};
    use tokio::{net::TcpListener, runtime::Handle, task::JoinHandle, time::timeout};
    use tokio_tungstenite::{
        connect_async,
        tungstenite::{
            Message as ClientMessage, Utf8Bytes,
            protocol::{CloseFrame, frame::coding::CloseCode},
        },
    };
    use tower::ServiceExt;

    use musetric_db::{OpenOptions, RecordingPiece, TakeChange, open_database};
    use musetric_dsp::{
        gap::fade,
        join::{FADE, rise},
    };

    use super::{
        HostedTake, InsertedTake, Rooms, TakeInsert, TakeRefusal, TakeStart, TakeState, TakeTap,
        channel::{HEARTBEAT, Heartbeat},
        insert_take, packet, recover_takes_as_cut,
        rooms::{Begin, TIMING, Timing},
        running::RunningTake,
        session::{Session, TakeSource},
    };
    use crate::{
        blobs::recording_area,
        recording::{TakeFormat, read_recordings, read_sounding, read_wave_blob, recover_takes},
        routes::{self, RouteState},
        storage::Storage,
        test_workspace::{Workspace, create_route_state},
        wav::create_header,
    };

    const PROJECT: &str = "
      INSERT INTO Project (id, name, sampleRate, frameCount)
      VALUES (1, 'Fixture project', 48000, 480000);
      INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'Recording 1', 1);
    ";
    const SECOND_RECORDING: &str = "
      INSERT INTO Recording (id, projectId, name, active) VALUES (2, 1, 'Recording 2', 0);
    ";
    const FRAME_COUNT: usize = 4;
    const SONG_FRAME_COUNT: usize = 8;
    const QUARTER: i16 = 8191;
    const HALF: i16 = 16383;
    const THREE_QUARTERS: i16 = 24575;
    const OWNER_TAKE: &str = "owner-take";
    const LISTENER_TAKE: &str = "listener-take";
    const SECOND_TAKE: &str = "second-take";
    const THIRD_TAKE: &str = "third-take";
    const SILENCE: Duration = Duration::from_millis(300);
    const PATIENCE: Duration = Duration::from_secs(10);
    const SHORT_WINDOW: Duration = Duration::from_secs(1);
    const LONG_WINDOW: Duration = Duration::from_secs(10);

    type ClientSocket = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    struct TestServer {
        task: JoinHandle<()>,
    }

    impl Drop for TestServer {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    async fn start_server(workspace: &Workspace, storage: Arc<Storage>) -> (String, TestServer) {
        serve_state(create_route_state(workspace, storage).await).await
    }

    async fn serve_state(state: RouteState) -> (String, TestServer) {
        let application: Router = routes::create_router(state);
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the test server should bind");
        let address = listener
            .local_addr()
            .expect("the test server should have an address");
        let server = tokio::spawn(async move {
            axum::serve(listener, application)
                .await
                .expect("the test server should stop cleanly");
        });
        (format!("ws://{address}"), TestServer { task: server })
    }

    fn realtime_url(base: &str, project_id: i64) -> String {
        format!("{base}/api/project/{project_id}/realtime")
    }

    async fn open_socket(base: &str) -> ClientSocket {
        let (socket, _) = connect_async(realtime_url(base, 1))
            .await
            .expect("the client should connect");
        socket
    }

    async fn receive_stems(socket: &mut ClientSocket) -> Value {
        let told = receive_json(socket).await;
        assert_eq!(told["type"], "project.opened");
        told["stemBlobIds"].clone()
    }

    async fn connect(base: &str) -> ClientSocket {
        let mut socket = open_socket(base).await;
        receive_stems(&mut socket).await;
        socket
    }

    fn is_beat(message: &ClientMessage) -> bool {
        match message {
            ClientMessage::Ping(_) | ClientMessage::Pong(_) => true,
            ClientMessage::Text(text) => text.as_str() == r#"{"type":"beat"}"#,
            _ => false,
        }
    }

    async fn next_data(socket: &mut ClientSocket) -> ClientMessage {
        loop {
            let received_message = socket
                .next()
                .await
                .expect("the server should send a message")
                .expect("the message should be valid");
            if !is_beat(&received_message) {
                return received_message;
            }
        }
    }

    async fn receive_data(socket: &mut ClientSocket) -> ClientMessage {
        timeout(PATIENCE, next_data(socket))
            .await
            .expect("the server should answer in time")
    }

    async fn receive_json(socket: &mut ClientSocket) -> Value {
        let ClientMessage::Text(event_text) = receive_data(socket).await else {
            panic!("the server should send a text event");
        };
        serde_json::from_str(&event_text).expect("the event should be json")
    }

    async fn receive_close(socket: &mut ClientSocket) -> (u16, String) {
        loop {
            let received_message = socket
                .next()
                .await
                .expect("the server should close the socket")
                .expect("the close frame should be valid");
            if let ClientMessage::Close(Some(frame)) = received_message {
                return (u16::from(frame.code), frame.reason.to_string());
            }
        }
    }

    async fn expect_silence(socket: &mut ClientSocket) {
        let quiet = timeout(SILENCE, next_data(socket)).await;
        assert!(quiet.is_err(), "the server should not answer");
    }

    async fn send_json(socket: &mut ClientSocket, event: Value) {
        socket
            .send(ClientMessage::Text(Utf8Bytes::from(event.to_string())))
            .await
            .expect("the realtime event should send");
    }

    async fn send_packet(socket: &mut ClientSocket, packet: Vec<u8>) {
        socket
            .send(ClientMessage::Binary(packet.into()))
            .await
            .expect("the audio packet should send");
    }

    fn start_message(session_id: &str, frame_count: usize) -> Value {
        json!({
            "type": "recording.start",
            "recordingId": 1,
            "sampleRate": 48000,
            "frameCount": frame_count,
            "latencyFrameCount": 0,
            "sessionId": session_id,
        })
    }

    fn chunk_at(start_frame: u32, offset: u32, samples: &[f32]) -> Vec<u8> {
        packet::create_chunk(start_frame, offset, samples)
            .expect("the fixture packet should fit the realtime protocol")
    }

    fn chunk(start_frame: u32, samples: &[f32]) -> Vec<u8> {
        chunk_at(start_frame, 0, samples)
    }

    async fn skip_lists(socket: &mut ClientSocket) -> Value {
        loop {
            let event = receive_json(socket).await;
            if event["type"] != "recording.list" {
                return event;
            }
        }
    }

    fn finished(session_id: &str, unsaved: bool) -> Value {
        json!({ "type": "recording.finished", "sessionId": session_id, "unsaved": unsaved, "cut": false })
    }

    fn cut(session_id: &str) -> Value {
        json!({ "type": "recording.finished", "sessionId": session_id, "unsaved": false, "cut": true })
    }

    fn held(session_id: &str) -> Value {
        json!({ "type": "recording.finished", "sessionId": session_id, "unsaved": false, "cut": false, "held": true })
    }

    async fn finish_take(owner: &mut ClientSocket, listener: &mut ClientSocket, session_id: &str) {
        send_json(owner, json!({ "type": "recording.finish" })).await;
        assert_eq!(receive_json(owner).await, finished(session_id, false));
        assert_eq!(receive_json(listener).await, finished(session_id, false));
    }

    async fn expect_changed(sockets: [&mut ClientSocket; 2], recording_id: i64) {
        for socket in sockets {
            assert_eq!(
                receive_json(socket).await,
                json!({ "type": "recording.changed", "recordingId": recording_id })
            );
            assert_eq!(receive_json(socket).await["type"], "recording.list");
        }
    }

    async fn restart_take(owner: &mut ClientSocket, session_id: &str) {
        send_json(owner, start_message(session_id, SONG_FRAME_COUNT)).await;
        let started = json!({ "type": "recording.started", "sessionId": session_id, "recordingId": 1, "tempo": 1.0, "transpose": 0, "octave": 0, "gainDb": 0.0 });
        assert_eq!(receive_json(owner).await, started);
    }

    async fn sing_packet(owner: &mut ClientSocket, packet: Vec<u8>) -> Value {
        send_packet(owner, packet).await;
        let patch = receive_json(owner).await;
        assert_eq!(patch["type"], "recording.peaksChanged");
        patch
    }

    async fn sing(owner: &mut ClientSocket, start_frame: u32, samples: &[f32]) -> Value {
        sing_packet(owner, chunk(start_frame, samples)).await
    }

    async fn commit_take(owner: &mut ClientSocket, listener: &mut ClientSocket, session_id: &str) {
        finish_take(owner, listener, session_id).await;
        expect_changed([owner, listener], 1).await;
    }

    fn stored_audio(storage: &Storage) -> musetric_db::RecordingAudio {
        storage
            .database
            .recording(1)
            .expect("the recording should be readable")
            .expect("the recording should be stored")
            .audio
            .expect("the recording should hold audio")
    }

    fn stored_pieces(storage: &Storage) -> Vec<RecordingPiece> {
        storage
            .database
            .recording_pieces(1)
            .expect("the recording pieces should be readable")
    }

    fn layout(pieces: &[RecordingPiece]) -> Vec<(i64, i64)> {
        pieces
            .iter()
            .map(|stored| (stored.song_start_frame, stored.frame_count))
            .collect()
    }

    fn read_samples(storage: &Storage, blob_id: &str) -> Vec<i16> {
        std::fs::read(musetric_db::blob_path(&storage.blobs_path, blob_id))
            .expect("the recording piece should exist")[44..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|pair| i16::from_le_bytes(*pair))
            .collect()
    }

    async fn composite(storage: &Arc<Storage>) -> Vec<i16> {
        let sounding = read_sounding(storage, 1, 1)
            .await
            .expect("the sounding pieces should be readable")
            .expect("the recording should exist");
        let mut samples = vec![0_i16; SONG_FRAME_COUNT];
        for piece in &sounding.pieces {
            let start = usize::try_from(piece.song_start_frame)
                .expect("the piece should start inside the song");
            let source = read_samples(storage, &piece.blob_id);
            let end = (start + source.len()).min(SONG_FRAME_COUNT);
            samples[start..end].copy_from_slice(&source[..end - start]);
        }
        samples
    }

    const fn over(top: i16, under: i16) -> i16 {
        top.saturating_add(under)
    }

    fn expect_laid(laid: &[i16], expected: &[i16]) {
        let near = laid.len() == expected.len()
            && laid
                .iter()
                .zip(expected)
                .all(|(sample, wanted)| (i32::from(*sample) - i32::from(*wanted)).abs() <= 64);
        assert!(near, "laid {laid:?}, expected about {expected:?}");
    }

    async fn start_recording_room(base: &str) -> (ClientSocket, ClientSocket) {
        start_recording_room_for(base, FRAME_COUNT).await
    }

    async fn start_recording_room_for(
        base: &str,
        frame_count: usize,
    ) -> (ClientSocket, ClientSocket) {
        let mut owner = connect(base).await;
        let listener = connect(base).await;
        send_json(&mut owner, start_message(OWNER_TAKE, frame_count)).await;
        assert_eq!(
            receive_json(&mut owner).await,
            json!({ "type": "recording.started", "sessionId": OWNER_TAKE, "recordingId": 1, "tempo": 1.0, "transpose": 0, "octave": 0, "gainDb": 0.0 })
        );
        (owner, listener)
    }

    #[tokio::test]
    async fn records_pcm_and_tells_every_member_of_the_saved_take() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room(&base).await;

        let samples = [-1.0_f32, 0.5, 1.0, -0.25];
        let expected_packet = chunk(0, &samples);
        send_packet(&mut owner, expected_packet.clone()).await;

        let patch = receive_json(&mut owner).await;
        assert_eq!(patch["type"], "recording.peaksChanged");
        assert_eq!(patch["startPeakIndex"], 0);
        let peaks = patch["peaks"]
            .as_array()
            .expect("the peak patch should contain values");
        assert_eq!(peaks.len(), 8);
        assert_eq!(peaks[0], -1.0);
        assert_eq!(peaks[1], -1.0);
        assert_eq!(peaks[4], 32767.0 / 32768.0);
        assert_eq!(peaks[5], 32767.0 / 32768.0);

        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 4)]);
        assert_eq!(
            read_samples(&storage, &pieces[0].blob_id),
            [-32768, HALF, 32767, -8192]
        );
    }

    #[tokio::test]
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "the fixture is short and its samples are within the 16-bit range"
    )]
    async fn stores_the_exact_bytes_of_a_take_without_a_gap() {
        const PACKET_FRAMES: usize = 1500;
        const FRAMES: usize = 20 * PACKET_FRAMES;
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, FRAMES).await;
        let voice: Vec<f32> = (0..FRAMES)
            .map(|frame| (frame * 7919 % 65_537) as f32 / 32_768.0 - 1.0)
            .collect();

        for (index, samples) in voice.chunks(PACKET_FRAMES).enumerate() {
            let offset = u32::try_from(index * PACKET_FRAMES).expect("the offset should fit");
            sing_packet(&mut owner, chunk_at(0, offset, samples)).await;
        }
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        let mut expected =
            create_header(u32::try_from(FRAMES).expect("the take should fit"), 48000);
        for sample in &voice {
            let scale = 32768.0 - f64::from(u8::from(*sample >= 0.0));
            let level = (f64::from(*sample) * scale) as i16;
            expected.extend_from_slice(&level.to_le_bytes());
        }
        let stored = std::fs::read(musetric_db::blob_path(
            &storage.blobs_path,
            &stored_pieces(&storage)[0].blob_id,
        ))
        .expect("the recording piece should exist");
        assert!(stored == expected, "the stored file differs");
    }

    async fn serve_parking(
        workspace: &Workspace,
        storage: Arc<Storage>,
        window: Duration,
    ) -> (String, TestServer, Arc<Rooms>) {
        serve_timed(workspace, storage, (window, Duration::ZERO)).await
    }

    async fn serve_holding(
        workspace: &Workspace,
        storage: Arc<Storage>,
    ) -> (String, TestServer, Arc<Rooms>) {
        serve_timed(workspace, storage, (LONG_WINDOW, LONG_WINDOW)).await
    }

    async fn serve_timed(
        workspace: &Workspace,
        storage: Arc<Storage>,
        (parking_window, hold): (Duration, Duration),
    ) -> (String, TestServer, Arc<Rooms>) {
        let mut state = create_route_state(workspace, storage).await;
        state.rooms = Arc::new(Rooms::with_timing(Timing {
            parking_window,
            hold,
            ..TIMING
        }));
        let rooms = Arc::clone(&state.rooms);
        let (base, server) = serve_state(state).await;
        (base, server, rooms)
    }

    async fn wait_for_parked(rooms: &Rooms) {
        let parked = async {
            while !rooms.holds_parked_take(1) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(Duration::from_secs(5), parked)
            .await
            .expect("the host should park the take of the dropped socket");
    }

    async fn expect_committed(socket: &mut ClientSocket, finished: Value) {
        assert_eq!(receive_json(socket).await, finished);
        assert_eq!(
            receive_json(socket).await,
            json!({ "type": "recording.changed", "recordingId": 1 })
        );
        assert_eq!(receive_json(socket).await["type"], "recording.list");
    }

    #[tokio::test]
    async fn commits_a_dropped_take_with_what_arrived_when_its_window_ends_and_calls_it_cut() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, rooms) =
            serve_parking(&workspace, Arc::clone(&storage), SHORT_WINDOW).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;

        drop(owner);
        wait_for_parked(&rooms).await;
        expect_silence(&mut listener).await;

        timeout(
            Duration::from_secs(5),
            expect_committed(&mut listener, cut(OWNER_TAKE)),
        )
        .await
        .expect("the host should commit the take once its window ends");
        assert_eq!(layout(&stored_pieces(&storage)), [(0, 4)]);
        assert_eq!(
            composite(&storage).await,
            [HALF, HALF, HALF, HALF, 0, 0, 0, 0]
        );
        let mut back = connect(&base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;
        assert_eq!(receive_json(&mut back).await, cut(OWNER_TAKE));
    }

    async fn serve_a_parked_take(
        workspace: &Workspace,
    ) -> (String, TestServer, Arc<Rooms>, Arc<Storage>) {
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, server, rooms) =
            serve_parking(workspace, Arc::clone(&storage), LONG_WINDOW).await;
        let mut dropped = connect(&base).await;
        restart_take(&mut dropped, OWNER_TAKE).await;
        sing(&mut dropped, 0, &[0.25; 4]).await;
        drop(dropped);
        wait_for_parked(&rooms).await;
        (base, server, rooms, storage)
    }

    #[tokio::test]
    async fn stores_every_frame_once_across_a_drop_and_a_resume() {
        let workspace = Workspace::new();
        let (base, _server, _, storage) = serve_a_parked_take(&workspace).await;
        let mut resumed = connect(&base).await;
        send_json(
            &mut resumed,
            json!({ "type": "recording.resume", "sessionId": OWNER_TAKE }),
        )
        .await;

        assert_eq!(
            receive_json(&mut resumed).await,
            json!({
                "type": "recording.resumed",
                "sessionId": OWNER_TAKE,
                "recordingId": 1,
                "octave": 0,
                "runs": [{ "startFrame": 0, "frameCount": 4, "shift": 0 }],
            })
        );
        sing_packet(&mut resumed, chunk_at(0, 2, &[0.25; 2])).await;
        sing_packet(&mut resumed, chunk_at(0, 4, &[0.5; 4])).await;
        send_json(&mut resumed, json!({ "type": "recording.finish" })).await;
        expect_committed(&mut resumed, finished(OWNER_TAKE, false)).await;
        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 8)]);
        assert_eq!(
            read_samples(&storage, &pieces[0].blob_id),
            [QUARTER, QUARTER, QUARTER, QUARTER, HALF, HALF, HALF, HALF]
        );
    }

    #[tokio::test]
    async fn gives_a_take_to_its_page_that_comes_back_before_the_host_lost_it() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, _) = serve_parking(&workspace, Arc::clone(&storage), LONG_WINDOW).await;
        let mut singing = connect(&base).await;
        restart_take(&mut singing, OWNER_TAKE).await;
        sing(&mut singing, 0, &[0.25; 2]).await;

        let mut silent = Vec::new();
        for (sung, sample) in [(2, 0.5), (4, 0.25), (6, 0.5)] {
            silent.push(replace(&mut singing, connect(&base).await));
            let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
            send_json(&mut singing, resume).await;
            let resumed = receive_json(&mut singing).await;
            assert_eq!(resumed["type"], "recording.resumed", "{resumed}");
            let held = json!([{ "startFrame": 0, "frameCount": sung, "shift": 0 }]);
            assert_eq!(resumed["runs"], held);
            sing_packet(&mut singing, chunk_at(0, sung, &[sample; 2])).await;
        }

        send_json(&mut singing, json!({ "type": "recording.finish" })).await;
        expect_committed(&mut singing, finished(OWNER_TAKE, false)).await;
        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 8)]);
        assert_eq!(
            read_samples(&storage, &pieces[0].blob_id),
            [QUARTER, QUARTER, HALF, HALF, QUARTER, QUARTER, HALF, HALF]
        );
    }

    #[tokio::test]
    async fn lets_a_page_wait_for_a_parked_take_from_the_moment_it_is_claimed() {
        let workspace = Workspace::new();
        let (_, _server, rooms, _) = serve_a_parked_take(&workspace).await;

        let claimed = rooms.claim_parked(1);

        assert!(claimed.is_some(), "the take should be claimed");
        let singer = rooms.name_member();
        assert_eq!(rooms.begin_session(1, singer), Begin::Saving);
    }

    #[tokio::test]
    async fn leaves_a_parked_take_to_the_page_that_took_it_over() {
        let workspace = Workspace::new();
        let (_, _server, rooms, _) = serve_a_parked_take(&workspace).await;
        let (first, take) = rooms.claim_parked(1).expect("the take is parked");
        let next = rooms.name_member();
        let _released = rooms.park((1, next), *take, tokio::time::Instant::now());

        assert!(rooms.unpark(1, first).is_none(), "it is another page's");
        assert!(rooms.unpark(1, next).is_some(), "it is this page's");
    }

    #[tokio::test]
    async fn commits_a_parked_take_before_a_new_one_and_keeps_both() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, rooms) =
            serve_parking(&workspace, Arc::clone(&storage), LONG_WINDOW).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 2]).await;

        drop(owner);
        wait_for_parked(&rooms).await;
        send_json(
            &mut listener,
            start_message(LISTENER_TAKE, SONG_FRAME_COUNT),
        )
        .await;

        expect_committed(&mut listener, cut(OWNER_TAKE)).await;
        assert_eq!(
            receive_json(&mut listener).await,
            json!({ "type": "recording.started", "sessionId": LISTENER_TAKE, "recordingId": 1, "tempo": 1.0, "transpose": 0, "octave": 0, "gainDb": 0.0 })
        );
        sing(&mut listener, 4, &[0.5; 2]).await;
        send_json(&mut listener, json!({ "type": "recording.finish" })).await;
        expect_committed(&mut listener, finished(LISTENER_TAKE, false)).await;
        assert_eq!(layout(&stored_pieces(&storage)), [(0, 2), (4, 2)]);
        assert_eq!(
            composite(&storage).await,
            [QUARTER, QUARTER, 0, 0, HALF, HALF, 0, 0]
        );
        let mut back = connect(&base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;
        assert_eq!(receive_json(&mut back).await, cut(OWNER_TAKE));
    }

    #[tokio::test]
    async fn refuses_a_new_take_while_a_dropped_one_still_holds_the_project() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, rooms) = serve_holding(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 2]).await;

        drop(owner);
        wait_for_parked(&rooms).await;
        let start = start_message(LISTENER_TAKE, SONG_FRAME_COUNT);
        send_json(&mut listener, start).await;
        assert_eq!(receive_json(&mut listener).await, held(LISTENER_TAKE));

        let hosted = start_hosted_take(&rooms, &storage);
        while hosted.state() == TakeState::Opening {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert_eq!(hosted.state(), TakeState::Refused(TakeRefusal::Held));
        assert!(rooms.holds_parked_take(1), "the dropped take stays open");
    }

    #[tokio::test]
    async fn stores_the_whole_take_of_a_page_that_ends_it_and_is_gone() {
        const PACKETS: u32 = 3;
        const PACKET_FRAMES: u32 = 2400;
        let frames = PACKETS * PACKET_FRAMES;
        let song = usize::try_from(frames).expect("the song should fit");
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, _) = serve_holding(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, song).await;

        for packet in 0..PACKETS {
            let samples = [0.5; PACKET_FRAMES as usize];
            sing_packet(&mut owner, chunk_at(0, packet * PACKET_FRAMES, &samples)).await;
        }
        send_json(&mut owner, json!({ "type": "recording.finish" })).await;
        owner.close(None).await.expect("the socket should close");
        drop(owner);

        expect_committed(&mut listener, finished(OWNER_TAKE, false)).await;
        assert_eq!(layout(&stored_pieces(&storage)), [(0, i64::from(frames))]);
        restart_take(&mut listener, LISTENER_TAKE).await;
    }

    #[tokio::test]
    async fn stores_the_take_of_a_page_that_goes_away_at_once_and_calls_it_cut() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, _) = serve_holding(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;

        let away = CloseFrame {
            code: CloseCode::Away,
            reason: Utf8Bytes::default(),
        };
        owner
            .close(Some(away))
            .await
            .expect("the socket should close");
        drop(owner);

        let committed = expect_committed(&mut listener, cut(OWNER_TAKE));
        timeout(Duration::from_secs(5), committed)
            .await
            .expect("the host should not hold the take of a page that went away");
        assert_eq!(layout(&stored_pieces(&storage)), [(0, 4)]);
        restart_take(&mut listener, LISTENER_TAKE).await;
    }

    #[tokio::test]
    async fn holds_the_take_of_a_page_that_closes_its_socket_and_does_not_go_away() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, rooms) = serve_holding(&workspace, storage).await;
        let (mut owner, _listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;

        owner.close(None).await.expect("the socket should close");
        drop(owner);
        wait_for_parked(&rooms).await;

        let mut back = connect(&base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;
        assert_eq!(receive_json(&mut back).await["type"], "recording.resumed");
    }

    #[tokio::test]
    async fn remembers_a_cut_take_after_the_host_restarts() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, server, rooms) =
            serve_parking(&workspace, Arc::clone(&storage), LONG_WINDOW).await;
        let (mut owner, _listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        drop(owner);
        wait_for_parked(&rooms).await;

        timeout(Duration::from_secs(5), rooms.close())
            .await
            .expect("the host should close in time");
        drop(server);
        let (restarted, _server, _) =
            serve_parking(&workspace, Arc::clone(&storage), LONG_WINDOW).await;

        expect_cut_on_resume(&restarted, &storage).await;
    }

    async fn open_session(storage: &Arc<Storage>, format: TakeFormat) -> Session {
        let start = TakeStart {
            take_id: OWNER_TAKE.to_owned(),
            recording_id: 1,
            format,
        };
        let running = Arc::new(RunningTake::create(1, start));
        Session::create(storage, running, TakeSource::Microphone)
            .await
            .expect("the take should open")
    }

    async fn open_left_take(storage: &Arc<Storage>) -> Session {
        let format = TakeFormat {
            sample_rate: 48000,
            frame_count: 8,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: false,
        };
        open_session(storage, format).await
    }

    async fn expect_cut_on_resume(base: &str, storage: &Arc<Storage>) {
        let mut back = connect(base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;

        assert_eq!(receive_json(&mut back).await, cut(OWNER_TAKE));
        assert_eq!(
            composite(storage).await,
            [HALF, HALF, HALF, HALF, 0, 0, 0, 0]
        );
    }

    #[tokio::test]
    async fn calls_a_take_cut_that_the_host_saved_after_it_crashed() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut crashed = open_left_take(&storage).await;
        crashed
            .write_chunk(0, 0, &[0.5; 4])
            .await
            .expect("the chunk should reach the disk");
        drop(crashed);

        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        recover_takes_as_cut(&state.rooms, &storage).await;
        let (base, _server) = serve_state(state).await;

        expect_cut_on_resume(&base, &storage).await;
    }

    fn serve_beating(state: &mut RouteState, hold: Duration) -> Arc<Rooms> {
        state.rooms = Arc::new(Rooms::with_timing(Timing {
            heartbeat: Heartbeat {
                interval: Duration::from_millis(100),
                silence: Duration::from_secs(1),
            },
            parking_window: LONG_WINDOW,
            hold,
        }));
        Arc::clone(&state.rooms)
    }

    #[tokio::test]
    async fn beats_to_a_page_while_its_start_waits_for_a_save() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let mut state = create_route_state(&workspace, workspace.create_storage()).await;
        let rooms = serve_beating(&mut state, Duration::ZERO);
        let (base, _server) = serve_state(state).await;
        let editor = rooms.begin_edit(1).expect("the project should be free");
        let mut page = connect(&base).await;
        send_json(&mut page, start_message(OWNER_TAKE, FRAME_COUNT)).await;

        let mut beats = 0;
        let waited = tokio::time::Instant::now();
        while waited.elapsed() < Duration::from_secs(2) {
            let heard = timeout(Duration::from_millis(500), page.next())
                .await
                .expect("the host should beat while the start waits")
                .expect("the socket should stay open")
                .expect("the beat should be valid");
            assert!(is_beat(&heard), "the start should wait, not send {heard:?}");
            beats += 1;
        }
        rooms.end_session(1, editor);

        assert!(beats >= 10, "the host beat {beats} times");
        assert_eq!(receive_json(&mut page).await["type"], "recording.started");
    }

    #[tokio::test]
    async fn gives_a_page_its_take_at_once_from_a_socket_that_still_answers() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let mut state = create_route_state(&workspace, workspace.create_storage()).await;
        serve_beating(&mut state, LONG_WINDOW);
        let (base, _server) = serve_state(state).await;
        let mut old = connect(&base).await;
        restart_take(&mut old, OWNER_TAKE).await;
        sing(&mut old, 0, &[0.25; 2]).await;
        let answering = tokio::spawn(old.for_each(|_| std::future::ready(())));

        let mut back = connect(&base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;
        let resumed = timeout(Duration::from_millis(500), receive_json(&mut back))
            .await
            .expect("the take should come back before the old socket falls silent");
        answering.abort();

        assert_eq!(resumed["type"], "recording.resumed", "{resumed}");
    }

    #[tokio::test]
    async fn gives_a_page_back_its_take_that_a_connection_it_left_opened() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let rooms = serve_beating(&mut state, LONG_WINDOW);
        let (base, _server) = serve_state(state).await;
        let editor = rooms.begin_edit(1).expect("the project should be free");
        let mut left = connect(&base).await;
        send_json(&mut left, start_message(OWNER_TAKE, SONG_FRAME_COUNT)).await;
        tokio::time::sleep(Duration::from_millis(300)).await;
        drop(left);
        rooms.end_session(1, editor);
        wait_for_parked(&rooms).await;

        let mut back = connect(&base).await;
        send_json(&mut back, start_message(OWNER_TAKE, SONG_FRAME_COUNT)).await;

        assert_eq!(
            receive_json(&mut back).await["type"],
            "recording.started",
            "the take is the page's own"
        );
        sing(&mut back, 0, &[0.5; 4]).await;
        send_json(&mut back, json!({ "type": "recording.finish" })).await;
        expect_committed(&mut back, finished(OWNER_TAKE, false)).await;
        assert_eq!(
            composite(&storage).await,
            [HALF, HALF, HALF, HALF, 0, 0, 0, 0]
        );
    }

    #[tokio::test]
    async fn tells_the_stems_of_its_song_on_every_opening() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let hear_stems = async || receive_stems(&mut open_socket(&base).await).await;
        assert_eq!(hear_stems().await, json!({}));

        workspace.seed(
            "INSERT INTO AudioMaster (projectId, type, blobId) VALUES
             (1, 'lead', 'first-lead'), (1, 'backing', 'backing'),
             (1, 'instrumental', 'instrumental'), (1, 'source', 'source');",
        );
        let stems =
            json!({ "lead": "first-lead", "backing": "backing", "instrumental": "instrumental" });
        assert_eq!(hear_stems().await, stems);

        workspace.seed("UPDATE AudioMaster SET blobId = 'second-lead' WHERE type = 'lead';");
        assert_eq!(hear_stems().await["lead"], "second-lead");
    }

    #[tokio::test]
    async fn beats_to_a_quiet_page() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let mut page = connect(&base).await;

        let heard = timeout(Duration::from_secs(2), page.next())
            .await
            .expect("the host should beat within a second")
            .expect("the socket should stay open")
            .expect("the beat should be valid");

        assert!(is_beat(&heard), "the host should beat, not send {heard:?}");
        assert!(
            matches!(heard, ClientMessage::Text(_)),
            "the beat is an event the page sees"
        );
    }

    #[tokio::test]
    async fn recovers_a_take_staged_before_a_crash_when_the_host_starts() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut crashed = open_left_take(&storage).await;
        for (start_frame, offset, samples) in
            [(0, 0, [0.25; 2]), (4, 0, [0.5; 2]), (4, 2, [0.5; 2])]
        {
            crashed
                .write_chunk(start_frame, offset, &samples)
                .await
                .expect("the chunk should reach the disk");
        }
        drop(crashed);

        recover_takes(&storage).await;

        assert_eq!(layout(&stored_pieces(&storage)), [(0, 2), (4, 4)]);
        assert_eq!(
            composite(&storage).await,
            [QUARTER, QUARTER, 0, 0, HALF, HALF, HALF, HALF]
        );
        assert!(!recording_area(&storage.work_path, 1).exists());
    }

    const NOTE_RATE: f64 = 48_000.0;
    const NOTE_HERTZ: f64 = 240.0;
    const NOTE_PERIOD: usize = 200;
    const NOTE_PERIOD_FRAMES: f64 = 200.0;
    const NOTE_LEVEL: f64 = 0.25;
    const NOTE_SONG: usize = 24_000;

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "a test note lasts half a second"
    )]
    fn note_at(song_frame: i64) -> f32 {
        let phase = std::f64::consts::TAU * NOTE_HERTZ * song_frame as f64 / NOTE_RATE;
        (NOTE_LEVEL * libm::sin(phase)) as f32
    }

    fn frame_at(frame: usize) -> i64 {
        i64::try_from(frame).expect("a test note lasts half a second")
    }

    fn sung_run(from: usize, frames: usize) -> Vec<f32> {
        sung_late_run(from, frames, 0)
    }

    fn sung_late_run(from: usize, frames: usize, delay: usize) -> Vec<f32> {
        let reach = frames.min(FADE);
        let closing = frames - reach;
        (0..frames)
            .map(|frame| {
                let falling = frame.checked_sub(closing).map_or(1.0, |into| {
                    fade(
                        i64::try_from(into).expect("a fade is short"),
                        i64::try_from(reach).expect("a fade is short"),
                    )
                });
                note_at(frame_at(from + frame) - frame_at(delay)) * rise(frame) * falling
            })
            .collect()
    }

    async fn sing_note(owner: &mut ClientSocket, from: usize, frames: usize) {
        let start = u32::try_from(from).expect("a run starts inside the song");
        sing(owner, start, &sung_run(from, frames)).await;
    }

    async fn composite_of(storage: &Arc<Storage>, frames: usize) -> Vec<i16> {
        let sounding = read_sounding(storage, 1, 1)
            .await
            .expect("the sounding pieces should be readable")
            .expect("the recording should exist");
        let mut samples = vec![0_i16; frames];
        for piece in &sounding.pieces {
            let start = usize::try_from(piece.song_start_frame)
                .expect("the piece should start inside the song");
            let source = read_samples(storage, &piece.blob_id);
            let end = (start + source.len()).min(frames);
            samples[start..end].copy_from_slice(&source[..end - start]);
        }
        samples
    }

    fn expect_note_through(laid: &[i16], join: usize) {
        let own = NOTE_LEVEL / std::f64::consts::SQRT_2;
        let around = join - 4 * NOTE_PERIOD..join + 3 * NOTE_PERIOD;
        for from in around.clone().step_by(8) {
            let period = &laid[from..from + NOTE_PERIOD];
            let energy: f64 = period
                .iter()
                .map(|sample| (f64::from(*sample) / 32768.0).powi(2))
                .sum();
            let level = (energy / NOTE_PERIOD_FRAMES).sqrt();
            let off = 20.0 * libm::log10(level / own);
            assert!(
                off.abs() <= 1.0,
                "the note at {from} is {off:.2} dB off its own level around {join}"
            );
        }
        let own_step = 2.0 * NOTE_LEVEL * libm::sin(std::f64::consts::PI * NOTE_HERTZ / NOTE_RATE);
        let step = laid[around]
            .windows(2)
            .map(|pair| f64::from((i32::from(pair[1]) - i32::from(pair[0])).unsigned_abs()))
            .fold(0.0, f64::max)
            / 32768.0;
        assert!(
            step <= own_step + 3.0 / 32768.0,
            "a step of {step:.5} around {join}, the note's own is {own_step:.5}"
        );
    }

    #[tokio::test]
    async fn keeps_the_level_of_a_note_where_a_run_ends_inside_earlier_audio() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing_note(&mut owner, 2_000, 18_000).await;
        sing_note(&mut owner, 6_000, 6_000).await;
        sing_note(&mut owner, 9_000, 300).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        let laid = composite_of(&storage, NOTE_SONG).await;
        for join in [6_000, 9_000, 9_300, 12_000] {
            expect_note_through(&laid, join);
        }
    }

    #[tokio::test]
    async fn keeps_the_level_of_a_note_through_a_landing_on_an_earlier_take() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing_note(&mut owner, 2_000, 18_000).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing_note(&mut owner, 6_000, 6_000).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;

        let laid = composite_of(&storage, NOTE_SONG).await;
        for join in [6_000, 12_000] {
            expect_note_through(&laid, join);
        }
    }

    const STOP_TAP: usize = 12_000;

    fn stopped_run(from: usize, frames: usize) -> Vec<f32> {
        let mut samples = sung_run(from, frames);
        samples[STOP_TAP - from..].fill(0.0);
        samples
    }

    async fn sing_stopped(owner: &mut ClientSocket, from: usize, frames: usize) {
        let start = u32::try_from(from).expect("a run starts inside the song");
        sing(owner, start, &stopped_run(from, frames)).await;
    }

    fn tap_of(from: usize) -> TakeTap {
        TakeTap {
            start_frame: u32::try_from(from).expect("a run starts inside the song"),
            offset: u32::try_from(STOP_TAP - from).expect("the tap lies inside the run"),
        }
    }

    async fn stop_take(
        owner: &mut ClientSocket,
        listener: &mut ClientSocket,
        session_id: &str,
        from: usize,
    ) {
        let tapped = json!({ "startFrame": from, "offset": STOP_TAP - from });
        send_json(owner, json!({ "type": "recording.finish", "tap": tapped })).await;
        assert_eq!(receive_json(owner).await, finished(session_id, false));
        assert_eq!(receive_json(listener).await, finished(session_id, false));
        expect_changed([owner, listener], 1).await;
    }

    #[tokio::test]
    async fn ends_a_take_stopped_over_earlier_audio_where_stop_was_heard() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing_note(&mut owner, 2_000, 18_000).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing_stopped(&mut owner, 6_000, 9_000).await;
        stop_take(&mut owner, &mut listener, SECOND_TAKE, 6_000).await;

        let laid = composite_of(&storage, NOTE_SONG).await;
        for join in [6_000, STOP_TAP, 13_500, 15_000] {
            expect_note_through(&laid, join);
        }
    }

    #[tokio::test]
    async fn keeps_the_tail_of_a_take_stopped_over_silence_to_the_cursor() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing_stopped(&mut owner, 6_000, 9_000).await;
        stop_take(&mut owner, &mut listener, OWNER_TAKE, 6_000).await;

        assert_eq!(layout(&stored_pieces(&storage)), [(6_000, 9_000)]);
    }

    #[tokio::test]
    async fn ends_a_take_left_on_the_disk_where_stop_was_heard() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut take = open_session(&storage, note_format()).await;
        take.write_chunk(2_000, 0, &sung_run(2_000, 18_000))
            .await
            .expect("the run should reach the disk");
        take.write_chunk(6_000, 0, &stopped_run(6_000, 9_000))
            .await
            .expect("the run should reach the disk");
        take.end_at_tap(tap_of(6_000))
            .await
            .expect("the tap should reach the disk");
        drop(take);

        recover_takes(&storage).await;

        let laid = composite_of(&storage, NOTE_SONG).await;
        for join in [STOP_TAP, 13_500, 15_000] {
            expect_note_through(&laid, join);
        }
    }

    const DELAYS: [usize; 4] = [0, 12, 100, 187];

    async fn sing_late_note(
        owner: &mut ClientSocket,
        (run, from): (usize, usize),
        frames: usize,
        delay: usize,
    ) -> i64 {
        let start = u32::try_from(from).expect("a run starts inside the song");
        sing(owner, start, &sung_late_run(from, frames, delay)).await;
        if delay.is_multiple_of(NOTE_PERIOD) {
            return 0;
        }
        let moved = receive_json(owner).await;
        assert_eq!(moved["type"], "recording.runMoved");
        assert_eq!(moved["run"], json!(run));
        assert_eq!(moved["startFrame"], json!(from));
        moved["shift"]
            .as_i64()
            .expect("a shift is a whole number of frames")
    }

    fn expect_in_phase(shift: i64, delay: usize) {
        let period = i64::try_from(NOTE_PERIOD).expect("a period is short");
        let late = i64::try_from(delay).expect("a delay is short");
        assert!(
            shift.abs() <= period / 2 + 1,
            "a run sung {delay} frames late moved {shift}, past half a period"
        );
        assert_eq!(
            (shift + late)
                .rem_euclid(period)
                .min((-shift - late).rem_euclid(period)),
            0,
            "a run sung {delay} frames late moved {shift}, out of phase"
        );
    }

    fn landed_at(from: usize, shift: i64) -> usize {
        usize::try_from(i64::try_from(from).expect("a run starts inside the song") + shift)
            .expect("a moved run starts inside the song")
    }

    #[tokio::test]
    async fn moves_a_run_into_phase_with_the_take_it_lands_on() {
        for delay in DELAYS {
            let workspace = Workspace::new();
            workspace.seed(PROJECT);
            let storage = workspace.create_storage();
            let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
            let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
            sing_note(&mut owner, 2_000, 10_000).await;
            let shift = sing_late_note(&mut owner, (1, 8_000), 12_000, delay).await;
            commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

            expect_in_phase(shift, delay);
            let laid = composite_of(&storage, NOTE_SONG).await;
            expect_note_through(&laid, landed_at(8_000, shift));
        }
    }

    #[tokio::test]
    async fn moves_a_run_into_phase_with_an_earlier_take_it_lands_on() {
        for delay in DELAYS {
            let workspace = Workspace::new();
            workspace.seed(PROJECT);
            let storage = workspace.create_storage();
            let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
            let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
            sing_note(&mut owner, 2_000, 8_000).await;
            commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
            restart_take(&mut owner, SECOND_TAKE).await;
            let shift = sing_late_note(&mut owner, (0, 6_000), 12_000, delay).await;
            commit_take(&mut owner, &mut listener, SECOND_TAKE).await;

            expect_in_phase(shift, delay);
            let laid = composite_of(&storage, NOTE_SONG).await;
            expect_note_through(&laid, landed_at(6_000, shift));
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "a test room lasts half a second"
    )]
    fn room_run(from: usize, frames: usize) -> Vec<f32> {
        let hums = [(61.0, 0.0), (97.0, 1.0), (143.0, 4.0), (171.0, 9.0)];
        (from..from + frames)
            .map(|frame| {
                let seconds = frame as f64 / NOTE_RATE;
                let sound: f64 = hums
                    .iter()
                    .map(|(hertz, turned)| {
                        libm::sin(std::f64::consts::TAU * hertz * seconds + turned)
                    })
                    .sum();
                (0.002 * sound) as f32
            })
            .collect()
    }

    #[tokio::test]
    async fn keeps_a_take_of_a_room_in_place_over_an_earlier_one() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing(&mut owner, 2_000, &room_run(2_000, 18_000)).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 6_000, &room_run(9_468, 9_000)).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;

        let pieces = stored_pieces(&storage);
        let starts: Vec<i64> = pieces.iter().map(|piece| piece.song_start_frame).collect();
        assert_eq!(
            starts,
            [2_000, 6_000],
            "the room stays where it was recorded"
        );
    }

    #[tokio::test]
    async fn keeps_a_run_that_lands_near_the_start_of_the_song_inside_it() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, NOTE_SONG).await;
        sing_note(&mut owner, 0, 8_000).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        let shift = sing_late_note(&mut owner, (0, 40), 6_000, 90).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;

        assert_eq!(shift, -40, "the run moves no further back than the song");
        let sounding = read_sounding(&storage, 1, 1)
            .await
            .expect("the sounding pieces should be readable")
            .expect("the recording should exist");
        assert!(
            sounding
                .pieces
                .iter()
                .all(|piece| piece.song_start_frame >= 0),
            "every piece starts inside the song"
        );
    }

    fn note_format() -> TakeFormat {
        TakeFormat {
            frame_count: i64::try_from(NOTE_SONG).expect("the song is short"),
            ..song_format()
        }
    }

    #[tokio::test]
    async fn keeps_where_a_run_moved_in_a_take_left_on_the_disk() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut take = open_session(&storage, note_format()).await;
        for (from, frames, delay) in [(2_000, 10_000, 0), (8_000, 12_000, 50)] {
            let start = u32::try_from(from).expect("a run starts inside the song");
            take.write_chunk(start, 0, &sung_late_run(from, frames, delay))
                .await
                .expect("the run should reach the disk");
        }
        assert_eq!(take.held_runs()[1].shift, -50, "the landing moves");
        drop(take);

        recover_takes(&storage).await;

        expect_note_through(&composite_of(&storage, NOTE_SONG).await, 7_950);
    }

    #[tokio::test]
    async fn lays_a_loop_try_where_it_was_sung_over_earlier_audio() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut take = open_session(&storage, note_format()).await;
        take.write_chunk(2_000, 0, &sung_run(2_000, 10_000))
            .await
            .expect("the run should reach the disk");
        take.finish(&storage)
            .await
            .expect("the take should be saved");
        let rooms = Rooms::create();
        let sung = sung_late_run(8_000, 3_000, 50);
        let inserted = InsertedTake {
            id: SECOND_TAKE.to_owned(),
            format: note_format(),
            start_frame: 8_000,
            moved_frames: 0,
            samples: sung.clone(),
            played: Vec::new(),
        };

        let outcome = insert_take(&rooms, &storage, (1, 1), inserted).await;

        assert_eq!(outcome.ok(), Some(TakeInsert::Inserted));
        let laid = composite_of(&storage, NOTE_SONG).await;
        for frame in 1_000..1_400 {
            let stored = f64::from(laid[8_000 + frame]) / 32768.0;
            assert!(
                (stored - f64::from(sung[frame])).abs() < 2.0 / 32768.0,
                "the try lies where it was sung at {frame}"
            );
        }
    }

    #[tokio::test]
    async fn keeps_a_run_whole_where_a_later_run_goes_on_from_its_end() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut take = open_left_take(&storage).await;
        for (start_frame, samples) in [(0, [0.5; 4]), (4, [0.25; 4])] {
            take.write_chunk(start_frame, 0, &samples)
                .await
                .expect("the chunk should reach the disk");
        }
        drop(take);

        recover_takes(&storage).await;

        assert_eq!(
            composite(&storage).await,
            [HALF, HALF, HALF, HALF, QUARTER, QUARTER, QUARTER, QUARTER]
        );
    }

    #[tokio::test]
    async fn refuses_a_second_recorder_while_the_first_one_records() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let (mut owner, mut listener) = start_recording_room(&base).await;

        send_json(&mut listener, start_message(LISTENER_TAKE, FRAME_COUNT)).await;
        assert_eq!(
            receive_json(&mut listener).await,
            finished(LISTENER_TAKE, false)
        );

        send_packet(&mut listener, chunk(0, &[0.5_f32])).await;
        expect_silence(&mut listener).await;
        expect_silence(&mut owner).await;

        send_json(&mut listener, json!({ "type": "recording.finish" })).await;
        assert_eq!(
            receive_json(&mut listener).await,
            finished(LISTENER_TAKE, false)
        );

        send_json(&mut owner, json!({ "type": "recording.finish" })).await;
        assert_eq!(receive_json(&mut owner).await, finished(OWNER_TAKE, false));
    }

    #[tokio::test]
    async fn refuses_a_packet_that_arrives_before_the_recording_starts() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let mut lonely = connect(&base).await;

        send_packet(&mut lonely, chunk(0, &[0.5_f32])).await;

        assert_eq!(
            receive_close(&mut lonely).await,
            (
                1003,
                "Recording packet must follow recording start".to_owned()
            )
        );
    }

    #[tokio::test]
    async fn skips_a_packet_that_starts_past_the_recorded_frames() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let (mut owner, _listener) = start_recording_room(&base).await;

        send_packet(&mut owner, chunk(64, &[0.5_f32])).await;
        expect_silence(&mut owner).await;

        let patch = sing(&mut owner, 0, &[0.25_f32]).await;
        assert_eq!(patch["startPeakIndex"], 0);
    }

    #[tokio::test]
    async fn reuses_the_frames_the_first_recording_reserved() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room(&base).await;

        finish_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let reserved = stored_audio(&storage);

        send_json(&mut owner, start_message(SECOND_TAKE, FRAME_COUNT * 2)).await;
        assert_eq!(
            receive_json(&mut owner).await,
            json!({ "type": "recording.started", "sessionId": SECOND_TAKE, "recordingId": 1, "tempo": 1.0, "transpose": 0, "octave": 0, "gainDb": 0.0 })
        );

        let samples = [0.25_f32; FRAME_COUNT * 2];
        send_packet(&mut owner, chunk(0, &samples)).await;

        let reused = stored_audio(&storage);
        assert_eq!(reused.wave_blob_id, reserved.wave_blob_id);
        assert_eq!(
            usize::try_from(reused.frame_count).expect("the frame count should be positive"),
            FRAME_COUNT
        );
    }

    async fn sing_a_take_before(owner: &mut ClientSocket, listener: &mut ClientSocket, next: &str) {
        sing(owner, 0, &[0.25; 4]).await;
        commit_take(owner, listener, OWNER_TAKE).await;
        restart_take(owner, next).await;
    }

    #[tokio::test]
    async fn keeps_every_take_in_a_file_of_its_own() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 4]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let first = stored_pieces(&storage)[0].blob_id.clone();
        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 2, &[0.5; 4]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        restart_take(&mut owner, THIRD_TAKE).await;
        sing(&mut owner, 6, &[0.75; 2]).await;
        commit_take(&mut owner, &mut listener, THIRD_TAKE).await;

        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 2), (2, 4), (6, 2)]);
        assert!(pieces.iter().all(|stored| stored.blob_id != first));
        let takes: Vec<&str> = pieces
            .iter()
            .map(|stored| stored.take.id.as_str())
            .collect();
        assert_eq!(takes, [OWNER_TAKE, SECOND_TAKE, THIRD_TAKE]);
        let crossed = over(HALF, QUARTER);
        expect_laid(
            &read_samples(&storage, &pieces[1].blob_id),
            &[crossed, crossed, HALF, HALF],
        );
        expect_laid(
            &composite(&storage).await,
            &[
                QUARTER,
                QUARTER,
                crossed,
                crossed,
                HALF,
                HALF,
                THREE_QUARTERS,
                THREE_QUARTERS,
            ],
        );
    }

    #[tokio::test]
    async fn records_takes_one_after_another() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        let mut listener = connect(&base).await;
        restart_take(&mut owner, OWNER_TAKE).await;
        sing(&mut owner, 2, &[0.25; 2]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 6, &[0.5; 2]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;

        assert_eq!(layout(&stored_pieces(&storage)), [(2, 2), (6, 2)]);
        assert_eq!(
            composite(&storage).await,
            [0, 0, QUARTER, QUARTER, 0, 0, HALF, HALF]
        );
    }

    #[tokio::test]
    async fn keeps_recording_when_the_file_of_an_earlier_take_is_missing() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing_a_take_before(&mut owner, &mut listener, SECOND_TAKE).await;
        sing(&mut owner, 4, &[0.5; 2]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        let lost = &stored_pieces(&storage)[0].blob_id;
        std::fs::remove_file(musetric_db::blob_path(&storage.blobs_path, lost))
            .expect("the file should be removable");

        restart_take(&mut owner, THIRD_TAKE).await;
        sing(&mut owner, 6, &[0.75; 2]).await;
        commit_take(&mut owner, &mut listener, THIRD_TAKE).await;

        assert_eq!(layout(&stored_pieces(&storage)), [(4, 2), (6, 2)]);
        assert_eq!(
            composite(&storage).await,
            [0, 0, 0, 0, HALF, HALF, THREE_QUARTERS, THREE_QUARTERS]
        );
    }

    #[tokio::test]
    async fn stores_a_slow_take_raw_with_its_tempo() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        let mut listener = connect(&base).await;
        let mut start = start_message(OWNER_TAKE, SONG_FRAME_COUNT);
        start["tempo"] = json!(0.5);
        send_json(&mut owner, start).await;
        let started = json!({ "type": "recording.started", "sessionId": OWNER_TAKE, "recordingId": 1, "tempo": 0.5, "transpose": 0, "octave": 0, "gainDb": 0.0 });
        assert_eq!(receive_json(&mut owner).await, started);

        let samples = [0.5_f32; SONG_FRAME_COUNT * 2 + 2];
        send_packet(&mut owner, chunk(0, &samples)).await;
        let patch = receive_json(&mut owner).await;
        assert_eq!(patch["type"], "recording.peaksChanged");
        finish_take(&mut owner, &mut listener, OWNER_TAKE).await;
        expect_changed([&mut owner, &mut listener], 1).await;

        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 16)]);
        assert!((pieces[0].take.tempo - 0.5).abs() < f64::EPSILON);
        assert_eq!(read_samples(&storage, &pieces[0].blob_id), [HALF; 16]);
    }

    #[tokio::test]
    async fn stores_a_transposed_take_raw_with_its_key_and_octave() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        let mut listener = connect(&base).await;
        let mut start = start_message(OWNER_TAKE, SONG_FRAME_COUNT);
        start["transpose"] = json!(12);
        start["octave"] = json!(-1);
        send_json(&mut owner, start).await;
        let started = json!({ "type": "recording.started", "sessionId": OWNER_TAKE, "recordingId": 1, "tempo": 1.0, "transpose": 12, "octave": -1, "gainDb": 0.0 });
        assert_eq!(receive_json(&mut owner).await, started);

        let samples = [0.5_f32; SONG_FRAME_COUNT];
        send_packet(&mut owner, chunk(0, &samples)).await;
        let patch = receive_json(&mut owner).await;
        assert_eq!(patch["type"], "recording.peaksChanged");
        finish_take(&mut owner, &mut listener, OWNER_TAKE).await;
        expect_changed([&mut owner, &mut listener], 1).await;

        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 8)]);
        assert_eq!(pieces[0].take.transpose, 12);
        assert_eq!(pieces[0].take.octave, -1);
        assert_eq!(
            read_samples(&storage, &pieces[0].blob_id),
            [HALF; SONG_FRAME_COUNT]
        );
    }

    #[tokio::test]
    async fn shows_a_running_take_to_no_member_that_joins_late() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let (base, _server) = start_server(&workspace, workspace.create_storage()).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 3, &[0.5; 2]).await;

        let mut late = connect(&base).await;

        expect_silence(&mut listener).await;
        expect_silence(&mut late).await;
    }

    async fn start_second_take(owner: &mut ClientSocket) {
        let mut start = start_message(SECOND_TAKE, SONG_FRAME_COUNT);
        start["recordingId"] = json!(2);
        send_json(owner, start).await;
        let started = json!({
            "type": "recording.started",
            "sessionId": SECOND_TAKE,
            "recordingId": 2,
            "tempo": 1.0,
            "transpose": 0,
            "octave": 0,
            "gainDb": 0.0,
        });
        assert_eq!(receive_json(owner).await, started);
    }

    #[tokio::test]
    async fn refuses_a_take_into_a_recording_that_is_not_active() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        workspace.seed(SECOND_RECORDING);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        let mut start = start_message(OWNER_TAKE, FRAME_COUNT);
        start["recordingId"] = json!(2);

        send_json(&mut owner, start).await;

        assert_eq!(receive_json(&mut owner).await, finished(OWNER_TAKE, false));
        let hidden = storage
            .database
            .recording(2)
            .expect("the recording should be readable")
            .expect("the recording should be stored");
        assert_eq!(hidden.audio, None);
    }

    #[tokio::test]
    async fn keeps_the_takes_of_each_recording_apart() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        workspace.seed(SECOND_RECORDING);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        storage
            .writer
            .activate_recording(1, 2)
            .expect("the second recording should become active");
        start_second_take(&mut owner).await;
        send_packet(&mut owner, chunk(4, &[0.25; 2])).await;
        let patch = receive_json(&mut owner).await;
        assert_eq!(patch["recordingId"], 2);
        finish_take(&mut owner, &mut listener, SECOND_TAKE).await;
        expect_changed([&mut owner, &mut listener], 2).await;

        assert_eq!(
            composite(&storage).await,
            [HALF, HALF, HALF, HALF, 0, 0, 0, 0]
        );
    }

    #[tokio::test]
    async fn keeps_every_run_of_a_take_that_skipped_ahead() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 2]).await;
        sing(&mut owner, 5, &[0.5; 2]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        assert_eq!(layout(&stored_pieces(&storage)), [(0, 2), (5, 2)]);
        assert_eq!(
            composite(&storage).await,
            [QUARTER, QUARTER, 0, 0, 0, HALF, HALF, 0]
        );
    }

    #[tokio::test]
    async fn lets_the_last_run_of_a_take_win_where_it_was_sung_again() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing_packet(&mut owner, chunk(0, &[0.25; 3])).await;
        sing_packet(&mut owner, chunk_at(0, 3, &[0.25; 3])).await;
        let middle = sing(&mut owner, 2, &[0.5; 2]).await;
        let start = sing(&mut owner, 0, &[0.75; 1]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        let half = f64::from(HALF) / 32768.0;
        let three_quarters = f64::from(THREE_QUARTERS) / 32768.0;
        assert_eq!(middle["startPeakIndex"], 2);
        assert_eq!(middle["peaks"], json!(vec![half; 4]));
        assert_eq!(start["startPeakIndex"], 0);
        assert_eq!(start["peaks"], json!(vec![three_quarters; 2]));
        assert_eq!(layout(&stored_pieces(&storage)), [(0, 6)]);
        let crossed = over(HALF, QUARTER);
        expect_laid(
            &composite(&storage).await,
            &[
                over(THREE_QUARTERS, QUARTER),
                QUARTER,
                crossed,
                crossed,
                QUARTER,
                QUARTER,
                0,
                0,
            ],
        );
    }

    #[tokio::test]
    async fn lays_every_run_of_a_take_over_the_take_before() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; SONG_FRAME_COUNT]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 1, &[0.5; 1]).await;
        sing(&mut owner, 5, &[0.75; 2]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        let sung = [
            QUARTER,
            over(HALF, QUARTER),
            QUARTER,
            QUARTER,
            QUARTER,
            over(THREE_QUARTERS, QUARTER),
            over(THREE_QUARTERS, QUARTER),
            QUARTER,
        ];

        assert_eq!(layout(&stored_pieces(&storage)), [(0, 8), (1, 1), (5, 2)]);
        expect_laid(&composite(&storage).await, &sung);
    }
    async fn read_wave(storage: &Storage) -> Vec<u8> {
        tokio::fs::read(musetric_db::blob_path(
            &storage.blobs_path,
            &stored_audio(storage).wave_blob_id,
        ))
        .await
        .expect("the wave should be readable")
    }

    async fn collect_events(socket: &mut ClientSocket) -> Vec<Value> {
        let mut events = Vec::new();
        while let Ok(Some(Ok(message))) = timeout(SILENCE, socket.next()).await {
            if is_beat(&message) {
                continue;
            }
            let ClientMessage::Text(text) = message else {
                break;
            };
            events.push(serde_json::from_str(&text).expect("the event should be json"));
        }
        events
    }

    const REFUSE_PIECES: &str = "
      CREATE TRIGGER refuse_piece BEFORE INSERT ON RecordingPiece
      BEGIN SELECT RAISE(ABORT, 'refused'); END;
    ";
    const REFUSE_FIRST_RECORDING: &str = "
      CREATE TRIGGER refuse_piece BEFORE INSERT ON RecordingTake WHEN NEW.recordingId = 1
      BEGIN SELECT RAISE(ABORT, 'refused'); END;
    ";
    const ACCEPT_PIECES: &str = "DROP TRIGGER refuse_piece;";

    async fn expect_left(socket: &mut ClientSocket, causes: &[Value]) {
        let listed = receive_json(socket).await;
        assert_eq!(listed["type"], "recording.list");
        let recordings = listed["recordings"]
            .as_array()
            .expect("the list should hold recordings");
        let found: Vec<&Value> = recordings
            .iter()
            .map(|recording| &recording["unsaved"])
            .collect();
        assert_eq!(found, causes.iter().collect::<Vec<_>>());
    }

    async fn leave_take(owner: &mut ClientSocket, session_id: &str) {
        send_json(owner, json!({ "type": "recording.finish" })).await;
        assert_eq!(skip_lists(owner).await, finished(session_id, true));
        assert_eq!(receive_json(owner).await["type"], "recording.changed");
        assert_eq!(receive_json(owner).await["type"], "recording.list");
    }

    fn list_paths(directory: &Path) -> Vec<PathBuf> {
        let Ok(entries) = std::fs::read_dir(directory) else {
            return Vec::new();
        };
        let mut paths: Vec<PathBuf> = entries
            .map(|entry| entry.expect("the entry should be readable").path())
            .collect();
        paths.sort();
        paths
    }

    fn left_folders(storage: &Storage) -> Vec<PathBuf> {
        list_paths(&recording_area(&storage.work_path, 1))
    }

    fn blob_files(storage: &Storage) -> Vec<PathBuf> {
        list_paths(&storage.blobs_path)
            .iter()
            .flat_map(|first| list_paths(first))
            .flat_map(|second| list_paths(&second))
            .collect()
    }

    const fn song_format() -> TakeFormat {
        TakeFormat {
            sample_rate: 48000,
            frame_count: 8,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            song_reaches_microphone: false,
        }
    }

    async fn crash_take(storage: &Arc<Storage>, runs: &[(u32, [f32; 2])]) -> PathBuf {
        let before = left_folders(storage);
        let mut crashed = open_session(storage, song_format()).await;
        for (start_frame, samples) in runs {
            crashed
                .write_chunk(*start_frame, 0, samples)
                .await
                .expect("the chunk should reach the disk");
        }
        drop(crashed);
        left_folders(storage)
            .into_iter()
            .find(|folder| !before.contains(folder))
            .expect("the take should leave its folder")
    }

    fn run_files(folder: &Path) -> Vec<String> {
        let bytes = std::fs::read(folder.join("take.json")).expect("the take should be listed");
        let manifest: Value = serde_json::from_slice(&bytes).expect("the list should be json");
        manifest["runs"]
            .as_array()
            .expect("the take should hold runs")
            .iter()
            .filter_map(|run| Some(run["blobId"].as_str()?.to_owned()))
            .collect()
    }

    fn publish_file(storage: &Storage, folder: &Path, blob_id: &str) -> PathBuf {
        let published = musetric_db::blob_path(&storage.blobs_path, blob_id);
        let directory = published.parent().expect("a blob should have a directory");
        std::fs::create_dir_all(directory).expect("the directory should be created");
        std::fs::rename(folder.join(blob_id), &published).expect("the run should move");
        published
    }

    #[tokio::test]
    async fn tells_every_member_that_a_take_is_not_saved_and_restores_the_wave() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        let silent = read_wave(&storage).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        let live = read_recordings(&storage, 1)
            .await
            .expect("the recordings should be readable");
        assert_eq!(live[0].unsaved, []);
        workspace.seed(REFUSE_PIECES);

        send_json(&mut owner, json!({ "type": "recording.finish" })).await;

        for socket in [&mut owner, &mut listener] {
            assert_eq!(receive_json(socket).await, finished(OWNER_TAKE, true));
            assert_eq!(
                receive_json(socket).await,
                json!({ "type": "recording.changed", "recordingId": 1 })
            );
            expect_left(socket, &[json!(["failed"])]).await;
        }
        assert_eq!(read_wave(&storage).await, silent);
        assert_eq!(left_folders(&storage).len(), 1);
    }

    async fn sing_a_refused_take(workspace: &Workspace, base: &str) -> ClientSocket {
        let mut owner = connect(base).await;
        restart_take(&mut owner, OWNER_TAKE).await;
        sing(&mut owner, 2, &[0.5; 4]).await;
        workspace.seed(REFUSE_PIECES);
        leave_take(&mut owner, OWNER_TAKE).await;
        owner
    }

    #[tokio::test]
    async fn saves_a_left_take_once_its_project_opens_again() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = sing_a_refused_take(&workspace, &base).await;
        workspace.seed(ACCEPT_PIECES);

        let mut opened = connect(&base).await;

        for socket in [&mut owner, &mut opened] {
            assert_eq!(receive_json(socket).await, finished(OWNER_TAKE, false));
            assert_eq!(
                receive_json(socket).await,
                json!({ "type": "recording.changed", "recordingId": 1 })
            );
            expect_left(socket, &[json!([])]).await;
        }
        assert_eq!(
            composite(&storage).await,
            [0, 0, HALF, HALF, HALF, HALF, 0, 0]
        );
        assert_eq!(left_folders(&storage).len(), 0);
    }

    #[tokio::test]
    async fn saves_a_left_take_when_a_page_asks_to_try_again() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = sing_a_refused_take(&workspace, &base).await;

        send_json(&mut owner, json!({ "type": "recording.saveLeft" })).await;

        expect_left(&mut owner, &[json!(["failed"])]).await;
        assert_eq!(left_folders(&storage).len(), 1);

        workspace.seed(ACCEPT_PIECES);
        send_json(&mut owner, json!({ "type": "recording.saveLeft" })).await;

        assert_eq!(receive_json(&mut owner).await, finished(OWNER_TAKE, false));
        assert_eq!(
            receive_json(&mut owner).await,
            json!({ "type": "recording.changed", "recordingId": 1 })
        );
        expect_left(&mut owner, &[json!([])]).await;
        assert_eq!(left_folders(&storage).len(), 0);
    }

    #[tokio::test]
    async fn answers_a_page_before_the_take_left_in_its_project_is_saved() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        crash_take(&storage, &[(0, [0.5; 2])]).await;
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let options = OpenOptions { foreign_keys: true };
        let writer = open_database(&workspace.database_path(), &options)
            .expect("the database should open twice");
        writer
            .execute_batch("BEGIN IMMEDIATE")
            .expect("no one else should write");

        let mut opened = connect(&base).await;
        send_json(
            &mut opened,
            json!({ "type": "recording.resume", "sessionId": SECOND_TAKE }),
        )
        .await;

        assert_eq!(
            receive_json(&mut opened).await,
            finished(SECOND_TAKE, false)
        );
        writer
            .execute_batch("COMMIT")
            .expect("the writer should let go");
        expect_committed(&mut opened, finished(OWNER_TAKE, false)).await;
    }

    #[tokio::test]
    async fn tells_a_page_that_comes_back_whether_its_take_is_saved() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        restart_take(&mut owner, OWNER_TAKE).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        workspace.seed(REFUSE_PIECES);
        leave_take(&mut owner, OWNER_TAKE).await;
        drop(owner);
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });

        let mut refused = connect(&base).await;
        expect_left(&mut refused, &[json!(["failed"])]).await;
        send_json(&mut refused, resume.clone()).await;
        assert_eq!(receive_json(&mut refused).await, finished(OWNER_TAKE, true));
        drop(refused);

        workspace.seed(ACCEPT_PIECES);
        let mut saved = connect(&base).await;
        expect_committed(&mut saved, finished(OWNER_TAKE, false)).await;
        send_json(&mut saved, resume).await;
        assert_eq!(receive_json(&mut saved).await, finished(OWNER_TAKE, false));
    }

    #[tokio::test]
    async fn keeps_only_what_was_sung_however_often_a_take_fails_to_save() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing_a_take_before(&mut owner, &mut listener, SECOND_TAKE).await;
        sing(&mut owner, 2, &[0.5; 4]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        let stored = blob_files(&storage);
        restart_take(&mut owner, THIRD_TAKE).await;
        sing(&mut owner, 0, &[0.75; 2]).await;
        sing(&mut owner, 1, &[0.75; 2]).await;
        workspace.seed(REFUSE_PIECES);

        leave_take(&mut owner, THIRD_TAKE).await;
        for _ in 0..3 {
            recover_takes(&storage).await;
        }

        let folders = left_folders(&storage);
        let [folder] = &folders[..] else {
            panic!("the take should leave one folder: {folders:?}");
        };
        let mut expected = run_files(folder);
        expected.push("take.json".to_owned());
        expected.sort();
        let names: Vec<String> = list_paths(folder)
            .iter()
            .filter_map(|path| Some(path.file_name()?.to_str()?.to_owned()))
            .collect();
        assert_eq!(names, expected);
        assert_eq!(names.len(), 3);
        assert_eq!(blob_files(&storage), stored);
    }

    #[tokio::test]
    async fn records_on_beside_a_take_that_cannot_be_saved() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        workspace.seed(SECOND_RECORDING);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        workspace.seed(REFUSE_FIRST_RECORDING);
        restart_take(&mut owner, OWNER_TAKE).await;
        sing(&mut owner, 0, &[0.25; 4]).await;
        leave_take(&mut owner, OWNER_TAKE).await;
        send_json(&mut owner, start_message(THIRD_TAKE, SONG_FRAME_COUNT)).await;
        assert_eq!(receive_json(&mut owner).await["type"], "recording.list");
        assert_eq!(receive_json(&mut owner).await["type"], "recording.started");
        sing(&mut owner, 2, &[0.5; 4]).await;
        leave_take(&mut owner, THIRD_TAKE).await;
        assert_eq!(left_folders(&storage).len(), 2);

        storage
            .writer
            .activate_recording(1, 2)
            .expect("the second recording should become active");
        let mut start = start_message(SECOND_TAKE, SONG_FRAME_COUNT);
        start["recordingId"] = json!(2);
        send_json(&mut owner, start).await;
        assert_eq!(receive_json(&mut owner).await["type"], "recording.list");
        assert_eq!(receive_json(&mut owner).await["type"], "recording.started");
        send_packet(&mut owner, chunk(4, &[0.25; 2])).await;
        assert_eq!(receive_json(&mut owner).await["recordingId"], 2);
        send_json(&mut owner, json!({ "type": "recording.finish" })).await;
        assert_eq!(skip_lists(&mut owner).await, finished(SECOND_TAKE, false));
        assert_eq!(
            receive_json(&mut owner).await,
            json!({ "type": "recording.changed", "recordingId": 2 })
        );
        expect_left(&mut owner, &[json!(["failed", "failed"]), json!([])]).await;

        workspace.seed(ACCEPT_PIECES);
        recover_takes(&storage).await;

        let crossed = over(HALF, QUARTER);
        expect_laid(
            &composite(&storage).await,
            &[QUARTER, QUARTER, crossed, crossed, HALF, HALF, 0, 0],
        );
        assert_eq!(left_folders(&storage).len(), 0);
    }

    async fn leave_take_at(owner: &mut ClientSocket, session_id: &str, sung: (u32, [f32; 4])) {
        send_json(owner, start_message(session_id, SONG_FRAME_COUNT)).await;
        assert_eq!(skip_lists(owner).await["type"], "recording.started");
        sing(owner, sung.0, &sung.1).await;
        leave_take(owner, session_id).await;
    }

    async fn expect_settled(owner: &mut ClientSocket) {
        while timeout(SILENCE, next_data(owner)).await.is_ok() {}
    }

    #[tokio::test]
    async fn lays_a_take_saved_later_under_every_take_sung_after_it() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        workspace.seed(REFUSE_PIECES);
        leave_take_at(&mut owner, OWNER_TAKE, (0, [0.25; 4])).await;
        send_json(&mut owner, start_message(SECOND_TAKE, SONG_FRAME_COUNT)).await;
        assert_eq!(skip_lists(&mut owner).await["type"], "recording.started");
        sing(&mut owner, 0, &[0.5; 2]).await;
        workspace.seed(ACCEPT_PIECES);

        send_json(&mut owner, json!({ "type": "recording.finish" })).await;

        for saved in [OWNER_TAKE, SECOND_TAKE] {
            assert_eq!(skip_lists(&mut owner).await, finished(saved, false));
            assert_eq!(receive_json(&mut owner).await["type"], "recording.changed");
        }
        expect_settled(&mut owner).await;
        let crossed = over(HALF, QUARTER);
        let sung = [crossed, crossed, QUARTER, QUARTER, 0, 0, 0, 0];
        expect_laid(&composite(&storage).await, &sung);
        assert_eq!(left_folders(&storage).len(), 0);
    }

    async fn ask_change(
        state: &RouteState,
        (recording_id, take_id): (i64, &str),
        change: &Value,
    ) -> (StatusCode, Option<Value>) {
        let uri = format!("/api/project/1/recording/{recording_id}/take/{take_id}");
        let request = Request::patch(uri)
            .body(Body::from(change.to_string()))
            .expect("the request should be valid");
        let answer = routes::create_router(state.clone())
            .oneshot(request)
            .await
            .expect("the router should answer");
        let status = answer.status();
        let bytes = axum::body::to_bytes(answer.into_body(), usize::MAX)
            .await
            .expect("the answer should be readable");
        (status, serde_json::from_slice(&bytes).ok())
    }

    fn values(octave: i64, gain_db: f64) -> (StatusCode, Option<Value>) {
        let answer = json!({ "octave": octave, "gainDb": gain_db, "movedFrames": 0 });
        (StatusCode::OK, Some(answer))
    }

    fn stored_files(storage: &Storage) -> Vec<Vec<u8>> {
        stored_pieces(storage)
            .iter()
            .map(|piece| {
                let path = musetric_db::blob_path(&storage.blobs_path, &piece.blob_id);
                std::fs::read(path).expect("the sound of a take should be readable")
            })
            .collect()
    }

    fn stored_places(storage: &Storage) -> Vec<(String, i64)> {
        let mut places: Vec<_> = stored_pieces(storage)
            .iter()
            .map(|piece| (piece.take.id.clone(), piece.song_start_frame))
            .collect();
        places.sort();
        places
    }

    async fn store_two_takes(state: RouteState) -> (TestServer, ClientSocket, ClientSocket) {
        let (base, server) = serve_state(state).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.125; 8]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 2, &[0.25; 2]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        (server, owner, listener)
    }

    #[tokio::test]
    async fn changes_a_stored_take_and_nothing_of_its_sound() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let (_server, _owner, mut listener) = store_two_takes(state.clone()).await;
        let (sound, wave) = (stored_files(&storage), read_wave(&storage).await);
        let change = json!({ "octave": -1, "gainDb": 6.0 });

        let changed = ask_change(&state, (1, OWNER_TAKE), &change).await;

        assert_eq!(changed, values(-1, 6.0));
        let told = json!({ "type": "recording.changed", "recordingId": 1 });
        assert_eq!(collect_events(&mut listener).await, [told]);
        let stored: HashMap<_, _> = stored_pieces(&storage)
            .into_iter()
            .map(|piece| piece.take)
            .map(|take| (take.id, (take.octave, take.gain_db, take.correction_db)))
            .collect();
        let expected = [(OWNER_TAKE, (-1, 6.0, 6.0)), (SECOND_TAKE, (0, 0.0, 0.0))];
        assert_eq!(
            stored,
            expected.map(|(id, set)| (id.to_owned(), set)).into()
        );
        assert_ne!(read_wave(&storage).await, wave);
        assert_eq!(
            ask_change(&state, (1, OWNER_TAKE), &change).await,
            values(-1, 6.0)
        );
        expect_silence(&mut listener).await;

        let back = json!({ "octave": 0, "gainDb": 0.0 });
        assert_eq!(
            ask_change(&state, (1, OWNER_TAKE), &back).await,
            values(0, 0.0)
        );
        assert_eq!(read_wave(&storage).await, wave);
        assert_eq!(stored_files(&storage), sound);
    }

    #[tokio::test]
    async fn changes_the_octave_of_a_take_that_is_still_sung_and_nothing_of_its_sound() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let (base, _server) = serve_state(state.clone()).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 4]).await;

        for octave in [-1, 1] {
            let changed = ask_change(&state, (1, OWNER_TAKE), &json!({ "octave": octave })).await;
            assert_eq!(changed, values(octave, 0.0));
        }

        sing_packet(&mut owner, chunk_at(0, 4, &[0.5; 4])).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(0, 8)]);
        assert_eq!(pieces[0].take.octave, 1);
        assert_eq!(
            read_samples(&storage, &pieces[0].blob_id),
            [QUARTER, QUARTER, QUARTER, QUARTER, HALF, HALF, HALF, HALF]
        );
    }

    #[tokio::test]
    async fn tells_a_page_that_comes_back_the_octave_its_take_has_now() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut state = create_route_state(&workspace, Arc::clone(&storage)).await;
        state.rooms = Arc::new(Rooms::with_timing(Timing {
            parking_window: LONG_WINDOW,
            hold: Duration::ZERO,
            ..TIMING
        }));
        let (base, _server) = serve_state(state.clone()).await;
        let mut dropped = connect(&base).await;
        restart_take(&mut dropped, OWNER_TAKE).await;
        sing(&mut dropped, 0, &[0.25; 4]).await;
        drop(dropped);
        wait_for_parked(&state.rooms).await;

        let changed = ask_change(&state, (1, OWNER_TAKE), &json!({ "octave": -1 })).await;

        assert_eq!(changed, values(-1, 0.0));
        let mut back = connect(&base).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;
        let resumed = receive_json(&mut back).await;
        assert_eq!(resumed["type"], "recording.resumed", "{resumed}");
        assert_eq!(resumed["octave"], -1);
        send_json(&mut back, json!({ "type": "recording.finish" })).await;
        expect_committed(&mut back, finished(OWNER_TAKE, false)).await;
        assert_eq!(stored_pieces(&storage)[0].take.octave, -1);
    }

    #[tokio::test]
    async fn keeps_the_octave_set_while_singing_when_the_host_is_killed() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let start = TakeStart {
            take_id: OWNER_TAKE.to_owned(),
            recording_id: 1,
            format: song_format(),
        };
        let running = Arc::new(RunningTake::create(1, start));
        let source = TakeSource::Microphone;
        let mut take = Session::create(&storage, Arc::clone(&running), source)
            .await
            .expect("the take should open");
        take.write_chunk(0, 0, &[0.5; 4])
            .await
            .expect("the run should reach the disk");
        let change = TakeChange {
            octave: Some(-1),
            ..TakeChange::default()
        };

        running
            .change(change)
            .await
            .expect("the change should reach the disk")
            .expect("the take should still be sung");

        drop(take);
        recover_takes(&storage).await;
        assert_eq!(stored_pieces(&storage)[0].take.octave, -1);
    }

    #[tokio::test]
    async fn changes_the_loudness_and_the_place_of_a_take_once_it_is_no_longer_sung() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let (base, _server) = serve_state(state.clone()).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 4]).await;

        let change = json!({ "octave": -1, "gainDb": 3.0, "movedFrames": 2 });
        let asked = ask_change(&state, (1, OWNER_TAKE), &change);
        let stopped = async {
            sing_packet(&mut owner, chunk_at(0, 4, &[0.5; 4])).await;
            commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        };
        let (changed, ()) = tokio::join!(asked, stopped);

        assert_eq!(changed, (StatusCode::OK, Some(change)));
        let pieces = stored_pieces(&storage);
        assert_eq!(layout(&pieces), [(2, 8)]);
        assert_eq!(pieces[0].take.octave, -1);
    }

    #[tokio::test]
    async fn moves_a_stored_take_and_brings_it_back() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let _room = store_two_takes(state.clone()).await;
        let (sound, wave) = (stored_files(&storage), read_wave(&storage).await);
        let before = stored_places(&storage);

        for _ in 0..2 {
            let moved = ask_change(&state, (1, OWNER_TAKE), &json!({ "movedFrames": -1 })).await;
            assert_eq!(moved.0, StatusCode::OK);
        }

        let expected: Vec<_> = before
            .iter()
            .map(|(id, start)| (id.clone(), start - i64::from(id == OWNER_TAKE)))
            .collect();
        assert_eq!(stored_places(&storage), expected);
        assert_ne!(read_wave(&storage).await, wave);

        ask_change(&state, (1, OWNER_TAKE), &json!({ "movedFrames": 0 })).await;
        assert_eq!(stored_places(&storage), before);
        assert_eq!(read_wave(&storage).await, wave);
        assert_eq!(stored_files(&storage), sound);
    }

    #[tokio::test]
    async fn keeps_a_change_of_a_take_that_is_not_saved_yet() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let (base, _server) = serve_state(state.clone()).await;
        let mut owner = connect(&base).await;
        restart_take(&mut owner, OWNER_TAKE).await;
        sing(&mut owner, 0, &[0.125; 4]).await;
        workspace.seed(REFUSE_PIECES);
        leave_take(&mut owner, OWNER_TAKE).await;

        let changed = ask_change(&state, (1, OWNER_TAKE), &json!({ "octave": 1 })).await;

        assert_eq!(changed, values(1, 0.0));
        workspace.seed(ACCEPT_PIECES);
        let _opened = connect(&base).await;
        expect_settled(&mut owner).await;
        let pieces = stored_pieces(&storage);
        assert_eq!(pieces.len(), 1);
        assert_eq!(pieces[0].take.octave, 1);
    }

    #[tokio::test]
    async fn refuses_a_change_out_of_bounds_or_of_a_take_that_is_not_there() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        workspace.seed(SECOND_RECORDING);
        let storage = workspace.create_storage();
        let mut take = open_session(&storage, song_format()).await;
        take.write_chunk(0, 0, &[0.5; 4])
            .await
            .expect("the run should reach the disk");
        take.finish(&storage)
            .await
            .expect("the take should be saved");
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;

        for change in [
            json!({}),
            json!({ "octave": 2 }),
            json!({ "octave": 0.5 }),
            json!({ "gainDb": 100.5 }),
            json!({ "movedFrames": 96_001 }),
            json!({ "gainDb": 3.0, "tempo": 0.5 }),
        ] {
            let (status, _) = ask_change(&state, (1, OWNER_TAKE), &change).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{change}");
        }
        for taken in [(1, SECOND_TAKE), (2, OWNER_TAKE)] {
            let (status, _) = ask_change(&state, taken, &json!({ "octave": 1 })).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{taken:?}");
        }
        assert_eq!(stored_pieces(&storage)[0].take.octave, 0);
    }

    struct HiddenList {
        list: PathBuf,
        kept: PathBuf,
    }

    impl HiddenList {
        fn of(folder: &Path) -> Self {
            let list = folder.join("take.json");
            let kept = folder.join("hidden.json");
            std::fs::rename(&list, &kept).expect("the list should move");
            std::fs::create_dir(&list).expect("a directory should take its place");
            Self { list, kept }
        }

        fn show(self) {
            std::fs::remove_dir(&self.list).expect("the directory should go");
            std::fs::rename(&self.kept, &self.list).expect("the list should come back");
        }
    }

    #[tokio::test]
    async fn inserts_no_loop_try_over_a_take_that_waits() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let folder = crash_take(&storage, &[(0, [0.25; 2]), (2, [0.25; 2])]).await;
        let hidden = HiddenList::of(&folder);
        let rooms = Rooms::create();
        let insert = || {
            let inserted = InsertedTake {
                id: SECOND_TAKE.to_owned(),
                format: song_format(),
                start_frame: 1,
                moved_frames: 0,
                samples: vec![0.5; 2],
                played: Vec::new(),
            };
            insert_take(&rooms, &storage, (1, 1), inserted)
        };

        assert!(insert().await.is_err());
        assert_eq!(left_folders(&storage), [folder]);
        hidden.show();

        assert_eq!(insert().await.ok(), Some(TakeInsert::Inserted));
        let crossed = over(HALF, QUARTER);
        let sung = [QUARTER, crossed, crossed, QUARTER, 0, 0, 0, 0];
        expect_laid(&composite(&storage).await, &sung);
    }

    #[tokio::test]
    async fn removes_an_unsaved_take_with_its_recording() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        workspace.seed(SECOND_RECORDING);
        let storage = workspace.create_storage();
        crash_take(&storage, &[(0, [0.25; 2])]).await;
        workspace.seed(REFUSE_PIECES);
        let state = create_route_state(&workspace, Arc::clone(&storage)).await;
        let request = Request::delete("/api/project/1/recording/1/remove")
            .body(Body::empty())
            .expect("the request should be valid");

        let removed = routes::create_router(state)
            .oneshot(request)
            .await
            .expect("the router should answer");

        assert_eq!(removed.status(), StatusCode::OK);
        assert_eq!(left_folders(&storage).len(), 0);
    }

    #[tokio::test]
    async fn keeps_a_take_waiting_behind_the_one_before_it() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        workspace.seed(REFUSE_PIECES);
        leave_take_at(&mut owner, OWNER_TAKE, (0, [0.25; 4])).await;
        let hidden = HiddenList::of(&left_folders(&storage)[0]);
        workspace.seed(ACCEPT_PIECES);

        leave_take_at(&mut owner, SECOND_TAKE, (2, [0.5; 4])).await;
        recover_takes(&storage).await;
        assert_eq!(composite(&storage).await, [0; 8]);

        hidden.show();
        recover_takes(&storage).await;
        let crossed = over(HALF, QUARTER);
        let sung = [QUARTER, QUARTER, crossed, crossed, HALF, HALF, 0, 0];
        expect_laid(&composite(&storage).await, &sung);
    }

    #[tokio::test]
    async fn leaves_nothing_of_a_take_without_a_sound_beside_one_that_waits() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        workspace.seed(REFUSE_PIECES);
        leave_take_at(&mut owner, OWNER_TAKE, (0, [0.25; 4])).await;
        let left = left_folders(&storage);
        send_json(&mut owner, start_message(SECOND_TAKE, SONG_FRAME_COUNT)).await;
        assert_eq!(skip_lists(&mut owner).await["type"], "recording.started");

        send_json(&mut owner, json!({ "type": "recording.finish" })).await;

        assert_eq!(skip_lists(&mut owner).await, finished(SECOND_TAKE, false));
        assert_eq!(left_folders(&storage), left);
    }

    #[tokio::test]
    async fn saves_a_take_over_a_file_cut_short_and_keeps_its_beginning() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.25; 8]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let sung = stored_pieces(&storage).remove(0).blob_id;
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(musetric_db::blob_path(&storage.blobs_path, &sung))
            .expect("the file should open");
        file.set_len(44 + 3 * 2).expect("the file should be cut");
        drop(file);

        restart_take(&mut owner, SECOND_TAKE).await;
        sing(&mut owner, 2, &[0.5; 4]).await;
        commit_take(&mut owner, &mut listener, SECOND_TAKE).await;
        restart_take(&mut owner, THIRD_TAKE).await;
        sing(&mut owner, 5, &[0.5; 2]).await;
        commit_take(&mut owner, &mut listener, THIRD_TAKE).await;

        let crossed = over(HALF, QUARTER);
        let doubled = over(HALF, HALF);
        let with_both = [QUARTER, QUARTER, crossed, HALF, HALF, doubled, HALF, 0];
        expect_laid(&composite(&storage).await, &with_both);
    }

    #[tokio::test]
    async fn keeps_a_take_whose_list_of_runs_cannot_be_read() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let folder = crash_take(&storage, &[(0, [0.5; 2])]).await;
        std::fs::write(folder.join("take.json"), "").expect("the list should be emptied");
        let left = list_paths(&folder);
        crash_take(&storage, &[(4, [0.5; 2])]).await;

        recover_takes(&storage).await;
        assert_eq!(composite(&storage).await, [0, 0, 0, 0, HALF, HALF, 0, 0]);
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        expect_left(&mut owner, &[json!(["damaged"])]).await;
        send_json(&mut owner, start_message(SECOND_TAKE, SONG_FRAME_COUNT)).await;
        assert_eq!(receive_json(&mut owner).await["type"], "recording.list");
        assert_eq!(receive_json(&mut owner).await["type"], "recording.started");
        sing(&mut owner, 6, &[0.25; 2]).await;
        send_json(&mut owner, json!({ "type": "recording.finish" })).await;

        assert_eq!(skip_lists(&mut owner).await, finished(SECOND_TAKE, false));
        let both = [0, 0, 0, 0, HALF, HALF, QUARTER, QUARTER];
        assert_eq!(composite(&storage).await, both);
        assert_eq!(list_paths(&folder), left);

        workspace.seed("DELETE FROM Recording WHERE id = 1;");
        recover_takes(&storage).await;
        assert!(!folder.exists());
    }

    #[tokio::test]
    async fn takes_every_run_back_before_it_saves_a_take_again() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let folder = crash_take(&storage, &[(0, [0.25; 2]), (4, [0.5; 2])]).await;
        let runs = run_files(&folder);
        let published: Vec<PathBuf> = runs
            .iter()
            .map(|run| publish_file(&storage, &folder, run))
            .collect();
        std::fs::remove_file(&published[0]).expect("the first run should be removed");
        std::fs::create_dir(&published[0]).expect("a directory should take its place");

        recover_takes(&storage).await;

        assert!(folder.join(&runs[1]).is_file());
        assert!(!published[1].exists());
        assert!(folder.join("take.json").is_file());
    }

    #[tokio::test]
    async fn saves_a_take_whose_published_files_were_taken_back() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let folder = crash_take(&storage, &[(0, [0.5; 2])]).await;
        let run = run_files(&folder).remove(0);
        workspace.seed(&format!(
            "INSERT INTO RecordingTake
               (id, recordingId, tempo, transpose, octave, gainDb, songReachesMicrophone)
             VALUES ('{OWNER_TAKE}', 1, 1.0, 0, 0, 0.0, 0);
             INSERT INTO RecordingPiece (takeId, blobId, songStartFrame, frameCount)
             VALUES ('{OWNER_TAKE}', '{run}', 0, 2);"
        ));

        recover_takes(&storage).await;

        assert_eq!(composite(&storage).await, [HALF, HALF, 0, 0, 0, 0, 0, 0]);
        assert!(!folder.exists());
    }

    #[tokio::test]
    async fn sends_no_change_of_a_recording_removed_during_its_take() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        workspace.seed("DELETE FROM Recording WHERE id = 1;");

        send_json(&mut owner, json!({ "type": "recording.finish" })).await;

        let events = collect_events(&mut listener).await;
        assert_eq!(events.first(), Some(&finished(OWNER_TAKE, false)));
        assert!(
            events
                .iter()
                .all(|event| event["type"] != "recording.changed"),
            "{events:?}"
        );
    }

    #[tokio::test]
    async fn writes_a_lost_wave_again_when_it_is_read_and_before_a_take_starts() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;
        let kept = read_wave(&storage).await;
        let wave_blob_id = stored_audio(&storage).wave_blob_id;
        let wave = musetric_db::blob_path(&storage.blobs_path, &wave_blob_id);

        std::fs::remove_file(&wave).expect("the wave should be removed");
        let found = read_wave_blob(&storage, 1, 1)
            .await
            .expect("the recording should be readable");
        assert_eq!(found, Some(Some(wave_blob_id)));
        assert_eq!(read_wave(&storage).await, kept);

        std::fs::remove_file(&wave).expect("the wave should be removed");
        restart_take(&mut owner, SECOND_TAKE).await;

        assert_eq!(read_wave(&storage).await, kept);
    }

    #[tokio::test]
    #[expect(
        clippy::cast_possible_truncation,
        reason = "a peak is sent as the f32 it was drawn with"
    )]
    async fn draws_the_wave_of_a_take_at_its_gain_while_it_is_sung_and_once_stored() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server) = start_server(&workspace, Arc::clone(&storage)).await;
        let mut owner = connect(&base).await;
        let mut listener = connect(&base).await;
        let mut start = start_message(OWNER_TAKE, SONG_FRAME_COUNT);
        start["gainDb"] = json!(12.0);
        send_json(&mut owner, start).await;
        let started = json!({ "type": "recording.started", "sessionId": OWNER_TAKE, "recordingId": 1, "tempo": 1.0, "transpose": 0, "octave": 0, "gainDb": 12.0 });
        assert_eq!(receive_json(&mut owner).await, started);

        let patch = sing(&mut owner, 0, &[0.125; 4]).await;
        commit_take(&mut owner, &mut listener, OWNER_TAKE).await;

        let drawn = 0.125 * musetric_dsp::mix::decibels_to_gain(12.0);
        let live: Vec<f32> = patch["peaks"]
            .as_array()
            .expect("the peak patch should contain values")
            .iter()
            .map(|peak| peak.as_f64().expect("a peak should be a number") as f32)
            .collect();
        assert_eq!(live.len(), 8);
        assert!(
            live.iter()
                .all(|peak| (f64::from(*peak) - drawn).abs() < 1e-3),
            "{live:?}"
        );
        let stored: Vec<f32> = read_wave(&storage)
            .await
            .as_chunks::<4>()
            .0
            .iter()
            .map(|bytes| f32::from_le_bytes(*bytes))
            .collect();
        assert_eq!(stored[..live.len()], live);
        assert!((stored_pieces(&storage)[0].take.gain_db - 12.0).abs() < f64::EPSILON);
    }
    async fn receive_event(socket: &mut ClientSocket) -> Value {
        loop {
            let received_message = next_data(socket).await;
            if let ClientMessage::Text(event_text) = received_message {
                return serde_json::from_str(&event_text).expect("the event should be json");
            }
        }
    }

    async fn receive_until_changed(socket: &mut ClientSocket) -> Vec<Value> {
        let changed = json!({ "type": "recording.changed", "recordingId": 1 });
        let mut events = Vec::new();
        while events.last() != Some(&changed) {
            events.push(receive_event(socket).await);
        }
        events
    }

    #[tokio::test]
    async fn saves_the_take_of_a_recorder_that_falls_silent() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let mut state = create_route_state(&workspace, Arc::clone(&storage)).await;
        state.rooms = Arc::new(Rooms::with_timing(Timing {
            heartbeat: Heartbeat {
                interval: Duration::from_millis(100),
                silence: Duration::from_secs(1),
            },
            parking_window: SHORT_WINDOW,
            ..TIMING
        }));
        let (base, _server) = serve_state(state).await;
        let (mut owner, mut listener) = start_recording_room_for(&base, SONG_FRAME_COUNT).await;
        sing(&mut owner, 0, &[0.5; 4]).await;

        let events = timeout(Duration::from_secs(5), receive_until_changed(&mut listener))
            .await
            .expect("the silent recorder should be let go");

        assert_eq!(
            events,
            [
                cut(OWNER_TAKE),
                json!({ "type": "recording.changed", "recordingId": 1 }),
            ]
        );
        assert_eq!(stored_pieces(&storage).len(), 1);
        drop(owner);
    }

    fn start_hosted_take(rooms: &Arc<Rooms>, storage: &Arc<Storage>) -> HostedTake {
        let start = TakeStart {
            take_id: OWNER_TAKE.to_owned(),
            recording_id: 1,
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
        let host = (Arc::clone(rooms), Arc::clone(storage));
        HostedTake::start(&Handle::current(), host, 1, start)
    }

    #[tokio::test]
    async fn tells_a_page_that_comes_back_of_the_hosted_take_that_still_runs() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (base, _server, rooms) =
            serve_parking(&workspace, Arc::clone(&storage), LONG_WINDOW).await;
        let mut away = connect(&base).await;
        let mut take = start_hosted_take(&rooms, &storage);
        let started = receive_json(&mut away).await;
        assert_eq!(started["type"], "recording.started");
        drop(away);

        let mut back = open_socket(&base).await;
        assert_eq!(receive_json(&mut back).await, started);
        receive_stems(&mut back).await;
        let resume = json!({ "type": "recording.resume", "sessionId": OWNER_TAKE });
        send_json(&mut back, resume).await;

        assert_eq!(receive_json(&mut back).await, started);
        take.finish();
        assert_eq!(receive_json(&mut back).await, finished(OWNER_TAKE, false));
    }

    async fn fill_a_page_that_does_not_read(
        workspace: &Workspace,
        storage: &Arc<Storage>,
        heartbeat: Heartbeat,
    ) -> (ClientSocket, TestServer, Arc<Rooms>, HostedTake) {
        const SECONDS: u32 = 300;
        let mut state = create_route_state(workspace, Arc::clone(storage)).await;
        state.rooms = Arc::new(Rooms::with_timing(Timing {
            heartbeat,
            parking_window: SHORT_WINDOW,
            ..TIMING
        }));
        let rooms = Arc::clone(&state.rooms);
        let (base, server) = serve_state(state).await;
        let mut page = connect(&base).await;
        let take = start_hosted_take(&rooms, storage);
        assert_eq!(receive_json(&mut page).await["type"], "recording.started");
        for second in 0..SECONDS {
            take.write(0, second * 48_000, vec![0.5; 48_000]);
        }
        (page, server, rooms, take)
    }

    #[tokio::test]
    async fn closes_beside_a_page_that_does_not_read() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let (_page, _server, rooms, take) =
            fill_a_page_that_does_not_read(&workspace, &storage, HEARTBEAT).await;

        timeout(Duration::from_secs(5), rooms.close())
            .await
            .expect("the host should close in time");

        assert!(matches!(take.state(), TakeState::Ended(_)));
        assert_ne!(stored_pieces(&storage).len(), 0);
    }

    async fn wait_for_an_empty_room(rooms: &Rooms) {
        while rooms.has_members(1) {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    #[tokio::test]
    async fn lets_go_of_a_page_that_does_not_read() {
        let workspace = Workspace::new();
        workspace.seed(PROJECT);
        let storage = workspace.create_storage();
        let heartbeat = Heartbeat {
            interval: Duration::from_millis(100),
            silence: Duration::from_millis(500),
        };
        let (page, _server, rooms, mut take) =
            fill_a_page_that_does_not_read(&workspace, &storage, heartbeat).await;

        timeout(Duration::from_secs(5), wait_for_an_empty_room(&rooms))
            .await
            .expect("the host should let go of the page");

        take.finish();
        drop(page);
    }
}
