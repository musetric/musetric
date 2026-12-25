use std::{
    collections::HashMap,
    fmt::{Display, Formatter},
    mem::take,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use axum::{
    Router,
    body::Body,
    extract::{Request, State, WebSocketUpgrade, ws::Message, ws::WebSocket},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_TYPE, USER_AGENT},
    },
    response::{IntoResponse, Response},
    routing::{any, get, put},
};
use serde_json::Value;
use tokio::{
    net::TcpListener,
    sync::{Notify, mpsc, oneshot, watch},
    task::JoinHandle,
    time::{Instant, interval, sleep, timeout},
};
use uuid::Uuid;

use crate::{
    device_rest::{DeviceRest, Engine},
    files::{
        Bundle, LOADER_HTML, NO_STORE, OCTET_STREAM, read_content_type, resolve_asset, send_file,
        send_file_range,
    },
    listener::{ListenerReviver, RevivingListener},
    protocol::{
        ExecutorMessage, ExecutorPhase, JOB_SOCKET_PATH, read_executor_message, write_job_command,
        write_ping_command, write_reload_command, write_unit_close, write_unit_command,
    },
    units::{UnitOutput, UnitSession, receive_output, receive_window},
};

pub type BoxedError = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone, Copy)]
pub(crate) struct Liveness {
    pub(crate) ping: Duration,
    pub(crate) silence: Duration,
}

const EXECUTOR_LOG: &str = "musetric_executor";
const READY_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_LIVENESS: Liveness = Liveness {
    ping: Duration::from_secs(15),
    silence: Duration::from_secs(90),
};
const HTML: &str = "text/html; charset=utf-8";
const FILES_ROUTE: &str = "/files/";
const MODELS_ROUTE: &str = "/models/";
const DISCONNECTED: &str = "the gpu executor disconnected";
const DEVICE_LOST: &str = "the gpu executor lost its device";
const UNCONNECTED: &str = "no gpu executor is connected";
const POISONED: &str = "the gpu executor host is poisoned";

#[derive(Debug)]
pub enum ExecutorFailure {
    Refused(String),
    Absent,
    Lost,
    DeviceLost,
}

impl Display for ExecutorFailure {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(message) => formatter.write_str(message),
            Self::Absent => formatter.write_str(UNCONNECTED),
            Self::Lost => formatter.write_str(DISCONNECTED),
            Self::DeviceLost => formatter.write_str(DEVICE_LOST),
        }
    }
}

impl std::error::Error for ExecutorFailure {}

pub type PhaseSink = Arc<dyn Fn(ExecutorPhase) + Send + Sync>;

type Outgoing = mpsc::UnboundedSender<Message>;
type Answers = Mutex<HashMap<String, oneshot::Sender<Result<Value, ExecutorFailure>>>>;

pub struct ExecutorSessionOptions {
    pub label: String,
    pub require_shader_f16: bool,
    pub on_phase: PhaseSink,
    pub units: Option<Arc<dyn UnitSession>>,
}

#[derive(Clone, Copy)]
struct Capabilities {
    adapter: bool,
    shader_f16: bool,
}

pub(crate) struct SessionState {
    label: String,
    require_shader_f16: bool,
    on_phase: PhaseSink,
    units: Option<Arc<dyn UnitSession>>,
    files: Mutex<HashMap<String, PathBuf>>,
    directories: Mutex<HashMap<String, PathBuf>>,
    answers: Answers,
    active: Mutex<Option<String>>,
    executor: Mutex<Option<Outgoing>>,
    dismissed: AtomicBool,
    device_lost: AtomicBool,
}

impl SessionState {
    fn create(options: ExecutorSessionOptions) -> Self {
        Self {
            label: options.label,
            require_shader_f16: options.require_shader_f16,
            on_phase: options.on_phase,
            units: options.units,
            files: Mutex::new(HashMap::new()),
            directories: Mutex::new(HashMap::new()),
            answers: Mutex::new(HashMap::new()),
            active: Mutex::new(None),
            executor: Mutex::new(None),
            dismissed: AtomicBool::new(false),
            device_lost: AtomicBool::new(false),
        }
    }

