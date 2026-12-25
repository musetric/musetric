use std::{path::Path as FilePath, sync::Arc};

use axum::{
    Router,
    body::{Body, to_bytes},
    extract::{DefaultBodyLimit, FromRequest, Multipart, Path, State},
    http::{Request, StatusCode},
    response::Response,
    routing::{delete, get, patch, post},
};
use musetric_db::{
    NewPreview, NewProject, PROCESSING_STEPS, ProcessingStep, ProjectEdit, StepStatus, StepUpdate,
};
use musetric_media::{PcmRequest, SourceFailure, convert_to_flac, read_frame_count};
use serde_json::Value;

use crate::{
    blobs::{StagedBlob, close_area, project_area, stage_blob, upload_area},
    failure::{Failure, finish, invalid_number, invalid_option},
    form::{Field, Form, UploadTarget, UploadedFile, read_form},
    publish::publish,
    routes::{
        RouteState,
        item::{json_response, missing_message, read_items, respond_with_item},
    },
    storage::{Storage, read, write},
};

const UPLOAD_LIMIT: usize = 200 * 1024 * 1024;
const RETRY_LIMIT: usize = 4 * 1024;
const SAMPLE_RATE: u32 = 48000;
const NAME_MIN_LENGTH: usize = 3;
const UNSUPPORTED_AUDIO: &str = "The format of the uploaded file is not supported";
const SHORT_NAME: &str = "body/name Too small: expected string to have >=3 characters";
const MISSING_STEP: &str = "body/step Invalid input: expected string, received undefined";
const BODY: &str = "body";
const PROJECT_ID: &str = "projectId";
const STEP_FIELD: &str = "step";

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new()
        .route("/api/project/list", get(handle_list))
        .route("/api/project/{projectId}", get(handle_get))
        .route("/api/project/{projectId}/retry", post(handle_retry))
        .route("/api/project/create", post(handle_create))
        .route("/api/project/{projectId}/edit", patch(handle_edit))
        .route("/api/project/{projectId}/remove", delete(handle_remove))
        .layer(DefaultBodyLimit::max(UPLOAD_LIMIT))
}

async fn handle_list(State(state): State<RouteState>) -> Response<Body> {
    finish(read_items(&state).await.map(|items| json_response(&items)))
}

async fn handle_get(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    respond_with_item(&state, project_id).await
}

async fn handle_retry(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
    request: Request<Body>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    let payload = match to_bytes(request.into_body(), RETRY_LIMIT).await {
        Ok(payload) => payload,
        Err(error) => return finish(Err(Failure::failed(error))),
    };
    let step = match read_step(&payload) {
        Ok(step) => step,
        Err(failure) => return finish(Err(failure)),
    };
    match retry(&state, project_id, step).await {
        Ok(()) => respond_with_item(&state, project_id).await,
        Err(failure) => finish(Err(failure)),
    }
}

fn read_step(payload: &[u8]) -> Result<ProcessingStep, Failure> {
    let asked = serde_json::from_slice::<Value>(payload)
        .ok()
        .and_then(|body| Some(body.get(STEP_FIELD)?.as_str()?.to_owned()))
        .ok_or_else(|| Failure::Invalid(MISSING_STEP.to_owned()))?;
    ProcessingStep::parse(&asked).ok_or_else(|| {
        invalid_option(
            BODY,
            STEP_FIELD,
            &PROCESSING_STEPS.map(ProcessingStep::name),
        )
    })
}

async fn retry(state: &RouteState, project_id: i64, step: ProcessingStep) -> Result<(), Failure> {
    let found = read(&state.storage, move |reader| reader.project(project_id)).await?;
    if found.is_none() {
        return Err(Failure::NotFound(missing_message(project_id)));
    }
    let states = read(&state.storage, move |reader| reader.step_states(project_id)).await?;
    let current = states
        .iter()
        .find(|recorded| recorded.step == step)
        .map(|recorded| recorded.status);
    let retried = match current {
        Some(StepStatus::Failed) => true,
        Some(StepStatus::Pending) => state.executor.device_rests(),
        _ => false,
    };
    if !retried {
        return Err(Failure::NotFound(format!(
            "Processing step {} is not failed",
            step.name()
        )));
    }
    write(&state.storage, move |writer| {
        writer.set_step_status(&StepUpdate {
            project_id,
            step,
            status: StepStatus::Pending,
            error: None,
            required: StepStatus::Failed,
            attempt_id: None,
        })
    })
    .await?;
    state.executor.start_device_now();
    state.queue.retry(project_id, step);
    Ok(())
}

