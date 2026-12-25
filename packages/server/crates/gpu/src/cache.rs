use std::{
    collections::HashMap,
    error::Error,
    fmt::{Display, Formatter, Write},
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex, PoisonError},
    time::{Duration, Instant, UNIX_EPOCH},
};

use reqwest::{Certificate, Client, StatusCode, header::RANGE};
use sha2::{Digest, Sha256};
use tokio::{
    fs::{File, OpenOptions, create_dir_all, metadata, read_to_string, remove_file, rename, write},
    io::{AsyncReadExt, AsyncWriteExt},
    sync::{Mutex as FileLock, MutexGuard as FileHeld, Notify},
    time::{sleep, timeout},
};

use crate::host::BoxedError;

pub struct Downloads {
    client: Client,
    try_now: Notify,
}

impl Downloads {
    pub fn create() -> Result<Self, BoxedError> {
        let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
            .iter()
            .map(|certificate| Certificate::from_der(certificate))
            .collect::<Result<Vec<_>, _>>()?;
        let client = Client::builder()
            .tls_certs_only(roots)
            .read_timeout(STALL_LIMIT)
            .build()?;
        Ok(Self {
            client,
            try_now: Notify::new(),
        })
    }

    pub fn try_now(&self) {
        self.try_now.notify_waiters();
    }

    async fn listen<T>(
        &self,
        reception: &mut Reception<'_>,
        network: impl Future<Output = T>,
    ) -> Result<T, Fault> {
        tokio::pin!(network);
        loop {
            tokio::select! {
                heard = &mut network => return Ok(heard),
                () = self.try_now.notified(), if reception.quiet() => {
                    reception.start_over();
                    return Err(Fault::Hurried);
                }
                () = sleep(WAIT_BEAT) => reception.beat(),
            }
        }
    }
}

const STALL_LIMIT: Duration = Duration::from_secs(30);
const QUIET_LIMIT: Duration = Duration::from_secs(5);
const LONGEST_PAUSE: Duration = Duration::from_secs(30);
const PARTIAL_SUFFIX: &str = ".part";
const MANIFEST_SUFFIX: &str = ".verified";
const DOWNLOAD_ATTEMPTS: u32 = 3;
const RETRY_DELAY: Duration = Duration::from_secs(1);
const REPORT_INTERVAL: Duration = Duration::from_millis(200);
const WAIT_BEAT: Duration = Duration::from_secs(1);
const READ_BUFFER_BYTE_LENGTH: usize = 64 * 1024;
const SPACE_RESERVE: u64 = 256 * 1024 * 1024;
const MEGABYTE: u64 = 1024 * 1024;

type FileLocks = Mutex<HashMap<PathBuf, Arc<FileLock<()>>>>;

static FILE_LOCKS: LazyLock<FileLocks> = LazyLock::new(Mutex::default);

fn file_lock(path: &Path) -> Arc<FileLock<()>> {
    let mut locks = FILE_LOCKS.lock().unwrap_or_else(PoisonError::into_inner);
    Arc::clone(locks.entry(path.to_path_buf()).or_default())
}

async fn wait_for_file<'lock>(
    lock: &'lock FileLock<()>,
    model: &ModelFile,
    report: DownloadReport<'_>,
) -> FileHeld<'lock, ()> {
    let waiting = lock.lock();
    tokio::pin!(waiting);
    let partial_path = with_suffix(&model.path, PARTIAL_SUFFIX);
    loop {
        if let Ok(held) = timeout(WAIT_BEAT, &mut waiting).await {
            return held;
        }
        let downloaded = metadata(&partial_path).await.map_or(0, |stat| stat.len());
        report(&progress(model, downloaded, DownloadStatus::Processing));
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DownloadStatus {
    Processing,
    Waiting,
    Cached,
    Done,
}

impl DownloadStatus {
    #[must_use]
    pub fn name(self) -> &'static str {
        match self {
            Self::Processing => "processing",
            Self::Waiting => "waiting",
            Self::Cached => "cached",
            Self::Done => "done",
        }
    }
}

