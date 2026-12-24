use std::{
    io::Cursor,
    path::{Path, PathBuf},
};

use axum::{
    body::Body,
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{
            CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, IF_NONE_MATCH, IF_RANGE,
        },
    },
    response::Response,
};
use musetric_db::blob_path;
use musetric_gpu::range::{ByteRange, parse};
use tokio::{
    fs::{File, metadata},
    io::{AsyncReadExt, AsyncSeekExt, SeekFrom},
};
use tokio_util::io::ReaderStream;

use crate::{
    cached_file::{CachedFile, CachedHeaders, DOWNLOAD_CACHE, REVALIDATE_CACHE},
    failure::Failure,
    storage::Storage,
};

const NO_STORE: &str = "no-store";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Keeping {
    Unchanging,
    Revalidated,
    Never,
}

impl Keeping {
    const fn cache_control(self) -> &'static str {
        match self {
            Self::Unchanging => DOWNLOAD_CACHE,
            Self::Revalidated => REVALIDATE_CACHE,
            Self::Never => NO_STORE,
        }
    }
}

pub(crate) struct CachedBlob {
    pub(crate) blob_id: String,
    pub(crate) filename: String,
    pub(crate) content_type: String,
    pub(crate) missing_message: String,
}

pub(crate) struct StoredBlob {
    pub(crate) blob_id: String,
    pub(crate) content_type: &'static str,
    pub(crate) missing_message: String,
}

pub(crate) async fn send_unchanging(
    storage: &Storage,
    request: &HeaderMap,
    blob: CachedBlob,
) -> Result<Response<Body>, Failure> {
    send_kept(storage, request, blob, Keeping::Unchanging).await
}

pub(crate) async fn send_revalidated(
    storage: &Storage,
    request: &HeaderMap,
    blob: CachedBlob,
) -> Result<Response<Body>, Failure> {
    send_kept(storage, request, blob, Keeping::Revalidated).await
}

pub(crate) async fn send_recording_piece(
    storage: &Storage,
    request: &HeaderMap,
    blob: CachedBlob,
) -> Result<Response<Body>, Failure> {
    send_kept(storage, request, blob, Keeping::Never).await
}

async fn send_kept(
    storage: &Storage,
    request: &HeaderMap,
    blob: CachedBlob,
    keeping: Keeping,
) -> Result<Response<Body>, Failure> {
    let path = blob_path(&storage.blobs_path, &blob.blob_id);
    let stat = metadata(&path)
        .await
        .map_err(|_| Failure::NotFound(blob.missing_message.clone()))?;
    let modified = stat
        .modified()
        .map_err(|_| Failure::NotFound(blob.missing_message))?;
    let size = stat.len();
    let file = CachedFile {
        filename: Some(blob.filename),
        content_type: blob.content_type,
        cache_control: keeping.cache_control(),
        size,
        modified,
    };
    let mut headers = CachedHeaders::create(&file).map_err(Failure::failed)?;
    if keeping == Keeping::Never {
        headers = headers.without_validators();
        if request
            .get(IF_NONE_MATCH)
            .and_then(|value| value.to_str().ok())
            .is_some_and(|value| value.trim() == "*")
        {
            return Ok(headers.respond_not_modified());
        }
    } else if headers.is_not_modified(request) {
        return Ok(headers.respond_not_modified());
    }
    if keeping == Keeping::Never && request.contains_key(IF_RANGE) {
        return Ok(headers.respond(size, open_stream(&path).await?));
    }
    match parse(request, size) {
        ByteRange::Full => Ok(headers.respond(size, open_stream(&path).await?)),
        ByteRange::Unsatisfiable => unsatisfiable(size),
        ByteRange::Partial(range) => {
            let body = open_stream_at(&path, range.start, range.end).await?;
            headers
                .respond_partial(range, size, body)
                .map_err(Failure::failed)
        }
    }
}

pub(crate) struct NamedFile {
    pub(crate) path: PathBuf,
    pub(crate) filename: String,
    pub(crate) content_type: &'static str,
    pub(crate) missing_message: String,
}

pub(crate) async fn send_named(file: NamedFile) -> Result<Response<Body>, Failure> {
    let stat = metadata(&file.path)
        .await
        .map_err(|_| Failure::NotFound(file.missing_message.clone()))?;
    let modified = stat
        .modified()
        .map_err(|_| Failure::NotFound(file.missing_message))?;
    let size = stat.len();
    let headers = CachedHeaders::create(&CachedFile {
        filename: Some(file.filename),
        content_type: file.content_type.to_owned(),
        cache_control: NO_STORE,
        size,
        modified,
    })
    .map_err(Failure::failed)?;
    Ok(headers.respond(size, open_stream(&file.path).await?))
}

pub(crate) async fn send_stored(
    storage: &Storage,
    blob: StoredBlob,
) -> Result<Response<Body>, Failure> {
    let path = blob_path(&storage.blobs_path, &blob.blob_id);
    let stat = metadata(&path)
        .await
        .map_err(|_| Failure::NotFound(blob.missing_message))?;
    let mut response = Response::new(open_stream(&path).await?);
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(blob.content_type));
    headers.insert(CONTENT_LENGTH, HeaderValue::from(stat.len()));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    Ok(response)
}

pub(crate) fn send_generated(content_type: &'static str, content: Vec<u8>) -> Response<Body> {
    let stream = ReaderStream::new(Cursor::new(content));
    let mut response = Response::new(Body::from_stream(stream));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    response
}

async fn open_stream(path: &Path) -> Result<Body, Failure> {
    let content = File::open(path).await.map_err(Failure::failed)?;
    Ok(Body::from_stream(ReaderStream::new(content)))
}

