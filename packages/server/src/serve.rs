use std::{
    fs::create_dir_all,
    io::{self, Write},
    net::{SocketAddr, TcpListener as StdTcpListener},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::Router;
use axum_server::{Handle, accept::NoDelayAcceptor, tls_rustls::RustlsConfig};
use musetric_db::{
    BoxedError, MigrationFailure, MigrationReport, Reader, Writer, init_database, lock_storage,
};
use musetric_gpu::{Bundle, Downloads, ExecutorHost, ListenerReviver, RevivingListener};
use musetric_jobs::{Queue, QueueOptions};
use musetric_media::SymphoniaPcm;
use rcgen::generate_simple_self_signed;
use tokio::{net::TcpListener, runtime::Handle as RuntimeHandle, sync::oneshot, time::timeout};

use crate::{
    analysis::{
        AnalysisContext, AnalysisRunner, ExecutorTurn, STEP_IDLE_LIMIT,
        models::{ModelPins, remove_unpinned},
    },
    blobs::clear_upload_area,
    executor_browser::{ExecutorBrowser, ExecutorBrowserOptions, find_browser},
    frontend::Frontend,
    garbage::spawn_collector,
    kept_log::KeptLog,
    publish::Publication,
    realtime::{
        CleaningCounts, HostedTake, Rooms, ShownTake, TakeStart, recover_takes_as_cut,
        spawn_cleaning,
    },
    recording::{CleaningWorkers, TakeAreas},
    router::{RouterOptions, create_router},
    storage::Storage,
};

const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);
const SESSION_CLOSE_LIMIT: Duration = Duration::from_secs(10);
const PROCESSING_INTERVAL: Duration = Duration::from_secs(10);
const NO_BROWSER: &str =
    "No Chrome, Edge or Chromium was found to run the gpu executor; pass --browser";

pub struct ServerOptions {
    pub listen: String,
    pub database: PathBuf,
    pub blobs: PathBuf,
    pub work: PathBuf,
    pub models: PathBuf,
    pub browser_bundle: PathBuf,
    pub public: PathBuf,
    pub processing: bool,
    pub log: Arc<KeptLog>,
    pub tls_self_signed: bool,
    pub tls: Option<TlsOptions>,
    pub browser: Option<PathBuf>,
}

pub struct TlsOptions {
    pub certificate: PathBuf,
    pub private_key: PathBuf,
}

pub struct EmbeddedServerOptions {
    pub listen: String,
    pub database: PathBuf,
    pub blobs: PathBuf,
    pub work: PathBuf,
    pub models: PathBuf,
    pub browser_bundle: Bundle,
    pub frontend: Frontend,
    pub processing: bool,
    pub log: Arc<KeptLog>,
}

pub struct EmbeddedServer {
    pub(crate) storage: Arc<Storage>,
    url: String,
    executor_url: String,
    reviver: ListenerReviver,
    executor: Arc<ExecutorHost>,
    queue: Arc<Queue>,
    pub(crate) rooms: Arc<Rooms>,
    runtime: RuntimeHandle,
    shutdown: Mutex<Option<oneshot::Sender<()>>>,
}

impl EmbeddedServer {
    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn follow_player(&self, busy: impl Fn() -> bool + Send + Sync + 'static) {
        self.rooms.cleaning().follow_player(Arc::new(busy));
    }

    #[must_use]
    pub fn cleanings(&self) -> CleaningCounts {
        self.rooms.cleaning().counts()
    }

    #[must_use]
    pub fn cleaning_workers(&self) -> CleaningWorkers {
        self.rooms.cleaning().workers()
    }

    #[must_use]
    pub fn executor_url(&self) -> &str {
        &self.executor_url
    }

    pub fn dismiss_executor(&self) {
        self.executor.dismiss_executor();
    }

    pub async fn revive(&self) -> io::Result<()> {
        let page = self.reviver.revive().await;
        let executor = self.executor.revive().await;
        page.and(executor)
    }

    pub async fn processing_runs(&self) -> bool {
        self.queue.has_work().await
    }

    #[must_use]
    pub fn start_take(&self, project_id: i64, start: TakeStart) -> HostedTake {
        HostedTake::start(
            &self.runtime,
            (Arc::clone(&self.rooms), Arc::clone(&self.storage)),
            project_id,
            start,
        )
    }

    #[must_use]
    pub fn show_take(&self, project_id: i64, take_id: String) -> ShownTake {
        ShownTake::create(Arc::clone(&self.rooms), project_id, take_id)
    }