    fn accept_capabilities(&self, found: Capabilities) -> Result<(), ExecutorFailure> {
        if !found.adapter {
            return Err(ExecutorFailure::Refused(format!(
                "{} could not get a WebGPU adapter",
                self.label
            )));
        }
        if self.require_shader_f16 && !found.shader_f16 {
            return Err(ExecutorFailure::Refused(format!(
                "{} adapter does not support required shader-f16",
                self.label
            )));
        }
        Ok(())
    }

    fn answer(&self, job_id: &str, result: Result<Value, ExecutorFailure>) {
        let taken = self
            .answers
            .lock()
            .ok()
            .and_then(|mut answers| answers.remove(job_id));
        if let Some(sender) = taken {
            let _ = sender.send(result);
        }
        self.retire(job_id);
    }

    fn retire(&self, job_id: &str) {
        if let Ok(mut active) = self.active.lock()
            && active.as_deref() == Some(job_id)
        {
            *active = None;
        }
    }

    fn owns(&self, job_id: &str) -> bool {
        self.active
            .lock()
            .is_ok_and(|guard| guard.as_deref() == Some(job_id))
    }

    fn unit_opened(&self, job_id: &str, attempt_id: &str) {
        if !self.owns(job_id) {
            return;
        }
        if let Some(units) = &self.units
            && let Err(error) = units.opened(attempt_id)
        {
            self.refuse(job_id, error);
        }
    }

    fn unit_done(&self, job_id: &str, attempt_id: &str, unit: u32) {
        if !self.owns(job_id) {
            return;
        }
        if let Some(units) = &self.units
            && let Err(error) = units.done(attempt_id, unit)
        {
            self.refuse(job_id, error);
        }
    }

    fn refuse(&self, job_id: &str, error: String) {
        if let Ok(held) = self.executor.lock()
            && let Some(outgoing) = held.as_ref()
        {
            stop_page(outgoing);
        }
        self.answer(job_id, Err(ExecutorFailure::Refused(error)));
    }

    fn capture(&self, outgoing: Outgoing) -> Result<(), ExecutorFailure> {
        let mut held = self
            .executor
            .lock()
            .map_err(|_| ExecutorFailure::Refused(POISONED.to_owned()))?;
        *held = Some(outgoing);
        Ok(())
    }

    fn serves(&self, outgoing: &Outgoing) -> bool {
        self.executor.lock().is_ok_and(|held| {
            held.as_ref()
                .is_some_and(|serving| serving.same_channel(outgoing))
        })
    }

    fn abandon(&self) {
        if let Some(outgoing) = self.end() {
            stop_page(&outgoing);
        }
    }

    fn dismiss(&self) {
        self.dismissed.store(true, Ordering::Relaxed);
        self.end();
    }

    fn end(&self) -> Option<Outgoing> {
        let outgoing = self.executor.lock().ok().and_then(|mut held| held.take());
        if let Ok(mut answers) = self.answers.lock() {
            for (_, sender) in answers.drain() {
                let _ = sender.send(Err(self.ended()));
            }
        }
        let running = self
            .active
            .lock()
            .is_ok_and(|mut active| active.take().is_some());
        outgoing.filter(|_| running)
    }

    fn ended(&self) -> ExecutorFailure {
        if self.dismissed.load(Ordering::Relaxed) {
            ExecutorFailure::Absent
        } else if self.device_lost.load(Ordering::Relaxed) {
            ExecutorFailure::DeviceLost
        } else {
            ExecutorFailure::Lost
        }
    }

    fn send_text(&self, message: String) -> Result<(), ExecutorFailure> {
        let held = self
            .executor
            .lock()
            .map_err(|_| ExecutorFailure::Refused(POISONED.to_owned()))?;
        let outgoing = held.as_ref().ok_or_else(|| self.ended())?;
        outgoing
            .send(Message::Text(message.into()))
            .map_err(|_| ExecutorFailure::Lost)?;
        Ok(())
    }
}