pub struct Download<'file> {
    pub label: &'file str,
    pub file: &'file str,
    pub downloaded: u64,
    pub total: u64,
    pub status: DownloadStatus,
}

pub type DownloadReport<'report> = &'report (dyn Fn(&Download) + Send + Sync);

pub struct ModelFile {
    pub label: String,
    pub file: String,
    pub url: String,
    pub sha256: String,
    pub bytes: u64,
    pub path: PathBuf,
}

pub async fn ensure_model_file(
    downloads: &Downloads,
    model: &ModelFile,
    report: DownloadReport<'_>,
) -> Result<PathBuf, BoxedError> {
    let lock = file_lock(&model.path);
    let _held = wait_for_file(&lock, model, report).await;
    if let Some(size) = read_cached_size(model).await {
        report(&Download {
            label: &model.label,
            file: &model.file,
            downloaded: size,
            total: size,
            status: DownloadStatus::Cached,
        });
        return Ok(model.path.clone());
    }
    let manifest_path = with_suffix(&model.path, MANIFEST_SUFFIX);
    let _ = remove_file(&model.path).await;
    let _ = remove_file(&manifest_path).await;
    if let Some(directory) = model.path.parent() {
        create_dir_all(directory).await?;
    }
    let partial_path = with_suffix(&model.path, PARTIAL_SUFFIX);
    download_with_retries(downloads, model, &partial_path, report).await?;
    rename(&partial_path, &model.path).await?;
    let size = metadata(&model.path).await?.len();
    write(
        &manifest_path,
        create_manifest(&model.path, &model.sha256).await?,
    )
    .await?;
    report(&Download {
        label: &model.label,
        file: &model.file,
        downloaded: size,
        total: size,
        status: DownloadStatus::Done,
    });
    Ok(model.path.clone())
}

struct Reception<'job> {
    model: &'job ModelFile,
    report: DownloadReport<'job>,
    downloaded: u64,
    heard: Instant,
    reported: Instant,
    pause: Duration,
}

impl Reception<'_> {
    fn quiet(&self) -> bool {
        self.heard.elapsed() >= QUIET_LIMIT
    }

    fn beat(&mut self) {
        self.reported = Instant::now();
        let status = if self.quiet() {
            DownloadStatus::Waiting
        } else {
            DownloadStatus::Processing
        };
        (self.report)(&progress(self.model, self.downloaded, status));
    }

    fn hear(&mut self, downloaded: u64) {
        let due = self.quiet() || self.reported.elapsed() >= REPORT_INTERVAL;
        self.downloaded = downloaded;
        self.start_over();
        if due {
            self.beat();
        }
    }

    fn start_over(&mut self) {
        self.heard = Instant::now();
        self.pause = RETRY_DELAY;
    }

    fn next_pause(&mut self, cause: &str) -> Duration {
        let pause = self.pause;
        if pause == RETRY_DELAY {
            log::warn!("the download of {} broke off: {cause}", self.model.file);
        }
        self.pause = (pause * 2).min(LONGEST_PAUSE);
        pause
    }
}

enum Fault {
    Broken(String),
    Hurried,
    Refused(BoxedError),
}

impl From<io::Error> for Fault {
    fn from(error: io::Error) -> Self {
        Self::Refused(format!("Could not save the model: {error}").into())
    }
}

async fn download_with_retries(
    downloads: &Downloads,
    model: &ModelFile,
    partial_path: &Path,
    report: DownloadReport<'_>,
) -> Result<(), BoxedError> {
    let mut reception = Reception {
        model,
        report,
        downloaded: 0,
        heard: Instant::now(),
        reported: Instant::now(),
        pause: RETRY_DELAY,
    };
    let mut attempt = 1;
    loop {
        match run_download(downloads, model, partial_path, &mut reception).await {
            Ok(()) => return Ok(()),
            Err(Fault::Hurried) => {}
            Err(Fault::Broken(cause)) => {
                let pause = sleep(reception.next_pause(&cause));
                let _ = downloads.listen(&mut reception, pause).await;
            }
            Err(Fault::Refused(error)) => {
                if attempt == DOWNLOAD_ATTEMPTS || error.is::<NoRoom>() {
                    return Err(error);
                }
                sleep(RETRY_DELAY * attempt).await;
                attempt += 1;
            }
        }
    }
}

