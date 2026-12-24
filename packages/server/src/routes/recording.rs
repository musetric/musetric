use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::Request,
    response::Response,
    routing::{delete, get, patch, post},
};
use musetric_db::{BoxedError, RecordingOutcome, TakeChange, Writer};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::spawn;
use uuid::Uuid;

use crate::{
    blobs::upload_area,
    failure::{Failure, finish, invalid_number},
    form::{Field, Form, UploadTarget, read_form},
    realtime::{
        InsertedTake, TakeInsert, TakeOutcome, announce_recordings, begin_edit, change_take,
        insert_take, recording_item,
    },
    recording::{TakeFormat, read_recordings, remove_left_takes},
    routes::{
        RouteState,
        item::{json_response, missing_message},
    },
    storage::{read, write},
};

const BODY_LIMIT: usize = 4 * 1024;
const NAME_MAX_LENGTH: usize = 64;
const PROJECT_ID: &str = "projectId";
const RECORDING_ID: &str = "recordingId";
const NAME_FIELD: &str = "name";
const MISSING_NAME: &str = "body/name Invalid input: expected string, received undefined";
const SHORT_NAME: &str = "body/name Too small: expected string to have >=1 characters";
const LONG_NAME: &str = "body/name Too big: expected string to have <=64 characters";
const TAKEN_NAME: &str = "Another recording of this project already has this name";
const LAST_RECORDING: &str = "A project keeps at least one recording";
const BUSY: &str = "A take is being recorded or saved in this project";
const INACTIVE: &str = "A take goes into the active recording only";
const TAKE_ELSEWHERE: &str = "This take is in another recording";
const INVALID_TAKE: &str = "body Invalid take";
const TAKE_LIMIT: usize = 256 * 1024 * 1024;
const SAMPLES_FIELD: &str = "samples";
const PLAYED_FIELD: &str = "played";
const TAKE_ID_FIELD: &str = "takeId";
const INVALID_CHANGE: &str = "body Invalid change of a take";
const OCTAVES: std::ops::RangeInclusive<i64> = -1..=1;
const GAINS_DB: std::ops::RangeInclusive<f64> = -24.0..=24.0;
const MOVES: std::ops::RangeInclusive<i64> = -96_000..=96_000;

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new()
        .route("/api/project/{projectId}/recording/list", get(handle_list))
        .route(
            "/api/project/{projectId}/recording/create",
            post(handle_create),
        )
        .route(
            "/api/project/{projectId}/recording/{recordingId}/edit",
            patch(handle_edit),
        )
        .route(
            "/api/project/{projectId}/recording/{recordingId}/activate",
            post(handle_activate),
        )
        .route(
            "/api/project/{projectId}/recording/{recordingId}/remove",
            delete(handle_remove),
        )
        .route(
            "/api/project/{projectId}/recording/{recordingId}/take",
            post(handle_insert_take),
        )
        .route(
            "/api/project/{projectId}/recording/{recordingId}/take/{takeId}",
            patch(handle_change_take),
        )
        .layer(DefaultBodyLimit::max(TAKE_LIMIT))
}

pub(crate) fn read_ids(
    raw_project_id: &str,
    raw_recording_id: &str,
) -> Result<(i64, i64), Failure> {
    let project_id = raw_project_id
        .parse::<i64>()
        .map_err(|_| invalid_number(PROJECT_ID))?;
    let recording_id = raw_recording_id
        .parse::<i64>()
        .map_err(|_| invalid_number(RECORDING_ID))?;
    Ok((project_id, recording_id))
}

pub(crate) fn missing_recording(project_id: i64, recording_id: i64) -> Failure {
    Failure::NotFound(format!(
        "Recording {recording_id} of project {project_id} not found"
    ))
}

async fn respond_with_list(state: &RouteState, project_id: i64) -> Result<Response<Body>, Failure> {
    let found = read(&state.storage, move |reader| {
        reader.project_name(project_id)
    })
    .await?;
    if found.is_none() {
        return Err(Failure::NotFound(missing_message(project_id)));
    }
    let recordings = read_recordings(&state.storage, project_id)
        .await
        .map_err(Failure::failed)?;
    let listed: Vec<Value> = recordings.iter().map(recording_item).collect();
    Ok(json_response(&json!({ "recordings": listed })))
}

async fn locked<Value>(
    state: &RouteState,
    project_id: i64,
    change: impl FnOnce(&Writer) -> Result<Value, BoxedError> + Send + 'static,
) -> Result<Value, Failure>
where
    Value: Send + 'static,
{
    let Some(editor) = begin_edit(&state.rooms, &state.storage, project_id).await else {
        return Err(Failure::Conflict(BUSY.to_owned()));
    };
    let written = write(&state.storage, change).await;
    state.rooms.end_session(project_id, editor);
    written
}