async fn handle_create(State(state): State<RouteState>, multipart: Multipart) -> Response<Body> {
    let form = match read_upload(&state.storage, multipart).await {
        Ok(form) => form,
        Err(failure) => return finish(Err(failure)),
    };
    let created = create(&state, &form).await;
    if created.is_err() {
        form.discard().await;
    }
    match created {
        Ok(project_id) => {
            state.queue.wake();
            respond_with_item(&state, project_id).await
        }
        Err(failure) => finish(Err(failure)),
    }
}

async fn handle_edit(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
    request: Request<Body>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    let multipart = match Multipart::from_request(request, &()).await {
        Ok(multipart) => multipart,
        Err(rejection) => return finish(Err(Failure::failed(rejection.body_text()))),
    };
    let form = match read_upload(&state.storage, multipart).await {
        Ok(form) => form,
        Err(failure) => return finish(Err(failure)),
    };
    let edited = edit(&state, project_id, &form).await;
    if edited.is_err() {
        form.discard().await;
    }
    match edited {
        Ok(()) => respond_with_item(&state, project_id).await,
        Err(failure) => finish(Err(failure)),
    }
}

async fn handle_remove(
    State(state): State<RouteState>,
    Path(raw_project_id): Path<String>,
) -> Response<Body> {
    let Ok(project_id) = raw_project_id.parse::<i64>() else {
        return finish(Err(invalid_number(PROJECT_ID)));
    };
    finish(remove(&state, project_id).await)
}

async fn read_upload(storage: &Arc<Storage>, multipart: Multipart) -> Result<Form, Failure> {
    let area = upload_area(&storage.work_path);
    read_form(
        multipart,
        UploadTarget {
            area: &area,
            blobs_path: &storage.blobs_path,
        },
    )
    .await
}

fn staged_preview(preview: Option<&UploadedFile>) -> Vec<&StagedBlob> {
    preview.map(|file| &file.staged).into_iter().collect()
}

async fn create(state: &RouteState, form: &Form) -> Result<i64, Failure> {
    let input = read_create_input(form)?;
    let song = normalize_song(&state.storage, input.song).await?;
    let project = NewProject {
        name: input.name,
        song_blob_id: song.staged.blob_id().to_owned(),
        sample_rate: i64::from(SAMPLE_RATE),
        frame_count: song.frame_count,
        preview: input.preview.map(create_preview),
    };
    let mut staged = staged_preview(input.preview);
    staged.push(&song.staged);
    publish(&state.storage, &staged, move |writer| {
        writer.create_project(&project)
    })
    .await
    .map_err(Failure::failed)
}

async fn edit(state: &RouteState, project_id: i64, form: &Form) -> Result<(), Failure> {
    let input = read_edit_input(form)?;
    let change = ProjectEdit {
        project_id,
        name: input.name,
        preview: input.preview.map(create_preview),
        without_preview: input.without_preview,
    };
    let found = publish(
        &state.storage,
        &staged_preview(input.preview),
        move |writer| writer.edit_project(&change),
    )
    .await
    .map_err(Failure::failed)?;
    if found {
        return Ok(());
    }
    Err(Failure::NotFound(missing_message(project_id)))
}

async fn remove(state: &RouteState, project_id: i64) -> Result<Response<Body>, Failure> {
    #[cfg(feature = "measure")]
    state.storage.measure.invalidate_project(project_id);
    let removed = write(&state.storage, move |writer| {
        writer.remove_project(project_id)
    })
    .await?;
    if !removed {
        return Err(Failure::NotFound(missing_message(project_id)));
    }
    state.queue.cancel_project(project_id);
    close_area(&project_area(&state.storage.work_path, project_id)).await;
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::OK;
    Ok(response)
}

