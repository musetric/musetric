use std::sync::Arc;

use axum::{
    Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, Request},
    response::Response,
    routing::get,
};

use crate::{
    blob_response::{CachedBlob, send_unchanging},
    failure::{Failure, finish},
    routes::RouteState,
    storage::{Storage, read},
};

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new().route("/api/preview/{blobId}", get(handle))
}

async fn handle(
    State(state): State<RouteState>,
    Path(blob_id): Path<String>,
    request: Request<Body>,
) -> Response<Body> {
    finish(send(&state.storage, blob_id, request.headers()).await)
}

async fn send(
    storage: &Arc<Storage>,
    blob_id: String,
    request: &HeaderMap,
) -> Result<Response<Body>, Failure> {
    let missing_message = format!("Preview {blob_id} not found");
    let found = read(storage, move |database| database.preview(&blob_id)).await?;
    let Some(preview) = found else {
        return Err(Failure::NotFound(missing_message));
    };
    let blob = CachedBlob {
        blob_id: preview.blob_id,
        filename: preview.filename,
        content_type: preview.content_type,
        missing_message,
    };
    send_unchanging(storage, request, blob).await
}