fn settle(
    outcome: RecordingOutcome,
    (project_id, recording_id): (i64, i64),
    refused: &str,
) -> Result<(), Failure> {
    match outcome {
        RecordingOutcome::Done => Ok(()),
        RecordingOutcome::Missing => Err(missing_recording(project_id, recording_id)),
        RecordingOutcome::Refused => Err(Failure::Conflict(refused.to_owned())),
    }
}

async fn announced(state: &RouteState, project_id: i64) -> Result<Response<Body>, Failure> {
    announce_recordings(&state.rooms, &state.storage, project_id).await;
    respond_with_list(state, project_id).await
}

async fn handle_list(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    finish(respond_with_list(&state, project_id).await)
}

async fn handle_create(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    finish(create(&state, project_id).await)
}

async fn create(state: &RouteState, project_id: i64) -> Result<Response<Body>, Failure> {
    let created = locked(state, project_id, move |writer| {
        writer.create_recording(project_id)
    })
    .await?;
    if created.is_none() {
        return Err(Failure::NotFound(missing_message(project_id)));
    }
    announced(state, project_id).await
}

async fn handle_edit(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
    request: Request<Body>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(ids) => ids,
        Err(failure) => return finish(Err(failure)),
    };
    let payload = match to_bytes(request.into_body(), BODY_LIMIT).await {
        Ok(payload) => payload,
        Err(error) => return finish(Err(Failure::failed(error))),
    };
    let name = match read_name(&payload) {
        Ok(name) => name,
        Err(failure) => return finish(Err(failure)),
    };
    finish(edit(&state, project_id, recording_id, name).await)
}

fn read_name(payload: &[u8]) -> Result<String, Failure> {
    let asked = serde_json::from_slice::<Value>(payload)
        .ok()
        .and_then(|body| Some(body.get(NAME_FIELD)?.as_str()?.trim().to_owned()))
        .ok_or_else(|| Failure::Invalid(MISSING_NAME.to_owned()))?;
    if asked.is_empty() {
        return Err(Failure::Invalid(SHORT_NAME.to_owned()));
    }
    if asked.chars().count() > NAME_MAX_LENGTH {
        return Err(Failure::Invalid(LONG_NAME.to_owned()));
    }
    Ok(asked)
}

async fn edit(
    state: &RouteState,
    project_id: i64,
    recording_id: i64,
    name: String,
) -> Result<Response<Body>, Failure> {
    #[cfg(feature = "measure")]
    state
        .storage
        .measure
        .protect_recording(project_id, recording_id);
    let outcome = write(&state.storage, move |writer| {
        writer.rename_recording(project_id, recording_id, &name)
    })
    .await?;
    settle(outcome, (project_id, recording_id), TAKEN_NAME)?;
    announced(state, project_id).await
}

async fn handle_activate(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(ids) => ids,
        Err(failure) => return finish(Err(failure)),
    };
    finish(activate(&state, project_id, recording_id).await)
}

async fn activate(
    state: &RouteState,
    project_id: i64,
    recording_id: i64,
) -> Result<Response<Body>, Failure> {
    let outcome = locked(state, project_id, move |writer| {
        writer.activate_recording(project_id, recording_id)
    })
    .await?;
    settle(outcome, (project_id, recording_id), BUSY)?;
    announced(state, project_id).await
}

async fn handle_remove(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(ids) => ids,
        Err(failure) => return finish(Err(failure)),
    };
    finish(remove(&state, project_id, recording_id).await)
}

async fn remove(
    state: &RouteState,
    project_id: i64,
    recording_id: i64,
) -> Result<Response<Body>, Failure> {
    #[cfg(feature = "measure")]
    state
        .storage
        .measure
        .invalidate_recording(project_id, recording_id);
    let outcome = locked(state, project_id, move |writer| {
        writer.remove_recording(project_id, recording_id)
    })
    .await?;
    settle(outcome, (project_id, recording_id), LAST_RECORDING)?;
    remove_left_takes(&state.storage, (project_id, recording_id)).await;
    announced(state, project_id).await
}

async fn handle_insert_take(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
    multipart: Multipart,
) -> Response<Body> {
    let ids = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(ids) => ids,
        Err(failure) => return finish(Err(failure)),
    };
    #[cfg(feature = "measure")]
    state.storage.measure.protect_recording(ids.0, ids.1);
    let area = upload_area(&state.storage.work_path);
    let target = UploadTarget {
        area: &area,
        blobs_path: &state.storage.blobs_path,
    };
    let form = match read_form(multipart, target).await {
        Ok(form) => form,
        Err(failure) => return finish(Err(failure)),
    };
    let inserted = match read_take(&form).await {
        Ok(take) => insert(&state, ids, take).await,
        Err(failure) => Err(failure),
    };
    form.discard().await;
    finish(inserted)
}

fn read_number<Number: std::str::FromStr>(form: &Form, name: &str) -> Result<Number, Failure> {
    let Field::Text(text) = form.field(name) else {
        return Err(Failure::Invalid(INVALID_TAKE.to_owned()));
    };
    text.trim()
        .parse()
        .map_err(|_| Failure::Invalid(INVALID_TAKE.to_owned()))
}