fn stop_page(outgoing: &Outgoing) {
    let _ = outgoing.send(Message::Text(write_reload_command().into()));
    let _ = outgoing.send(Message::Close(None));
}

struct Connection {
    outgoing: Outgoing,
    engine: Engine,
    capabilities: Option<Capabilities>,
}

#[derive(Clone)]
struct Leader {
    outgoing: Outgoing,
    capabilities: Capabilities,
}

pub(crate) struct HostState {
    reload_wanted: AtomicBool,
    bundle: Bundle,
    liveness: Liveness,
    connections: Mutex<Vec<Connection>>,
    pages: watch::Sender<usize>,
    leader: watch::Sender<Option<Leader>>,
    session: Mutex<Option<Arc<SessionState>>>,
    device_rest: Mutex<DeviceRest>,
    closing: Notify,
}

impl HostState {
    fn accept(&self, message: &str, outgoing: &Outgoing) {
        if !self.holds(outgoing) {
            return;
        }
        let Some(read) = read_executor_message(message) else {
            return;
        };
        if let ExecutorMessage::Ready {
            adapter,
            shader_f16,
        } = read
        {
            self.report_ready(outgoing, adapter, shader_f16);
            return;
        }
        if matches!(read, ExecutorMessage::DeviceLost) {
            self.lose_device(outgoing);
            return;
        }
        if matches!(read, ExecutorMessage::Alive) {
            return;
        }
        if let ExecutorMessage::Log {
            level,
            message: line,
        } = read
        {
            log::log!(target: EXECUTOR_LOG, level, "{line}");
            return;
        }
        let Some(session) = self.session() else {
            return;
        };
        match read {
            ExecutorMessage::Ready { .. }
            | ExecutorMessage::Alive
            | ExecutorMessage::DeviceLost
            | ExecutorMessage::Log { .. } => {}
            ExecutorMessage::Phase(phase) => (session.on_phase)(phase),
            ExecutorMessage::Answer { job_id, result } => session.answer(&job_id, Ok(result)),
            ExecutorMessage::Failure { job_id, error } => {
                session.answer(&job_id, Err(ExecutorFailure::Refused(error)));
            }
            ExecutorMessage::UnitOpened { job_id, attempt_id } => {
                session.unit_opened(&job_id, &attempt_id);
            }
            ExecutorMessage::UnitDone {
                job_id,
                attempt_id,
                unit,
            } => session.unit_done(&job_id, &attempt_id, unit),
        }
    }

    fn lose_device(&self, outgoing: &Outgoing) {
        if let Some(session) = self.session()
            && session.serves(outgoing)
        {
            session.device_lost.store(true, Ordering::Relaxed);
        }
        let lost_in = self.connections.lock().ok().and_then(|connections| {
            connections
                .iter()
                .find(|connection| connection.outgoing.same_channel(outgoing))
                .map(|connection| connection.engine)
        });
        if let Some(engine) = lost_in
            && let Ok(mut rest) = self.device_rest.lock()
        {
            rest.begin(engine);
        }
    }

    fn start_device_now(&self) {
        let asked = self
            .device_rest
            .lock()
            .is_ok_and(|mut rest| rest.ask_to_start());
        if asked && let Ok(connections) = self.connections.lock() {
            for connection in connections.iter() {
                stop_page(&connection.outgoing);
            }
        }
    }

    fn report_ready(&self, outgoing: &Outgoing, adapter: bool, shader_f16: bool) {
        let held_back = self
            .device_rest
            .lock()
            .ok()
            .and_then(|mut rest| rest.hold_back(adapter));
        if let Some(left) = held_back {
            let resting = outgoing.clone();
            tokio::spawn(async move {
                sleep(left).await;
                stop_page(&resting);
            });
            return;
        }
        if let Ok(mut connections) = self.connections.lock()
            && let Some(found) = connections
                .iter_mut()
                .find(|connection| connection.outgoing.same_channel(outgoing))
        {
            found.capabilities = Some(Capabilities {
                adapter,
                shader_f16,
            });
        }
        self.publish_leader();
        self.reload_executor_now();
    }