    pub async fn close(&self) {
        close_sessions(&self.rooms).await;
        let sender = self.shutdown.lock().ok().and_then(|mut guard| guard.take());
        if let Some(shutdown) = sender {
            let _ = shutdown.send(());
        }
    }
}

pub async fn serve(options: ServerOptions) -> Result<(), BoxedError> {
    let Some(_storage_lock) = lock_storage(&options.database)? else {
        return Err(format!(
            "Another Musetric server is using the database {}",
            options.database.display()
        )
        .into());
    };
    match init_database(&options.database) {
        Ok(report) => announce_migration(&report),
        Err(failure) => {
            report_migration_failure(&failure);
            return Err(failure.into());
        }
    }
    let browser = match (options.processing, options.browser) {
        (false, _) => None,
        (true, Some(path)) => Some(path),
        (true, None) => Some(find_browser().ok_or(NO_BROWSER)?),
    };
    let work = options.work.clone();
    let storage = create_storage(&options.database, options.blobs, options.work)?;
    let CreatedApp {
        router: app,
        executor: host,
        rooms,
        ..
    } = create_app(AppOptions {
        storage,
        models: options.models,
        browser_bundle: Bundle::Directory(options.browser_bundle),
        frontend: Frontend::from_directory(options.public),
        processing: options.processing,
        log: options.log,
    })
    .await?;
    let _browser = browser
        .map(|executable| {
            ExecutorBrowser::start(ExecutorBrowserOptions {
                executable,
                work,
                host,
            })
        })
        .transpose()?;
    let socket = bind(&options.listen)?;
    let address = socket.local_addr()?;
    let tls = match options.tls {
        Some(files) => {
            Some(RustlsConfig::from_pem_file(files.certificate, files.private_key).await?)
        }
        None if options.tls_self_signed => Some(self_signed_config().await?),
        None => None,
    };
    let scheme = if tls.is_some() { "https" } else { "http" };
    announce_ready(scheme, address);
    serve_until(stop_requested(), (socket, tls), app, rooms).await?;
    Ok(())
}

async fn serve_until(
    stop: impl Future<Output = ()> + Send + 'static,
    (socket, tls): (StdTcpListener, Option<RustlsConfig>),
    app: Router,
    rooms: Arc<Rooms>,
) -> io::Result<()> {
    let handle = Handle::<SocketAddr>::new();
    let stopping = handle.clone();
    tokio::spawn(async move {
        stop.await;
        close_sessions(&rooms).await;
        stopping.graceful_shutdown(Some(SHUTDOWN_GRACE));
    });
    let service = app.into_make_service();
    if let Some(config) = tls {
        return axum_server::from_tcp_rustls(socket, config)?
            .map(|acceptor| acceptor.acceptor(NoDelayAcceptor::new()))
            .handle(handle)
            .serve(service)
            .await;
    }
    axum_server::from_tcp(socket)?
        .acceptor(NoDelayAcceptor::new())
        .handle(handle)
        .serve(service)
        .await
}

pub async fn start_embedded(options: EmbeddedServerOptions) -> Result<EmbeddedServer, BoxedError> {
    init_database(&options.database)?;
    let storage = create_storage(&options.database, options.blobs, options.work)?;
    let app = create_app(AppOptions {
        storage: Arc::clone(&storage),
        models: options.models,
        browser_bundle: options.browser_bundle,
        frontend: options.frontend,
        processing: options.processing,
        log: options.log,
    })
    .await?;
    let socket = bind_preferred(&options.listen)?;
    let address = socket.local_addr()?;
    let (listener, reviver) = RevivingListener::wrap(TcpListener::from_std(socket)?)?;
    let (shutdown, closed) = oneshot::channel();
    let CreatedApp {
        router,
        executor_url,
        executor,
        queue,
        rooms,
    } = app;
    tokio::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = closed.await;
            })
            .await;
    });
    Ok(EmbeddedServer {
        storage,
        url: format!("http://{address}"),
        executor_url,
        reviver,
        executor,
        queue,
        rooms,
        runtime: RuntimeHandle::current(),
        shutdown: Mutex::new(Some(shutdown)),
    })
}

struct AppOptions {
    storage: Arc<Storage>,
    models: PathBuf,
    browser_bundle: Bundle,
    frontend: Frontend,
    processing: bool,
    log: Arc<KeptLog>,
}