async fn run_download(
    downloads: &Downloads,
    model: &ModelFile,
    partial_path: &Path,
    reception: &mut Reception<'_>,
) -> Result<(), Fault> {
    let partial_size = metadata(partial_path).await.map_or(0, |stat| stat.len());
    reception.downloaded = partial_size;
    reception.beat();
    if partial_size < model.bytes {
        ensure_room(model, partial_path, model.bytes - partial_size).map_err(Fault::Refused)?;
        let asked = start_download(&downloads.client, model, partial_size);
        let started = downloads.listen(reception, asked).await??;
        let mut file = open_partial(partial_path, started.resume_from).await?;
        let mut response = started.response;
        let mut downloaded = started.resume_from;
        while let Some(chunk) = downloads
            .listen(reception, response.chunk())
            .await?
            .map_err(|error| describe_failure(model, error))?
        {
            file.write_all(&chunk).await?;
            downloaded += chunk.len() as u64;
            reception.hear(downloaded);
        }
        file.flush().await?;
        if downloaded < model.bytes {
            return Err(Fault::Broken("the answer ended early".to_owned()));
        }
    }
    let mut hasher = Sha256::new();
    update_from_file(partial_path, &mut hasher).await?;
    let digest = read_digest(hasher);
    if digest != model.sha256 {
        let _ = remove_file(partial_path).await;
        return Err(Fault::Refused(
            format!(
                "Downloaded {} checksum mismatch: expected {}, got {digest}",
                model.label, model.sha256
            )
            .into(),
        ));
    }
    Ok(())
}

struct StartedDownload {
    response: reqwest::Response,
    resume_from: u64,
}

async fn start_download(
    client: &Client,
    model: &ModelFile,
    partial_size: u64,
) -> Result<StartedDownload, Fault> {
    let mut request = client.get(&model.url);
    if partial_size > 0 {
        request = request.header(RANGE, format!("bytes={partial_size}-"));
    }
    let response = request
        .send()
        .await
        .map_err(|error| describe_failure(model, error))?;
    let status = response.status();
    if !status.is_success() {
        let answer = format!("HTTP {}", status.as_u16());
        return Err(if passes(status) {
            Fault::Broken(answer)
        } else {
            Fault::Refused(format!("Failed to download {}: {answer}", model.label).into())
        });
    }
    let resume_from = if status == StatusCode::PARTIAL_CONTENT {
        partial_size
    } else {
        0
    };
    Ok(StartedDownload {
        response,
        resume_from,
    })
}

fn passes(status: StatusCode) -> bool {
    status.is_server_error()
        || status == StatusCode::TOO_MANY_REQUESTS
        || status == StatusCode::REQUEST_TIMEOUT
}

fn describe_failure(model: &ModelFile, error: reqwest::Error) -> Fault {
    if error.is_connect() && is_untrusted(&error) {
        return Fault::Refused(
            format!(
                "Failed to download {}: the connection to the server is not trusted",
                model.label
            )
            .into(),
        );
    }
    Fault::Broken(format!("{:?}", error.without_url()))
}

fn is_untrusted(error: &reqwest::Error) -> bool {
    let mut source = error.source();
    while let Some(cause) = source {
        let failed = cause.downcast_ref::<io::Error>();
        if failed.is_some_and(|found| found.kind() == ErrorKind::InvalidData) {
            return true;
        }
        source = match failed.and_then(io::Error::get_ref) {
            Some(inner) => Some(inner),
            None => cause.source(),
        };
    }
    false
}

fn ensure_room(model: &ModelFile, partial_path: &Path, needed: u64) -> Result<(), BoxedError> {
    let directory = partial_path
        .parent()
        .ok_or("The model path has no directory")?;
    let available = fs4::available_space(directory)?;
    if needed.saturating_add(SPACE_RESERVE) <= available {
        return Ok(());
    }
    Err(NoRoom(format!(
        "Not enough free space to download {}: it needs {} MB more, and {} MB are free",
        model.label,
        needed.div_ceil(MEGABYTE),
        available / MEGABYTE
    ))
    .into())
}