    fn reload_executor_now(&self) {
        if !self.reload_wanted.load(Ordering::Relaxed) {
            return;
        }
        let Some(leader) = self.leader.borrow().clone() else {
            return;
        };
        if leader
            .outgoing
            .send(Message::Text(write_reload_command().into()))
            .is_ok()
        {
            self.reload_wanted.store(false, Ordering::Relaxed);
        }
    }

    fn publish_leader(&self) {
        let found = self.connections.lock().ok().and_then(|connections| {
            connections
                .iter()
                .find(|connection| connection.capabilities.is_some())
                .and_then(|connection| {
                    connection.capabilities.map(|capabilities| Leader {
                        outgoing: connection.outgoing.clone(),
                        capabilities,
                    })
                })
        });
        let _ = self.leader.send_replace(found);
    }

    pub(crate) fn session(&self) -> Option<Arc<SessionState>> {
        self.session.lock().ok()?.clone()
    }

    pub(crate) fn units(&self) -> Option<Arc<dyn UnitSession>> {
        self.session()?.units.clone()
    }

    fn attach(&self, outgoing: Outgoing, engine: Engine) {
        if let Ok(mut connections) = self.connections.lock() {
            connections.push(Connection {
                outgoing,
                engine,
                capabilities: None,
            });
        }
    }

    fn holds(&self, outgoing: &Outgoing) -> bool {
        self.connections.lock().is_ok_and(|connections| {
            connections
                .iter()
                .any(|connection| connection.outgoing.same_channel(outgoing))
        })
    }

    fn dismiss(&self) {
        let dismissed = self
            .connections
            .lock()
            .map_or_default(|mut connections| take(&mut *connections));
        self.publish_leader();
        if let Some(session) = self.session()
            && dismissed
                .iter()
                .any(|connection| session.serves(&connection.outgoing))
        {
            session.dismiss();
        }
    }

    fn detach(&self, outgoing: &Outgoing) {
        if let Ok(mut connections) = self.connections.lock() {
            connections.retain(|connection| !connection.outgoing.same_channel(outgoing));
        }
        self.publish_leader();
        if let Some(session) = self.session()
            && session.serves(outgoing)
        {
            session.abandon();
        }
    }
}

pub struct ExecutorHost {
    state: Arc<HostState>,
    base_url: String,
    reviver: ListenerReviver,
    shutdown: Mutex<Option<oneshot::Sender<()>>>,
    served: Mutex<Option<JoinHandle<()>>>,
}

pub struct JobTicket {
    receiver: oneshot::Receiver<Result<Value, ExecutorFailure>>,
}

impl JobTicket {
    pub async fn wait(self) -> Result<Value, ExecutorFailure> {
        self.receiver.await.map_err(|_| ExecutorFailure::Lost)?
    }
}

pub struct ExecutorArrivals {
    changes: watch::Receiver<Option<Leader>>,
}

impl ExecutorArrivals {
    pub async fn next(&mut self) -> bool {
        loop {
            if self.changes.changed().await.is_err() {
                return false;
            }
            if self.changes.borrow_and_update().is_some() {
                return true;
            }
        }
    }
}

impl ExecutorHost {
    pub async fn start(bundle: Bundle) -> Result<Arc<Self>, BoxedError> {
        Self::start_with(bundle, DEFAULT_LIVENESS).await
    }

    pub(crate) async fn start_with(
        bundle: Bundle,
        liveness: Liveness,
    ) -> Result<Arc<Self>, BoxedError> {
        let (leader, _) = watch::channel(None);
        let state = Arc::new(HostState {
            reload_wanted: AtomicBool::new(false),
            bundle,
            liveness,
            connections: Mutex::new(Vec::new()),
            pages: watch::Sender::new(0),
            leader,
            session: Mutex::new(None),
            device_rest: Mutex::new(DeviceRest::default()),
            closing: Notify::new(),
        });
        let bound = TcpListener::bind("127.0.0.1:0").await?;
        let base_url = format!("http://{}", bound.local_addr()?);
        let (listener, reviver) = RevivingListener::wrap(bound)?;
        let application = create_router(Arc::clone(&state));
        let (shutdown, stopped) = oneshot::channel();
        let served = tokio::spawn(async move {
            let _ = axum::serve(listener, application)
                .with_graceful_shutdown(async move {
                    let _ = stopped.await;
                })
                .await;
        });
        Ok(Arc::new(Self {
            state,
            base_url,
            reviver,
            shutdown: Mutex::new(Some(shutdown)),
            served: Mutex::new(Some(served)),
        }))
    }

