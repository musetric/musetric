use std::{
    fs::{OpenOptions, create_dir_all, remove_dir_all, write},
    path::PathBuf,
    process::id,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use crate::{
    analysis::{ExecutorTurn, models::ModelPins},
    kept_log::KeptLog,
    mixdown::Mixdowns,
    publish::Publication,
    realtime::Rooms,
    recording::TakeAreas,
    routes::RouteState,
    storage::Storage,
};
use axum::http::StatusCode;
use musetric_db::{
    OpenOptions as DatabaseOptions, PendingJob, Reader, Writer, blob_path, init_database,
    open_database,
};
use musetric_gpu::{
    Bundle, ExecutorHost, ExecutorSession, ExecutorSessionOptions, PhaseSink, UnitSession,
};

use futures_util::{SinkExt, StreamExt};
use musetric_jobs::{
    Queue, QueueOptions, StepAnswer, StepOutcome, StepReport, StepRunner, StepWaiting,
};
use musetric_media::SymphoniaPcm;
use serde_json::{Value, json};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream, connect_async,
    tungstenite::{Message as PageMessage, Utf8Bytes},
};

const QUEUE_INTERVAL: Duration = Duration::from_mins(1);

static WORKSPACE_COUNT: AtomicUsize = AtomicUsize::new(0);

pub(crate) struct UnitHost {
    host: Arc<ExecutorHost>,
    _session: ExecutorSession,
}

impl UnitHost {
    pub(crate) fn base_url(&self) -> &str {
        self.host.base_url()
    }

    pub(crate) async fn close(self) {
        self.host.close().await;
    }
}

pub(crate) struct Workspace {
    directory: PathBuf,
}

const PAGE_SILENCE: Duration = Duration::from_secs(5);

pub(crate) struct FakePage {
    socket: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

impl FakePage {
    pub(crate) async fn attach(host: &ExecutorHost) -> Self {
        Self::connect(host.base_url()).await
    }

    pub(crate) async fn connect(executor_url: &str) -> Self {
        let url = format!("{}/jobs", executor_url.replacen("http", "ws", 1));
        let (mut socket, _) = connect_async(url).await.expect("the page should connect");
        let ready = json!({ "type": "ready", "adapter": true, "shaderF16": true });
        socket
            .send(PageMessage::Text(Utf8Bytes::from(ready.to_string())))
            .await
            .expect("the page should say it is ready");
        Self { socket }
    }

    async fn next_command(&mut self) -> Option<Value> {
        while let Ok(Some(Ok(message))) = timeout(PAGE_SILENCE, self.socket.next()).await {
            let PageMessage::Text(text) = message else {
                return None;
            };
            let command: Value = serde_json::from_str(&text).expect("a command should be json");
            if command["type"] != "ping" {
                return Some(command);
            }
        }
        None
    }

    pub(crate) async fn take_job(&mut self) -> String {
        let command = self
            .next_command()
            .await
            .expect("the page should get a job");
        assert_eq!(command["type"], "job");
        command["jobId"]
            .as_str()
            .expect("a job should have an id")
            .to_owned()
    }

    pub(crate) async fn say(&mut self, message: Value) {
        self.socket
            .send(PageMessage::Text(Utf8Bytes::from(message.to_string())))
            .await
            .expect("the page should speak");
    }

    pub(crate) async fn heard_until_closed(&mut self) -> Vec<String> {
        let mut heard = Vec::new();
        while let Some(command) = self.next_command().await {
            heard.push(command["type"].as_str().unwrap_or_default().to_owned());
        }
        heard
    }
}

impl Workspace {
    pub(crate) fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock should be after the epoch")
            .as_nanos();
        let ordinal = WORKSPACE_COUNT.fetch_add(1, Ordering::Relaxed);
        let directory =
            std::env::temp_dir().join(format!("musetric-test-{}-{stamp}-{ordinal}", id()));
        create_dir_all(&directory).expect("the workspace should be created");
        let workspace = Self { directory };
        init_database(&workspace.database_path()).expect("the database should be created");
        workspace
    }

    pub(crate) fn database_path(&self) -> PathBuf {
        self.directory.join("db").join("app.db")
    }

    pub(crate) fn blobs_path(&self) -> PathBuf {
        self.directory.join("blobs")
    }

    pub(crate) fn models_path(&self) -> PathBuf {
        self.directory.join("models")
    }

    pub(crate) fn work_path(&self) -> PathBuf {
        self.directory.join("work")
    }

    pub(crate) fn unit_incoming_path(&self) -> PathBuf {
        self.work_path().join("incoming")
    }

