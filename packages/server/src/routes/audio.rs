use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Request},
    response::Response,
    routing::get,
};
use musetric_db::{BoxedError, MASTER_TYPES, MasterType, Reader};
use serde_json::{Map, Value, json};

use crate::{
    blob_response::{
        CachedBlob, StoredBlob, send_generated, send_recording_piece as send_piece_blob,
        send_revalidated, send_stored, send_unchanging,
    },
    failure::{Failure, finish, invalid_number, invalid_option},
    recording::{Sounding, holds_piece, read_sounding, read_wave_blob},
    routes::{
        RouteState,
        item::json_response,
        recording::{missing_recording, read_ids},
    },
    storage::{Storage, read},
    wav,
};

const PIECE_FILENAME: &str = "take.wav";

const FLAC_FORMAT: &str = "flac";
const FLAC_CONTENT_TYPE: &str = "audio/flac";
const PEAKS_CONTENT_TYPE: &str = "application/octet-stream";
const PEAKS_FILENAME: &str = "waveform.bin";
const PEAK_COUNT: usize = 3840;
const PEAK_BYTE_LENGTH: usize = PEAK_COUNT * 2 * size_of::<f32>();
const PARAMS: &str = "params";
const PROJECT_ID: &str = "projectId";
const MASTER_FIELD: &str = "type";
const STEMS: [MasterType; 3] = [
    MasterType::Lead,
    MasterType::Backing,
    MasterType::Instrumental,
];

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new()
        .route("/api/audio/project/{projectId}/stems", get(stem_files))
        .route(
            "/api/audio/project/{projectId}/master/{type}/content/{blobId}",
            get(master_content),
        )
        .route(
            "/api/audio/project/{projectId}/master/{type}/wave",
            get(master_wave),
        )
        .route(
            "/api/audio/project/{projectId}/recording/{recordingId}/pieces",
            get(recording_pieces),
        )
        .route(
            "/api/audio/project/{projectId}/recording/{recordingId}/piece/{blobId}",
            get(recording_piece),
        )
        .route(
            "/api/audio/project/{projectId}/recording/{recordingId}/wave",
            get(recording_wave),
        )
}

async fn stem_files(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    finish(send_stem_files(&state.storage, project_id).await)
}

async fn master_content(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_type, blob_id)): Path<(String, String, String)>,
    request: Request<Body>,
) -> Response<Body> {
    let (project_id, master) = match read_master(&raw_project_id, &raw_type) {
        Ok(found) => found,
        Err(failure) => return finish(Err(failure)),
    };
    finish(
        send_master(
            &state.storage,
            (project_id, master),
            blob_id,
            request.headers(),
        )
        .await,
    )
}

fn read_master(raw_project_id: &str, raw_type: &str) -> Result<(i64, MasterType), Failure> {
    let project_id = raw_project_id
        .parse::<i64>()
        .map_err(|_| invalid_number(PROJECT_ID))?;
    let master = MasterType::parse(raw_type)
        .ok_or_else(|| invalid_option(PARAMS, MASTER_FIELD, &MASTER_TYPES.map(MasterType::name)))?;
    Ok((project_id, master))
}

async fn master_wave(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_type)): Path<(String, String)>,
    request: Request<Body>,
) -> Response<Body> {
    let (project_id, master) = match read_master(&raw_project_id, &raw_type) {
        Ok(found) => found,
        Err(failure) => return finish(Err(failure)),
    };
    finish(send_peaks(&state.storage, project_id, master, request.headers()).await)
}

async fn recording_pieces(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(found) => found,
        Err(failure) => return finish(Err(failure)),
    };
    finish(send_recording_pieces(&state.storage, project_id, recording_id).await)
}

async fn recording_piece(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id, blob_id)): Path<(String, String, String)>,
    request: Request<Body>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(found) => found,
        Err(failure) => return finish(Err(failure)),
    };
    finish(
        send_recording_piece(
            &state.storage,
            (project_id, recording_id),
            blob_id,
            request.headers(),
        )
        .await,
    )
}

async fn recording_wave(
    State(state): State<RouteState>,
    Path((raw_project_id, raw_recording_id)): Path<(String, String)>,
) -> Response<Body> {
    let (project_id, recording_id) = match read_ids(&raw_project_id, &raw_recording_id) {
        Ok(found) => found,
        Err(failure) => return finish(Err(failure)),
    };
    finish(send_recording_wave(&state.storage, project_id, recording_id).await)
}

fn missing_master(project_id: i64, master: MasterType) -> Failure {
    Failure::NotFound(format!(
        "Audio master for project {project_id} and type {} not found",
        master.name()
    ))
}

async fn read_master_blob(
    storage: &Arc<Storage>,
    project_id: i64,
    master: MasterType,
) -> Result<String, Failure> {
    read(storage, move |database| {
        database.master_blob(project_id, master)
    })
    .await?
    .ok_or_else(|| missing_master(project_id, master))
}