async fn read_samples(form: &Form, name: &str) -> Result<Option<Vec<f32>>, Failure> {
    let Field::File(file) = form.field(name) else {
        return Ok(None);
    };
    let bytes = tokio::fs::read(file.staged.path())
        .await
        .map_err(Failure::failed)?;
    let samples = bytes
        .as_chunks::<4>()
        .0
        .iter()
        .map(|sample| f32::from_le_bytes(*sample))
        .collect();
    Ok(Some(samples))
}

async fn read_take(form: &Form) -> Result<InsertedTake, Failure> {
    let Some(samples) = read_samples(form, SAMPLES_FIELD).await? else {
        return Err(Failure::Invalid(INVALID_TAKE.to_owned()));
    };
    let played = read_samples(form, PLAYED_FIELD).await?.unwrap_or_default();
    let format = TakeFormat {
        sample_rate: read_number(form, "sampleRate")?,
        frame_count: read_number(form, "frameCount")?,
        tempo: read_number(form, "tempo")?,
        transpose: read_number(form, "transpose")?,
        octave: read_number(form, "octave")?,
        gain_db: read_number(form, "gainDb")?,
        song_reaches_microphone: !played.is_empty(),
    };
    if !format.is_valid() {
        return Err(Failure::Invalid(INVALID_TAKE.to_owned()));
    }
    Ok(InsertedTake {
        id: read_number::<Uuid>(form, TAKE_ID_FIELD)?.to_string(),
        format,
        start_frame: read_number(form, "startFrame")?,
        moved_frames: read_number(form, "movedFrames")?,
        samples,
        played,
    })
}

async fn insert(
    state: &RouteState,
    (project_id, recording_id): (i64, i64),
    take: InsertedTake,
) -> Result<Response<Body>, Failure> {
    let inserted = insert_take(
        &state.rooms,
        &state.storage,
        (project_id, recording_id),
        take,
    )
    .await
    .map_err(Failure::failed)?;
    match inserted {
        TakeInsert::Inserted => respond_with_list(state, project_id).await,
        TakeInsert::Busy => Err(Failure::Conflict(BUSY.to_owned())),
        TakeInsert::Inactive => Err(Failure::Conflict(INACTIVE.to_owned())),
        TakeInsert::Elsewhere => Err(Failure::Conflict(TAKE_ELSEWHERE.to_owned())),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AskedChange {
    octave: Option<i64>,
    gain_db: Option<f64>,
    moved_frames: Option<i64>,
}

fn read_take_change(payload: &[u8]) -> Result<TakeChange, Failure> {
    serde_json::from_slice::<AskedChange>(payload)
        .ok()
        .filter(|asked| {
            asked.octave.is_some() || asked.gain_db.is_some() || asked.moved_frames.is_some()
        })
        .filter(|asked| asked.octave.is_none_or(|octave| OCTAVES.contains(&octave)))
        .filter(|asked| asked.gain_db.is_none_or(|gain| GAINS_DB.contains(&gain)))
        .filter(|asked| {
            asked
                .moved_frames
                .is_none_or(|frames| MOVES.contains(&frames))
        })
        .map(|asked| TakeChange {
            octave: asked.octave,
            gain_db: asked.gain_db,
            moved_frames: asked.moved_frames,
        })
        .ok_or_else(|| Failure::Invalid(INVALID_CHANGE.to_owned()))
}

async fn handle_change_take(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id, take_id)): Path<(String, String, String)>,
    request: Request<Body>,
) -> Response<Body> {
    let ids = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(ids) => ids,
        Err(failure) => return finish(Err(failure)),
    };
    let payload = match to_bytes(request.into_body(), BODY_LIMIT).await {
        Ok(payload) => payload,
        Err(error) => return finish(Err(Failure::failed(error))),
    };
    let change = match read_take_change(&payload) {
        Ok(change) => change,
        Err(failure) => return finish(Err(failure)),
    };
    finish(change_stored(state, ids, (take_id, change)).await)
}

async fn change_stored(
    state: RouteState,
    ids: (i64, i64),
    (take_id, change): (String, TakeChange),
) -> Result<Response<Body>, Failure> {
    #[cfg(feature = "measure")]
    state.storage.measure.protect_recording(ids.0, ids.1);
    let missing = format!("Take {take_id} of recording {} not found", ids.1);
    let changing =
        spawn(
            async move { change_take(&state.rooms, &state.storage, ids, (take_id, change)).await },
        );
    let outcome = changing
        .await
        .map_err(Failure::failed)?
        .map_err(Failure::failed)?;
    match outcome {
        TakeOutcome::Changed(take) => Ok(json_response(&json!({
            "octave": take.octave,
            "gainDb": take.gain_db,
            "movedFrames": take.moved_frames,
        }))),
        TakeOutcome::Missing => Err(Failure::NotFound(missing)),
        TakeOutcome::Busy => Err(Failure::Conflict(BUSY.to_owned())),
    }
}