async fn open_stream_at(path: &Path, start: u64, end: u64) -> Result<Body, Failure> {
    let mut content = File::open(path).await.map_err(Failure::failed)?;
    content
        .seek(SeekFrom::Start(start))
        .await
        .map_err(Failure::failed)?;
    let taken = content.take(end - start + 1);
    Ok(Body::from_stream(ReaderStream::new(taken)))
}

fn unsatisfiable(size: u64) -> Result<Response<Body>, Failure> {
    let range = HeaderValue::from_str(&format!("bytes */{size}"))
        .map_err(|_| Failure::failed("the unsatisfiable content range is invalid"))?;
    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::RANGE_NOT_SATISFIABLE;
    response.headers_mut().insert(CONTENT_RANGE, range);
    Ok(response)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use axum::http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{
            CACHE_CONTROL, CONTENT_RANGE, ETAG, IF_NONE_MATCH, IF_RANGE, LAST_MODIFIED, RANGE,
        },
    };
    use http_body_util::BodyExt;

    use super::{CachedBlob, send_recording_piece, send_revalidated, send_unchanging};
    use crate::test_workspace::Workspace;

    fn blob() -> CachedBlob {
        CachedBlob {
            blob_id: "fixture-blob".to_owned(),
            filename: "fixture.wav".to_owned(),
            content_type: "audio/wav".to_owned(),
            missing_message: "missing".to_owned(),
        }
    }

    #[tokio::test]
    async fn recording_ranges_do_not_reuse_unverified_validators() {
        let workspace = Workspace::new();
        workspace.add_blob("fixture-blob", "abcdefghij");
        let storage = workspace.create_storage();
        let mut request = HeaderMap::new();
        request.insert(RANGE, HeaderValue::from_static("bytes=2-5"));
        let partial = send_recording_piece(&storage, &request, blob())
            .await
            .unwrap();
        assert_eq!(partial.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(partial.headers()[CONTENT_RANGE], "bytes 2-5/10");
        assert_eq!(partial.headers()[CACHE_CONTROL], "no-store");
        assert!(!partial.headers().contains_key(ETAG));
        assert!(!partial.headers().contains_key(LAST_MODIFIED));
        assert_eq!(
            partial.into_body().collect().await.unwrap().to_bytes(),
            "cdef"
        );

        for validator in [
            "\"different\"",
            "W/\"weak\"",
            "Wed, 21 Oct 2015 07:28:00 GMT",
            "legacy-unquoted",
        ] {
            request.insert(IF_RANGE, HeaderValue::from_str(validator).unwrap());
            request.insert(IF_NONE_MATCH, HeaderValue::from_static("legacy-unquoted"));
            let full = send_recording_piece(&storage, &request, blob())
                .await
                .unwrap();
            assert_eq!(full.status(), StatusCode::OK);
            assert!(!full.headers().contains_key(CONTENT_RANGE));
            assert_eq!(
                full.into_body().collect().await.unwrap().to_bytes(),
                "abcdefghij"
            );
        }
        request.remove(IF_RANGE);
        let legacy = send_recording_piece(&storage, &request, blob())
            .await
            .unwrap();
        assert_eq!(legacy.status(), StatusCode::PARTIAL_CONTENT);
        request.insert(IF_NONE_MATCH, HeaderValue::from_static("*"));
        let wildcard = send_recording_piece(&storage, &request, blob())
            .await
            .unwrap();
        assert_eq!(wildcard.status(), StatusCode::NOT_MODIFIED);
        request.remove(IF_NONE_MATCH);
        request.insert(RANGE, HeaderValue::from_static("bytes=100-101"));
        assert_eq!(
            send_recording_piece(&storage, &request, blob())
                .await
                .unwrap()
                .status(),
            StatusCode::RANGE_NOT_SATISFIABLE
        );
    }

    #[tokio::test]
    async fn a_file_that_its_address_names_is_kept_unasked() {
        let workspace = Workspace::new();
        workspace.add_blob("fixture-blob", "abcdefghij");
        let storage = workspace.create_storage();
        let mut request = HeaderMap::new();
        request.insert(RANGE, HeaderValue::from_static("bytes=2-5"));
        let response = send_unchanging(&storage, &request, blob()).await.unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[CONTENT_RANGE], "bytes 2-5/10");
        assert_eq!(response.headers()[CACHE_CONTROL], "public, max-age=86400");
        assert!(response.headers().contains_key(ETAG));
    }

    #[tokio::test]
    async fn an_answer_that_may_change_at_its_address_is_asked_for_again() {
        let workspace = Workspace::new();
        workspace.add_blob("fixture-blob", "abcdefghij");
        let storage = workspace.create_storage();
        let mut request = HeaderMap::new();
        let first = send_revalidated(&storage, &request, blob()).await.unwrap();
        assert_eq!(first.headers()[CACHE_CONTROL], "public, max-age=0");
        request.insert(IF_NONE_MATCH, first.headers()[ETAG].clone());
        let same = send_revalidated(&storage, &request, blob()).await.unwrap();
        assert_eq!(same.status(), StatusCode::NOT_MODIFIED);
        workspace.add_blob("fixture-blob", "ABCDEFGHIJ");
        workspace.age_blob("fixture-blob", Duration::from_secs(60));
        let changed = send_revalidated(&storage, &request, blob()).await.unwrap();
        assert_eq!(changed.status(), StatusCode::OK);
        assert_eq!(
            changed.into_body().collect().await.unwrap().to_bytes(),
            "ABCDEFGHIJ"
        );
    }
}