pub(crate) fn read_stem_files(
    database: &Reader,
    project_id: i64,
) -> Result<Map<String, Value>, BoxedError> {
    let mut files = Map::new();
    for stem in STEMS {
        if let Some(blob_id) = database.master_blob(project_id, stem)? {
            files.insert(stem.name().to_owned(), json!(blob_id));
        }
    }
    Ok(files)
}

async fn send_stem_files(
    storage: &Arc<Storage>,
    project_id: i64,
) -> Result<Response<Body>, Failure> {
    let files = read(storage, move |database| {
        read_stem_files(database, project_id)
    })
    .await?;
    let missing = STEMS
        .into_iter()
        .find(|stem| !files.contains_key(stem.name()));
    missing.map_or_else(
        || Ok(json_response(&Value::Object(files))),
        |stem| Err(missing_master(project_id, stem)),
    )
}

async fn send_master(
    storage: &Arc<Storage>,
    (project_id, master): (i64, MasterType),
    blob_id: String,
    request: &HeaderMap,
) -> Result<Response<Body>, Failure> {
    if read_master_blob(storage, project_id, master).await? != blob_id {
        return Err(missing_master(project_id, master));
    }
    let type_name = master.name();
    let project_name = read(storage, move |database| database.project_name(project_id))
        .await?
        .ok_or_else(|| Failure::NotFound(format!("Project with id {project_id} not found")))?;
    let suffix = if master == MasterType::Source {
        String::new()
    } else {
        format!("_{type_name}")
    };
    let blob = CachedBlob {
        missing_message: format!("Audio master blob for id {blob_id} not found"),
        blob_id,
        filename: format!("{project_name}{suffix}.{FLAC_FORMAT}"),
        content_type: FLAC_CONTENT_TYPE.to_owned(),
    };
    send_unchanging(storage, request, blob).await
}

async fn send_peaks(
    storage: &Arc<Storage>,
    project_id: i64,
    master: MasterType,
    request: &HeaderMap,
) -> Result<Response<Body>, Failure> {
    let master_name = master.name();
    let found = read(storage, move |database| {
        database.wave_blob(project_id, master)
    })
    .await?;
    let wave_blob_id = found.ok_or_else(|| {
        Failure::NotFound(format!(
            "Wave peaks for project {project_id} and master type {master_name} not found"
        ))
    })?;
    let blob = CachedBlob {
        missing_message: format!("Wave peaks blob for id {wave_blob_id} not found"),
        blob_id: wave_blob_id,
        filename: PEAKS_FILENAME.to_owned(),
        content_type: PEAKS_CONTENT_TYPE.to_owned(),
    };
    send_revalidated(storage, request, blob).await
}

async fn send_recording_pieces(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<Response<Body>, Failure> {
    let Some(Sounding {
        sample_rate,
        pieces,
    }) = read_sounding(storage, project_id, recording_id)
        .await
        .map_err(Failure::failed)?
    else {
        return Err(missing_recording(project_id, recording_id));
    };
    let listed: Vec<_> = pieces
        .iter()
        .map(|piece| {
            json!({
                "takeId": piece.take.id,
                "blobId": piece.blob_id,
                "sampleRate": sample_rate,
                "songStartFrame": piece.song_start_frame,
                "frameCount": piece.frame_count,
                "tempo": piece.take.tempo,
                "transpose": piece.take.transpose,
                "octave": piece.take.octave,
                "gainDb": piece.take.gain_db,
                "correctionDb": piece.take.correction_db,
                "movedFrames": piece.take.moved_frames,
                "songReachesMicrophone": piece.take.song_reaches_microphone,
            })
        })
        .collect();
    Ok(json_response(&json!({ "pieces": listed })))
}

async fn send_recording_piece(
    storage: &Arc<Storage>,
    (project_id, recording_id): (i64, i64),
    blob_id: String,
    request: &HeaderMap,
) -> Result<Response<Body>, Failure> {
    let held = holds_piece(storage, project_id, recording_id, &blob_id)
        .await
        .map_err(Failure::failed)?;
    if !held {
        return Err(Failure::NotFound(format!(
            "Recording piece {blob_id} of recording {recording_id} not found"
        )));
    }
    let blob = CachedBlob {
        missing_message: format!("Recording piece blob for id {blob_id} not found"),
        blob_id,
        filename: PIECE_FILENAME.to_owned(),
        content_type: wav::CONTENT_TYPE.to_owned(),
    };
    send_piece_blob(storage, request, blob).await
}

async fn send_recording_wave(
    storage: &Arc<Storage>,
    project_id: i64,
    recording_id: i64,
) -> Result<Response<Body>, Failure> {
    let found = read_wave_blob(storage, project_id, recording_id)
        .await
        .map_err(Failure::failed)?;
    let Some(wave_blob_id) = found.ok_or_else(|| missing_recording(project_id, recording_id))?
    else {
        return Ok(send_generated(
            PEAKS_CONTENT_TYPE,
            vec![0; PEAK_BYTE_LENGTH],
        ));
    };
    let blob = StoredBlob {
        missing_message: format!("Recording wave blob for id {wave_blob_id} not found"),
        blob_id: wave_blob_id,
        content_type: PEAKS_CONTENT_TYPE,
    };
    send_stored(storage, blob).await
}