fn create_preview(file: &UploadedFile) -> NewPreview {
    NewPreview {
        blob_id: file.staged.blob_id().to_owned(),
        filename: file.filename.clone(),
        content_type: file.content_type.clone(),
    }
}

struct CreateInput<'form> {
    song: &'form UploadedFile,
    name: String,
    preview: Option<&'form UploadedFile>,
}

fn read_create_input(form: &Form) -> Result<CreateInput<'_>, Failure> {
    let mut issues = Vec::new();
    let uploaded_song = read_file(form, "song", &mut issues, true);
    let given_name = read_name(form, &mut issues, true);
    let preview = read_file(form, "preview", &mut issues, false);
    match (uploaded_song, given_name) {
        (Some(song), Some(name)) if issues.is_empty() => Ok(CreateInput {
            song,
            name,
            preview,
        }),
        _ => Err(Failure::Invalid(issues.join(", "))),
    }
}

struct EditInput<'form> {
    name: Option<String>,
    preview: Option<&'form UploadedFile>,
    without_preview: bool,
}

fn read_edit_input(form: &Form) -> Result<EditInput<'_>, Failure> {
    let mut issues = Vec::new();
    let name = read_name(form, &mut issues, false);
    let preview = read_file(form, "preview", &mut issues, false);
    let without_preview = read_without_preview(form, &mut issues);
    if issues.is_empty() {
        return Ok(EditInput {
            name,
            preview,
            without_preview,
        });
    }
    Err(Failure::Invalid(issues.join(", ")))
}

fn read_file<'form>(
    form: &'form Form,
    name: &str,
    issues: &mut Vec<String>,
    required: bool,
) -> Option<&'form UploadedFile> {
    match form.field(name) {
        Field::File(file) => Some(file),
        Field::Missing if !required => None,
        other => {
            issues.push(format!(
                "body/{name} Invalid input: expected file, received {}",
                other.describe()
            ));
            None
        }
    }
}

fn read_name(form: &Form, issues: &mut Vec<String>, required: bool) -> Option<String> {
    match form.field("name") {
        Field::Text(value) if value.encode_utf16().count() >= NAME_MIN_LENGTH => {
            Some(value.to_owned())
        }
        Field::Text(_) => {
            issues.push(SHORT_NAME.to_owned());
            None
        }
        Field::Missing if !required => None,
        other => {
            issues.push(format!(
                "body/name Invalid input: expected string, received {}",
                other.describe()
            ));
            None
        }
    }
}

fn read_without_preview(form: &Form, issues: &mut Vec<String>) -> bool {
    match form.field("withoutPreview") {
        Field::Text("true") => true,
        Field::Text("false") | Field::Missing => false,
        other => {
            issues.push(format!(
                "body/withoutPreview Invalid input: expected boolean, received {}",
                other.describe()
            ));
            false
        }
    }
}

struct NormalizedSong {
    staged: StagedBlob,
    frame_count: i64,
}

async fn normalize_song(
    storage: &Arc<Storage>,
    uploaded: &UploadedFile,
) -> Result<NormalizedSong, Failure> {
    let area = upload_area(&storage.work_path);
    let normalized = stage_blob(&area, &storage.blobs_path);
    let measured = convert_and_measure(storage, uploaded.staged.path(), normalized.path()).await;
    let frame_count = match measured {
        Ok(frame_count) => frame_count,
        Err(failure) => {
            normalized.discard().await;
            return Err(failure);
        }
    };
    uploaded.staged.discard().await;
    Ok(NormalizedSong {
        staged: normalized,
        frame_count,
    })
}

async fn convert_and_measure(
    storage: &Arc<Storage>,
    from: &FilePath,
    to: &FilePath,
) -> Result<i64, Failure> {
    let request = PcmRequest {
        from,
        sample_rate: SAMPLE_RATE,
    };
    convert_to_flac(storage.pcm.as_ref(), request, to)
        .await
        .map_err(|failure| {
            if failure.is::<SourceFailure>() {
                Failure::Unsupported(format!("{UNSUPPORTED_AUDIO}: {failure}"))
            } else {
                Failure::failed(failure)
            }
        })?;
    let frames = read_frame_count(to).await.map_err(Failure::failed)?;
    i64::try_from(frames).map_err(Failure::failed)
}