#[derive(Debug)]
struct NoRoom(String);

impl Display for NoRoom {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl Error for NoRoom {}

async fn open_partial(partial_path: &Path, resume_from: u64) -> io::Result<File> {
    if resume_from > 0 {
        return OpenOptions::new().append(true).open(partial_path).await;
    }
    File::create(partial_path).await
}

fn progress(model: &ModelFile, downloaded: u64, status: DownloadStatus) -> Download<'_> {
    Download {
        label: &model.label,
        file: &model.file,
        downloaded,
        total: model.bytes,
        status,
    }
}

#[must_use]
pub fn kept_files(model: &ModelFile) -> [PathBuf; 3] {
    [
        model.path.clone(),
        with_suffix(&model.path, MANIFEST_SUFFIX),
        with_suffix(&model.path, PARTIAL_SUFFIX),
    ]
}

pub async fn has_verified_copy(model: &ModelFile) -> bool {
    read_cached_size(model).await.is_some()
}

async fn read_cached_size(model: &ModelFile) -> Option<u64> {
    let stat = metadata(&model.path).await.ok()?;
    if !stat.is_file() {
        return None;
    }
    let manifest = create_manifest(&model.path, &model.sha256).await.ok()?;
    let manifest_path = with_suffix(&model.path, MANIFEST_SUFFIX);
    if read_to_string(&manifest_path)
        .await
        .is_ok_and(|stored| stored == manifest)
    {
        return Some(stat.len());
    }
    let mut hasher = Sha256::new();
    update_from_file(&model.path, &mut hasher).await.ok()?;
    if read_digest(hasher) != model.sha256 {
        return None;
    }
    write(&manifest_path, manifest).await.ok()?;
    Some(stat.len())
}

async fn create_manifest(path: &Path, sha256: &str) -> Result<String, BoxedError> {
    let stat = metadata(path).await?;
    let modified = stat
        .modified()?
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_nanos();
    Ok(format!(
        "size={} modified={modified} sha256={sha256}",
        stat.len()
    ))
}

async fn update_from_file(path: &Path, hasher: &mut Sha256) -> io::Result<()> {
    let mut file = File::open(path).await?;
    let mut buffer = vec![0_u8; READ_BUFFER_BYTE_LENGTH];
    loop {
        let read = file.read(&mut buffer).await?;
        if read == 0 {
            return Ok(());
        }
        hasher.update(&buffer[..read]);
    }
}

