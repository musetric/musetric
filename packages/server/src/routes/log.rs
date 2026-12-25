use axum::{
    Json, Router,
    body::Body,
    extract::{DefaultBodyLimit, State},
    http::{
        HeaderValue, StatusCode,
        header::{CONTENT_DISPOSITION, CONTENT_TYPE},
    },
    response::Response,
    routing::get,
};
use log::Level;
use serde::Deserialize;
use time::OffsetDateTime;
use tokio::task::spawn_blocking;

use crate::{
    blob_response::send_generated,
    failure::{Failure, finish},
    kept_log::Line,
    routes::RouteState,
};

const BODY_LIMIT: usize = 512 * 1024;
const CONTENT: &str = "text/plain; charset=utf-8";
const DISPOSITION: &str = "attachment; filename*=UTF-8''musetric-log.txt";
const NANOS_PER_MILLI: i128 = 1_000_000;

pub(crate) fn create_router() -> Router<RouteState> {
    Router::new()
        .route("/api/log", get(handle_read).post(handle_write))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SentLevel {
    Info,
    Warn,
    Error,
}

impl From<SentLevel> for Level {
    fn from(level: SentLevel) -> Self {
        match level {
            SentLevel::Info => Self::Info,
            SentLevel::Warn => Self::Warn,
            SentLevel::Error => Self::Error,
        }
    }
}

#[derive(Deserialize)]
struct SentLine {
    at: i64,
    level: SentLevel,
    text: String,
}

#[derive(Deserialize)]
struct SentLines {
    source: String,
    lines: Vec<SentLine>,
}

async fn handle_write(
    State(state): State<RouteState>,
    Json(sent): Json<SentLines>,
) -> Response<Body> {
    let written = spawn_blocking(move || {
        for line in sent.lines {
            let Ok(at) =
                OffsetDateTime::from_unix_timestamp_nanos(i128::from(line.at) * NANOS_PER_MILLI)
            else {
                continue;
            };
            state.log.write(&Line {
                at,
                level: line.level.into(),
                source: &sent.source,
                text: &line.text,
            });
        }
    })
    .await;
    finish(written.map_err(Failure::failed).map(|()| {
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::NO_CONTENT;
        response
    }))
}

async fn handle_read(State(state): State<RouteState>) -> Response<Body> {
    let read = spawn_blocking(move || state.log.read()).await;
    finish(read.map_err(Failure::failed).and_then(|content| {
        let mut response = send_generated(CONTENT, content.map_err(Failure::failed)?);
        let headers = response.headers_mut();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static(CONTENT));
        headers.insert(CONTENT_DISPOSITION, HeaderValue::from_static(DISPOSITION));
        Ok(response)
    }))
}