    #[must_use]
    pub fn open(self: &Arc<Self>, options: ExecutorSessionOptions) -> ExecutorSession {
        let session = Arc::new(SessionState::create(options));
        if let Ok(mut held) = self.state.session.lock() {
            *held = Some(Arc::clone(&session));
        }
        ExecutorSession {
            host: Arc::clone(self),
            state: session,
        }
    }

    pub fn reload_executor(&self) {
        self.state.reload_wanted.store(true, Ordering::Relaxed);
        self.state.reload_executor_now();
    }

    pub fn dismiss_executor(&self) {
        self.state.dismiss();
    }

    #[must_use]
    pub fn has_executor(&self) -> bool {
        self.state.leader.borrow().is_some()
    }

    #[must_use]
    pub fn device_rests(&self) -> bool {
        self.state
            .device_rest
            .lock()
            .is_ok_and(|rest| rest.left().is_some())
    }

    pub async fn page_connected(&self) {
        let mut pages = self.state.pages.subscribe();
        let _ = pages.wait_for(|connected| *connected > 0).await;
    }

    pub async fn every_page_gone(&self) {
        let mut pages = self.state.pages.subscribe();
        let _ = pages.wait_for(|connected| *connected == 0).await;
    }

    pub fn start_device_now(&self) {
        self.state.start_device_now();
    }

    pub fn forget_lost_devices(&self) {
        if let Ok(mut rest) = self.state.device_rest.lock() {
            *rest = DeviceRest::default();
        }
    }

    #[must_use]
    pub fn arrivals(&self) -> ExecutorArrivals {
        ExecutorArrivals {
            changes: self.state.leader.subscribe(),
        }
    }

    #[must_use]
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub async fn revive(&self) -> std::io::Result<()> {
        self.reviver.revive().await
    }

    pub async fn close(&self) {
        self.state.closing.notify_waiters();
        let sender = self.shutdown.lock().ok().and_then(|mut held| held.take());
        if let Some(shutdown) = sender {
            let _ = shutdown.send(());
        }
        let served = self.served.lock().ok().and_then(|mut held| held.take());
        if let Some(handle) = served {
            let _ = handle.await;
        }
    }
}

impl Drop for ExecutorHost {
    fn drop(&mut self) {
        self.state.closing.notify_waiters();
        let sender = self.shutdown.lock().ok().and_then(|mut held| held.take());
        if let Some(shutdown) = sender {
            let _ = shutdown.send(());
        }
    }
}

pub struct ExecutorSession {
    host: Arc<ExecutorHost>,
    state: Arc<SessionState>,
}

impl ExecutorSession {
    pub async fn wait_ready(&self) -> Result<(), ExecutorFailure> {
        let mut changes = self.host.state.leader.subscribe();
        let waited = timeout(READY_TIMEOUT, wait_leader(&mut changes)).await;
        let Ok(announced) = waited else {
            return Err(ExecutorFailure::Absent);
        };
        let leader = announced.ok_or(ExecutorFailure::Lost)?;
        self.state.accept_capabilities(leader.capabilities)?;
        self.state.capture(leader.outgoing.clone())?;
        if self.host.state.holds(&leader.outgoing) {
            Ok(())
        } else {
            Err(ExecutorFailure::Absent)
        }
    }

    #[must_use]
    pub fn attempt_url(&self, attempt_id: &str) -> String {
        format!("{}/attempt/{attempt_id}", self.host.base_url)
    }