struct CreatedApp {
    router: Router,
    executor_url: String,
    executor: Arc<ExecutorHost>,
    queue: Arc<Queue>,
    rooms: Arc<Rooms>,
}

async fn create_app(options: AppOptions) -> Result<CreatedApp, BoxedError> {
    let storage = options.storage;
    let rooms = Arc::new(Rooms::create());
    recover_takes_as_cut(&rooms, &storage).await;
    spawn_cleaning(&rooms, &storage);
    let host = ExecutorHost::start(options.browser_bundle).await?;
    let pins = Arc::new(ModelPins::read()?);
    let turn = ExecutorTurn::default();
    let context = AnalysisContext {
        storage: Arc::clone(&storage),
        downloads: Arc::new(Downloads::create()?),
        models_path: options.models.clone(),
        pins: Arc::clone(&pins),
        host: Arc::clone(&host),
        turn: Arc::clone(&turn),
    };
    let runner = AnalysisRunner::create(context);
    let queue = Queue::create(QueueOptions {
        reader: Arc::clone(&storage.database),
        writer: Arc::clone(&storage.writer),
        runner: Arc::new(runner),
        interval: PROCESSING_INTERVAL,
        idle_limit: STEP_IDLE_LIMIT,
    });
    if options.processing {
        remove_unpinned(&options.models, &pins).await;
        queue.spawn();
        wake_on_arrival(&host, &queue);
    }
    let executor_url = host.base_url().to_owned();
    let executor = Arc::clone(&host);
    let router = create_router(RouterOptions {
        frontend: options.frontend,
        rooms: Arc::clone(&rooms),
        storage,
        queue: Arc::clone(&queue),
        executor: host,
        turn,
        models_path: options.models,
        pins,
        log: options.log,
    });
    Ok(CreatedApp {
        router,
        executor_url,
        executor,
        queue,
        rooms,
    })
}

fn wake_on_arrival(host: &ExecutorHost, queue: &Arc<Queue>) {
    let mut arrivals = host.arrivals();
    let waking = Arc::clone(queue);
    tokio::spawn(async move {
        while arrivals.next().await {
            waking.wake();
        }
    });
}

#[cfg(unix)]
async fn stop_requested() {
    use tokio::signal::unix::{SignalKind, signal};
    let Ok(mut terminate) = signal(SignalKind::terminate()) else {
        let _ = tokio::signal::ctrl_c().await;
        return;
    };
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = terminate.recv() => {}
    }
}

#[cfg(not(unix))]
async fn stop_requested() {
    let _ = tokio::signal::ctrl_c().await;
}

fn announce(line: &str) {
    let _ = writeln!(io::stdout().lock(), "{line}");
}

fn create_storage(
    database: &Path,
    blobs: PathBuf,
    work: PathBuf,
) -> Result<Arc<Storage>, BoxedError> {
    let writer = Writer::open(database)?;
    writer.abandon_running_steps()?;
    clear_upload_area(&work);
    create_dir_all(&work)?;
    let storage = Arc::new(Storage {
        database: Arc::new(Reader::open(database)?),
        writer: Arc::new(writer),
        blobs_path: blobs,
        work_path: work,
        pcm: Arc::new(SymphoniaPcm),
        publication: Publication::default(),
        takes: TakeAreas::default(),
        #[cfg(feature = "measure")]
        measure: crate::measure_take::MeasureTake::default(),
    });
    spawn_collector(Arc::clone(&storage));
    Ok(storage)
}