fn read_digest(hasher: Sha256) -> String {
    hasher
        .finalize()
        .iter()
        .fold(String::new(), |mut text, byte| {
            let _ = write!(text, "{byte:02x}");
            text
        })
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

#[cfg(test)]
mod tests {
    use std::{
        env::temp_dir,
        future::ready,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
    };

    use axum::{Router, routing::get};
    use sha2::{Digest, Sha256};
    use tokio::{
        fs::read,
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
        sync::Notify,
        time::sleep,
    };
    use uuid::Uuid;

    use super::{
        Download, DownloadStatus, Downloads, ModelFile, WAIT_BEAT, ensure_model_file, read_digest,
    };

    fn serve_counted(requests: Arc<AtomicUsize>, body: Vec<u8>) -> Router {
        Router::new().route(
            "/model",
            get(move || {
                requests.fetch_add(1, Ordering::SeqCst);
                ready(body.clone())
            }),
        )
    }

    async fn answer_when_open(gate: Arc<Notify>, body: Vec<u8>) -> Vec<u8> {
        gate.notified().await;
        body
    }

    fn serve_gated(gate: Arc<Notify>, body: Vec<u8>) -> Router {
        Router::new().route(
            "/model",
            get(move || answer_when_open(Arc::clone(&gate), body.clone())),
        )
    }

    async fn serve(application: Router) -> String {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the server should bind");
        let address = listener
            .local_addr()
            .expect("the server should have an address");
        tokio::spawn(async move { axum::serve(listener, application).await });
        format!("http://{address}/model")
    }

    async fn serve_in_pieces(piece: usize, body: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("the server should bind");
        let address = listener
            .local_addr()
            .expect("the server should have an address");
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut request = vec![0; 4096];
                let read = socket.read(&mut request).await.unwrap_or(0);
                let asked = String::from_utf8_lossy(&request[..read]).to_lowercase();
                let from = asked
                    .split_once("range: bytes=")
                    .and_then(|(_, range)| range.split_once('-')?.0.parse().ok())
                    .unwrap_or(0);
                let rest: &[u8] = &body[from..];
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\ncontent-length: {}\r\n\r\n",
                    rest.len()
                );
                let _ = socket.write_all(head.as_bytes()).await;
                let _ = socket.write_all(&rest[..piece.min(rest.len())]).await;
            }
        });
        format!("http://{address}/model")
    }

    fn model_at(url: String, body: &[u8]) -> ModelFile {
        let mut hasher = Sha256::new();
        hasher.update(body);
        let directory = temp_dir().join(format!("musetric-cache-{}", Uuid::new_v4()));
        ModelFile {
            label: "Test model".to_owned(),
            file: "model.bin".to_owned(),
            url,
            sha256: read_digest(hasher),
            bytes: body.len() as u64,
            path: directory.join("model.bin"),
        }
    }

    async fn remove_model(model: &ModelFile) {
        if let Some(directory) = model.path.parent() {
            let _ = tokio::fs::remove_dir_all(directory).await;
        }
    }

    #[tokio::test]
    async fn fetches_a_model_once_when_two_ask_for_it_together() {
        let body: Vec<u8> = (0..=250_u8).cycle().take(3_000_000).collect();
        let requests = Arc::new(AtomicUsize::new(0));
        let url = serve(serve_counted(Arc::clone(&requests), body.clone())).await;
        let model = model_at(url, &body);
        let downloads = Downloads::create().expect("the client should build");
        let report = |_: &Download| {};

        let (first, second) = tokio::join!(
            ensure_model_file(&downloads, &model, &report),
            ensure_model_file(&downloads, &model, &report),
        );

        assert!(first.is_ok() && second.is_ok());
        assert_eq!(requests.load(Ordering::SeqCst), 1);
        assert_eq!(
            read(&model.path).await.expect("the model should be kept"),
            body
        );
        remove_model(&model).await;
    }

    #[tokio::test]
    async fn reports_while_it_waits_for_another_fetch_of_its_model() {
        let body: Vec<u8> = (0..=250_u8).cycle().take(1_000_000).collect();
        let gate = Arc::new(Notify::new());
        let url = serve(serve_gated(Arc::clone(&gate), body.clone())).await;
        let model = model_at(url, &body);
        let downloads = Downloads::create().expect("the client should build");
        let beats = AtomicUsize::new(0);
        let fetching = |_: &Download| {};
        let waiting = |download: &Download| {
            let beat = download.status == DownloadStatus::Processing;
            beats.fetch_add(usize::from(beat), Ordering::SeqCst);
        };
        let opening = async {
            sleep(WAIT_BEAT * 3).await;
            gate.notify_one();
        };

        let (first, second, ()) = tokio::join!(
            ensure_model_file(&downloads, &model, &fetching),
            ensure_model_file(&downloads, &model, &waiting),
            opening,
        );

        assert!(first.is_ok() && second.is_ok());
        assert!(beats.load(Ordering::SeqCst) >= 2);
        remove_model(&model).await;
    }

    #[tokio::test]
    async fn brings_a_model_whole_through_more_breaks_than_it_has_tries() {
        let body: Vec<u8> = (0..=250_u8).cycle().take(1_000_000).collect();
        let url = serve_in_pieces(body.len() / 5 + 1, body.clone()).await;
        let model = model_at(url, &body);
        let downloads = Downloads::create().expect("the client should build");

        let brought = ensure_model_file(&downloads, &model, &|_: &Download| {}).await;

        assert!(brought.is_ok());
        assert_eq!(
            read(&model.path).await.expect("the model should be kept"),
            body
        );
        remove_model(&model).await;
    }
}