    pub async fn register_file(&self, path: &Path) -> Result<String, BoxedError> {
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .ok_or("a registered file needs a name")?
            .to_owned();
        if !tokio::fs::metadata(path)
            .await
            .is_ok_and(|stat| stat.is_file())
        {
            return Err(
                format!("{} file not found at {}", self.state.label, path.display()).into(),
            );
        }
        let token = Uuid::new_v4().to_string();
        self.state
            .files
            .lock()
            .map_err(|_| POISONED)?
            .insert(token.clone(), path.to_path_buf());
        Ok(format!("{}{FILES_ROUTE}{token}/{name}", self.host.base_url))
    }

    pub async fn register_directory(&self, path: &Path) -> Result<String, BoxedError> {
        if !tokio::fs::metadata(path)
            .await
            .is_ok_and(|stat| stat.is_dir())
        {
            return Err(format!(
                "{} directory not found at {}",
                self.state.label,
                path.display()
            )
            .into());
        }
        let token = Uuid::new_v4().to_string();
        self.state
            .directories
            .lock()
            .map_err(|_| POISONED)?
            .insert(token.clone(), path.to_path_buf());
        Ok(format!("{}{MODELS_ROUTE}{token}", self.host.base_url))
    }

    pub fn send_job(&self, api: &str, request: &Value) -> Result<JobTicket, ExecutorFailure> {
        let job_id = Uuid::new_v4().to_string();
        let (sender, receiver) = oneshot::channel();
        self.state
            .answers
            .lock()
            .map_err(|_| ExecutorFailure::Refused(POISONED.to_owned()))?
            .insert(job_id.clone(), sender);
        if let Ok(mut active) = self.state.active.lock() {
            *active = Some(job_id.clone());
        }
        let command = write_job_command(&job_id, api, request);
        self.state.send_text(command)?;
        Ok(JobTicket { receiver })
    }

    pub async fn run(&self, api: &str, request: &Value) -> Result<Value, ExecutorFailure> {
        self.send_job(api, request)?.wait().await
    }

    pub fn send_unit(
        &self,
        attempt_id: &str,
        unit: u32,
        unit_count: u32,
    ) -> Result<(), ExecutorFailure> {
        let job_id = self.active_job()?;
        let command = write_unit_command(&job_id, attempt_id, unit, unit_count);
        self.state.send_text(command)
    }

    pub fn send_unit_close(&self, attempt_id: &str) -> Result<(), ExecutorFailure> {
        let job_id = self.active_job()?;
        let command = write_unit_close(&job_id, attempt_id);
        self.state.send_text(command)
    }

    fn active_job(&self) -> Result<String, ExecutorFailure> {
        self.state
            .active
            .lock()
            .map_err(|_| ExecutorFailure::Refused(POISONED.to_owned()))?
            .clone()
            .ok_or_else(|| self.state.ended())
    }
}

impl Drop for ExecutorSession {
    fn drop(&mut self) {
        self.state.abandon();
        let mine = self.host.state.session.lock().is_ok_and(|held| {
            held.as_ref()
                .is_some_and(|open| Arc::ptr_eq(open, &self.state))
        });
        if !mine {
            return;
        }
        if let Ok(mut held) = self.host.state.session.lock() {
            *held = None;
        }
    }
}

async fn wait_leader(changes: &mut watch::Receiver<Option<Leader>>) -> Option<Leader> {
    loop {
        let current = changes.borrow_and_update().clone();
        if current.is_some() {
            return current;
        }
        changes.changed().await.ok()?;
    }
}

fn create_router(state: Arc<HostState>) -> Router {
    Router::new()
        .route("/", get(handle_page))
        .route("/files/{token}/{name}", get(handle_file))
        .route("/models/{token}/{*name}", get(handle_directory))
        .route(
            "/attempt/{attempt}/unit/{unit}",
            get(handle_unit_window).post(unit_method_not_allowed),
        )
        .route(
            "/attempt/{attempt}/unit/{unit}/{output}",
            put(handle_unit_output).get(unit_method_not_allowed),
        )
        .route(JOB_SOCKET_PATH, any(handle_socket))
        .fallback(any(handle_asset))
        .with_state(state)
}