fn bind(listen: &str) -> Result<StdTcpListener, BoxedError> {
    let listener =
        StdTcpListener::bind(listen).map_err(|error| report_bind_failure(listen, error))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

fn bind_preferred(listen: &str) -> Result<StdTcpListener, BoxedError> {
    let address: SocketAddr = listen.parse()?;
    let listener = StdTcpListener::bind(address)
        .or_else(|_| StdTcpListener::bind(SocketAddr::new(address.ip(), 0)))?;
    listener.set_nonblocking(true)?;
    Ok(listener)
}

fn report_bind_failure(listen: &str, error: io::Error) -> io::Error {
    if error.kind() == io::ErrorKind::AddrInUse {
        let _ = writeln!(
            io::stderr().lock(),
            "the address {listen} is already in use"
        );
    }
    error
}

async fn self_signed_config() -> Result<RustlsConfig, BoxedError> {
    let certified = generate_simple_self_signed(vec!["localhost".to_owned()])?;
    let certificate = certified.cert.pem().into_bytes();
    let key = certified.signing_key.serialize_pem().into_bytes();
    Ok(RustlsConfig::from_pem(certificate, key).await?)
}

fn announce_ready(protocol: &str, address: SocketAddr) {
    announce(&format!("Musetric is listening on {protocol}://{address}"));
}

fn announce_migration(report: &MigrationReport) {
    if report.from_version == report.to_version {
        return;
    }
    let moved = format!(
        "The database moved from version {} to {}",
        report.from_version, report.to_version
    );
    match &report.backup_path {
        Some(path) => announce(&format!(
            "{moved}; the previous copy is in {}",
            path.display()
        )),
        None => announce(&moved),
    }
}

fn report_migration_failure(failure: &MigrationFailure) {
    let mut lines = vec![failure.to_string()];
    if let Some(version) = failure.committed_version() {
        lines.push(format!("The database stays at version {version}."));
    }
    if let Some(path) = failure.backup_path() {
        lines.push(format!(
            "A copy from before the update is in {}.",
            path.display()
        ));
    }
    let _ = writeln!(io::stderr().lock(), "{}", lines.join("\n"));
}

async fn close_sessions(rooms: &Rooms) {
    let _ = timeout(SESSION_CLOSE_LIMIT, rooms.close()).await;
}

#[cfg(test)]
mod tests {
    use std::{
        fs::{create_dir_all, remove_dir_all, write},
        path::{Path, PathBuf},
        process::id,
        sync::{
            Arc,
            atomic::{AtomicUsize, Ordering},
        },
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    use futures_util::{SinkExt, StreamExt};
    use musetric_db::{OpenOptions, blob_path, init_database, lock_storage, open_database};
    use musetric_dsp::resample::SampleRates;
    use musetric_media::encode_flac_from_raw;
    use serde_json::json;
    use tokio::{sync::oneshot, time::timeout};
    use tokio_tungstenite::{connect_async, tungstenite::Message as ClientMessage};

    use super::{
        AppOptions, CreatedApp, EmbeddedServer, EmbeddedServerOptions, SHUTDOWN_GRACE,
        ServerOptions, bind, create_app, create_storage, serve, serve_until, start_embedded,
    };
    use crate::{
        Asset, Assets, Bundle, Frontend, KeptLog, TakeEnd, TakeFormat, TakeKept, TakeStart,
        TakeState, test_workspace::FakePage,
    };

    const LEAVES: usize = 6;

    type ClientSocket = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    static WORKSPACE_COUNT: AtomicUsize = AtomicUsize::new(0);

    struct AppAssets;

    impl Assets for AppAssets {
        fn get(&self, path: &str) -> Option<Asset> {
            (path == "index.html").then(|| {
                Asset::create(
                    b"<!doctype html><title>Musetric</title>".to_vec(),
                    "text/html; charset=utf-8".to_owned(),
                )
            })
        }
    }

    struct Workspace {
        root: PathBuf,
    }

    impl Workspace {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .expect("the clock should be after the epoch")
                .as_nanos();
            let ordinal = WORKSPACE_COUNT.fetch_add(1, Ordering::Relaxed);
            let root = std::env::temp_dir().join(format!(
                "musetric-embedded-server-{}-{stamp}-{ordinal}",
                id()
            ));
            Self { root }
        }

        fn options(&self) -> EmbeddedServerOptions {
            EmbeddedServerOptions {
                listen: "127.0.0.1:0".to_owned(),
                database: self.root.join("storage/db/app.db"),
                blobs: self.root.join("storage/blobs"),
                work: self.root.join("storage/work"),
                models: self.root.join("models"),
                browser_bundle: Bundle::Directory(self.root.join("browser")),
                frontend: Frontend::from_assets(Arc::new(AppAssets)),
                processing: false,
                log: Arc::new(KeptLog::create(self.root.join("logs"))),
            }
        }
    }

    impl Drop for Workspace {
        fn drop(&mut self) {
            let _ = remove_dir_all(&self.root);
        }
    }

    #[tokio::test]
    async fn leaves_the_storage_of_a_running_server_untouched() {
        let workspace = Workspace::new();
        let database = workspace.root.join("storage/db/app.db");
        init_database(&database).expect("the database should be created");
        let options = OpenOptions {
            foreign_keys: false,
        };
        open_database(&database, &options)
            .expect("the database should open")
            .execute_batch(
                "INSERT INTO Project (id, name, sampleRate, frameCount)
                 VALUES (1, 'Fixture project', 48000, 480000);
                 INSERT INTO ProcessingStep (projectId, step, status)
                 VALUES (1, 'separation', 'processing');",
            )
            .expect("the running step should be seeded");
        let first = lock_storage(&database)
            .expect("the lock should open")
            .expect("the first server should hold the storage");
        let port = std::net::TcpListener::bind("127.0.0.1:0").expect("the port should bind");
        let listen = port
            .local_addr()
            .expect("the port should have an address")
            .to_string();

        let refused = serve(ServerOptions {
            listen,
            database: database.clone(),
            blobs: workspace.root.join("storage/blobs"),
            work: workspace.root.join("storage/work"),
            models: workspace.root.join("models"),
            browser_bundle: workspace.root.join("browser"),
            public: workspace.root.join("public"),
            processing: false,
            log: Arc::new(KeptLog::create(workspace.root.join("logs"))),
            tls_self_signed: false,
            tls: None,
            browser: None,
        })
        .await;
        let status: String = open_database(&database, &options)
            .expect("the database should open")
            .query_row(
                "SELECT status FROM ProcessingStep WHERE projectId = 1 AND step = 'separation'",
                [],
                |row| row.get(0),
            )
            .expect("the step should be readable");
        drop(first);

        assert!(refused.is_err());
        assert_eq!(status, "processing");
    }

    #[tokio::test]
    async fn ends_over_plain_http_while_a_page_reads_the_status_stream() {
        let workspace = Workspace::new();
        let options = workspace.options();
        init_database(&options.database).expect("the database should be created");
        let storage = create_storage(&options.database, options.blobs, options.work)
            .expect("the storage should open");
        let CreatedApp { router, rooms, .. } = create_app(AppOptions {
            storage,
            models: options.models,
            browser_bundle: options.browser_bundle,
            frontend: options.frontend,
            processing: options.processing,
            log: options.log,
        })
        .await
        .expect("the app should be created");
        let socket = bind(&options.listen).expect("the port should bind");
        let address = socket
            .local_addr()
            .expect("the port should have an address");
        let (stop, stopped) = oneshot::channel::<()>();
        let stopping = async move {
            let _ = stopped.await;
        };
        let served = tokio::spawn(serve_until(stopping, (socket, None), router, rooms));
        let mut page = reqwest::get(format!("http://{address}/api/project/status/stream"))
            .await
            .expect("the stream should open");
        page.chunk()
            .await
            .expect("the stream should be readable")
            .expect("the stream should begin");

        stop.send(()).expect("the server should wait for the stop");

        timeout(SHUTDOWN_GRACE + Duration::from_secs(2), served)
            .await
            .expect("the server should end while the page is open")
            .expect("the server should not panic")
            .expect("the server should end without an error");
    }

    fn read_close_code(received: ClientMessage) -> Option<u16> {
        match received {
            ClientMessage::Close(Some(frame)) => Some(u16::from(frame.code)),
            _ => None,
        }
    }

    async fn next_event(socket: &mut ClientSocket, wanted: &str) {
        loop {
            let received = socket
                .next()
                .await
                .expect("the server should send an event")
                .expect("the event should be valid");
            if let ClientMessage::Text(text) = received
                && serde_json::from_str::<serde_json::Value>(&text)
                    .expect("the event should be json")["type"]
                    == wanted
            {
                return;
            }
        }
    }

    async fn start_with_a_song(workspace: &Workspace) -> (EmbeddedServer, PathBuf) {
        let options = workspace.options();
        let database = options.database.clone();
        let server = start_embedded(options)
            .await
            .expect("the embedded server should start");
        open_database(&database, &OpenOptions { foreign_keys: true })
            .expect("the database should open")
            .execute_batch(
                "INSERT INTO Project (id, name, sampleRate, frameCount)
                 VALUES (1, 'Song', 48000, 480000);
                 INSERT INTO Recording (id, projectId, name, active) VALUES (1, 1, 'Recording 1', 1);",
            )
            .expect("the project should be stored");
        (server, database)
    }

    async fn start_with_a_pending_step(workspace: &Workspace) -> (EmbeddedServer, PathBuf) {
        let options = EmbeddedServerOptions {
            processing: true,
            ..workspace.options()
        };
        let database = options.database.clone();
        let raw = workspace.root.join("lead.raw");
        create_dir_all(&workspace.root).expect("the workspace should be created");
        write(&raw, vec![0; 8 * 4800]).expect("the silence should be written");
        let rates = SampleRates {
            input: 48_000,
            output: 48_000,
        };
        encode_flac_from_raw(&raw, &blob_path(&options.blobs, "lead"), rates, 1.0)
            .await
            .expect("the lead should be encoded");
        init_database(&database).expect("the database should be created");
        open_database(&database, &OpenOptions { foreign_keys: true })
            .expect("the database should open")
            .execute_batch(
                "INSERT INTO Project (id, name, sampleRate, frameCount)
                 VALUES (1, 'Song', 48000, 4800);
                 INSERT INTO AudioMaster (projectId, type, blobId) VALUES (1, 'lead', 'lead');
                 INSERT INTO ProcessingStep (projectId, step, status)
                 VALUES (1, 'leadPitch', 'pending');",
            )
            .expect("the pending step should be stored");
        let server = start_embedded(options)
            .await
            .expect("the embedded server should start");
        (server, database)
    }

    #[tokio::test]
    async fn begins_a_step_anew_after_every_leave_of_the_app() {
        let workspace = Workspace::new();
        let (server, database) = start_with_a_pending_step(&workspace).await;

        for _ in 0..LEAVES {
            let mut page = FakePage::connect(server.executor_url()).await;
            let job_id = page.take_job().await;
            server.dismiss_executor();
            page.say(json!({ "type": "failed", "jobId": job_id, "error": "Load failed" }))
                .await;
        }
        let mut page = FakePage::connect(server.executor_url()).await;
        page.take_job().await;

        let status: String = open_database(&database, &OpenOptions { foreign_keys: true })
            .expect("the database should open")
            .query_row("SELECT status FROM ProcessingStep", [], |row| row.get(0))
            .expect("the step should be readable");
        assert_eq!(status, "processing");
    }

    fn count_pieces(database: &Path) -> i64 {
        open_database(database, &OpenOptions { foreign_keys: true })
            .expect("the database should open")
            .query_row("SELECT COUNT(*) FROM RecordingPiece", [], |row| row.get(0))
            .expect("the pieces should be counted")
    }

    #[tokio::test]
    async fn saves_a_take_of_a_thread_of_its_own_process_when_it_closes() {
        let workspace = Workspace::new();
        let (server, database) = start_with_a_song(&workspace).await;
        let start = TakeStart {
            take_id: "hosted-take".to_owned(),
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

        let sing = || {
            let take = server.start_take(1, start);
            take.write(0, 0, vec![0.5; 480]);
            take
        };
        let take = std::thread::scope(|scope| scope.spawn(sing).join())
            .expect("the engine's thread should end");
        server.close().await;

        assert_eq!(
            take.state(),
            TakeState::Ended(TakeEnd {
                kept: TakeKept::Recording,
                missing_frames: 0,
                fault: None,
            })
        );
        assert_eq!(count_pieces(&database), 1);
    }

    #[tokio::test]
    async fn saves_a_take_left_open_when_the_server_closes() {
        let workspace = Workspace::new();
        let (server, database) = start_with_a_song(&workspace).await;
        let url = format!(
            "{}/api/project/1/realtime",
            server.url().replacen("http", "ws", 1)
        );
        let (mut socket, _) = connect_async(url).await.expect("the take should connect");
        let start = serde_json::json!({
            "type": "recording.start",
            "recordingId": 1,
            "sampleRate": 48000,
            "frameCount": 480_000,
            "latencyFrameCount": 0,
            "sessionId": "open-take",
        });
        socket
            .send(ClientMessage::Text(start.to_string().into()))
            .await
            .expect("the start should send");
        next_event(&mut socket, "recording.started").await;
        let mut packet = Vec::new();
        for value in [0_u32, 0, 4] {
            packet.extend_from_slice(&value.to_le_bytes());
        }
        for _ in 0..4 {
            packet.extend_from_slice(&0.5_f32.to_le_bytes());
        }
        socket
            .send(ClientMessage::Binary(packet.into()))
            .await
            .expect("the packet should send");
        next_event(&mut socket, "recording.peaksChanged").await;

        server.close().await;

        let mut code = None;
        while let Some(Ok(received)) = socket.next().await {
            code = code.or_else(|| read_close_code(received));
        }
        assert_eq!(code, Some(1001));
        assert_eq!(count_pieces(&database), 1);
    }
}