    pub(crate) async fn start_executor(&self) -> Arc<ExecutorHost> {
        ExecutorHost::start(Bundle::Directory(self.unit_bundle_path()))
            .await
            .expect("the executor host should start")
    }

    fn unit_bundle_path(&self) -> PathBuf {
        let bundle = self.work_path().join("unit-bundle");
        create_dir_all(&bundle).expect("the unit bundle should be created");
        write(bundle.join("index.js"), "fixture;").expect("the unit bundle should be written");
        bundle
    }

    pub(crate) async fn start_unit_host(
        &self,
        label: &str,
        units: Arc<dyn UnitSession>,
    ) -> UnitHost {
        let sink: PhaseSink = Arc::new(|_| {});
        let host = ExecutorHost::start(Bundle::Directory(self.unit_bundle_path()))
            .await
            .expect("the unit host should start");
        let session = host.open(ExecutorSessionOptions {
            label: label.to_owned(),
            require_shader_f16: false,
            on_phase: sink,
            units: Some(units),
        });
        UnitHost {
            host,
            _session: session,
        }
    }

    pub(crate) fn seed(&self, statements: &str) {
        let options = DatabaseOptions {
            foreign_keys: false,
        };
        open_database(&self.database_path(), &options)
            .expect("the database should open")
            .execute_batch(statements)
            .expect("the fixture should be written");
    }

    pub(crate) fn add_blob(&self, blob_id: &str, content: &str) {
        let path = blob_path(&self.blobs_path(), blob_id);
        let directory = path.parent().expect("a blob path should have a directory");
        create_dir_all(directory).expect("the blob directory should be created");
        write(&path, content).expect("the blob should be written");
    }

    pub(crate) fn age_blob(&self, blob_id: &str, age: Duration) {
        OpenOptions::new()
            .write(true)
            .open(blob_path(&self.blobs_path(), blob_id))
            .expect("the blob should reopen")
            .set_modified(SystemTime::now() - age)
            .expect("the blob time should be set");
    }

    pub(crate) fn has_blob(&self, blob_id: &str) -> bool {
        blob_path(&self.blobs_path(), blob_id).exists()
    }

    pub(crate) fn create_storage(&self) -> Arc<Storage> {
        Arc::new(Storage {
            database: Arc::new(
                Reader::open(&self.database_path()).expect("the reader should open"),
            ),
            writer: Arc::new(Writer::open(&self.database_path()).expect("the writer should open")),
            blobs_path: self.blobs_path(),
            work_path: self.work_path(),
            pcm: Arc::new(SymphoniaPcm),
            publication: Publication::default(),
            takes: TakeAreas::default(),
            #[cfg(feature = "measure")]
            measure: crate::measure_take::MeasureTake::default(),
        })
    }
}

pub(crate) async fn get_unit_window(base: &str, attempt: &str, unit: u32) -> (StatusCode, Vec<u8>) {
    let response = reqwest::Client::new()
        .get(format!("{base}/attempt/{attempt}/unit/{unit}"))
        .send()
        .await
        .expect("the unit window should answer");
    let status = response.status();
    (
        status,
        response
            .bytes()
            .await
            .expect("the unit window body")
            .to_vec(),
    )
}

struct IdleRunner;

impl StepRunner for IdleRunner {
    fn run<'a>(&'a self, _job: &'a PendingJob, _report: &'a StepReport) -> StepOutcome<'a> {
        Box::pin(async { StepAnswer::Waiting(StepWaiting::Absent) })
    }
}

pub(crate) async fn create_route_state(workspace: &Workspace, storage: Arc<Storage>) -> RouteState {
    let queue = Queue::create(QueueOptions {
        reader: Arc::clone(&storage.database),
        writer: Arc::clone(&storage.writer),
        runner: Arc::new(IdleRunner),
        interval: QUEUE_INTERVAL,
        idle_limit: QUEUE_INTERVAL,
    });
    let executor = ExecutorHost::start(Bundle::Directory(workspace.unit_bundle_path()))
        .await
        .expect("the executor host should start");
    RouteState {
        rooms: Arc::new(Rooms::create()),
        mixdowns: Arc::new(Mixdowns::create(&storage.work_path)),
        storage,
        queue,
        executor,
        turn: ExecutorTurn::default(),
        models_path: workspace.models_path(),
        pins: Arc::new(ModelPins::read().expect("the pins should parse")),
        log: Arc::new(KeptLog::create(workspace.directory.join("logs"))),
    }
}

impl Drop for Workspace {
    fn drop(&mut self) {
        let _ = remove_dir_all(&self.directory);
    }
}