async fn handle_page() -> Response {
    let mut response = Response::new(Body::from(LOADER_HTML));
    let headers = response.headers_mut();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static(HTML));
    headers.insert(CACHE_CONTROL, HeaderValue::from_static(NO_STORE));
    response
}

async fn handle_file(
    State(state): State<Arc<HostState>>,
    axum::extract::Path((token, _name)): axum::extract::Path<(String, String)>,
    request: HeaderMap,
) -> Response {
    let found = state.session().and_then(|session| {
        session
            .files
            .lock()
            .ok()
            .and_then(|files| files.get(&token).cloned())
    });
    let Some(path) = found else {
        return missing();
    };
    match send_file_range(&path, OCTET_STREAM, &request).await {
        Some(response) => response,
        None => missing(),
    }
}

async fn handle_directory(
    State(state): State<Arc<HostState>>,
    axum::extract::Path((token, name)): axum::extract::Path<(String, String)>,
) -> Response {
    let found = state.session().and_then(|session| {
        session
            .directories
            .lock()
            .ok()
            .and_then(|directories| directories.get(&token).cloned())
    });
    let Some(root) = found else {
        return missing();
    };
    let Some(path) = resolve_asset(&root, &name) else {
        return missing();
    };
    let content_type = read_content_type(&path);
    match send_file(&path, content_type).await {
        Some(response) => response,
        None => missing(),
    }
}

async fn handle_unit_window(
    State(state): State<Arc<HostState>>,
    axum::extract::Path((attempt, unit)): axum::extract::Path<(String, u32)>,
) -> Response {
    receive_window(&state, &attempt, unit)
}

async fn handle_unit_output(
    State(state): State<Arc<HostState>>,
    axum::extract::Path((attempt, unit, output)): axum::extract::Path<(String, u32, String)>,
    request: Request,
) -> Response {
    receive_output(UnitOutput::create(&state, &attempt, unit, &output), request).await
}

async fn unit_method_not_allowed() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        "the unit route expects another method",
    )
        .into_response()
}

async fn handle_asset(State(state): State<Arc<HostState>>, request: Request) -> Response {
    match state.bundle.send(request.uri().path()).await {
        Some(response) => response,
        None => missing(),
    }
}

fn missing() -> Response {
    (StatusCode::NOT_FOUND, "not found").into_response()
}

async fn handle_socket(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let engine = Engine::read(
        headers
            .get(USER_AGENT)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default(),
    );
    upgrade.on_upgrade(move |socket| serve_socket(socket, state, engine))
}

async fn serve_socket(socket: WebSocket, state: Arc<HostState>, engine: Engine) {
    let (outgoing, queued) = mpsc::unbounded_channel();
    state.attach(outgoing.clone(), engine);
    state.pages.send_modify(|connected| *connected += 1);
    read_socket(socket, &state, queued, &outgoing).await;
    state.detach(&outgoing);
    state.pages.send_modify(|connected| *connected -= 1);
}

async fn read_socket(
    mut socket: WebSocket,
    state: &Arc<HostState>,
    mut queued: mpsc::UnboundedReceiver<Message>,
    outgoing: &Outgoing,
) {
    let liveness = state.liveness;
    let mut heard = Instant::now();
    let mut asking = interval(liveness.ping);
    asking.tick().await;
    loop {
        tokio::select! {
            () = state.closing.notified() => return,
            _ = asking.tick() => {
                if heard.elapsed() >= liveness.silence {
                    return;
                }
                if socket
                    .send(Message::Text(write_ping_command().into()))
                    .await
                    .is_err()
                {
                    return;
                }
            }
            sending = queued.recv() => {
                let Some(message) = sending else {
                    return;
                };
                if socket.send(message).await.is_err() {
                    return;
                }
            }
            received = socket.recv() => {
                let Some(Ok(message)) = received else {
                    return;
                };
                heard = Instant::now();
                if let Message::Text(text) = message {
                    state.accept(text.as_str(), outgoing);
                }
            }
        }
    }
}
