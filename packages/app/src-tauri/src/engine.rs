#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands a command its arguments by value"
)]

mod calibration;
#[cfg(not(target_os = "android"))]
mod devices;
#[cfg(not(target_os = "android"))]
mod inputs;
mod loop_tries;
#[cfg(feature = "measure")]
mod measure_take;
mod microphone;
mod monitoring;
mod take;
#[cfg(any(target_os = "android", target_os = "windows", target_os = "macos"))]
mod volume;

use std::sync::{Arc, Mutex, MutexGuard, atomic::AtomicU64};

use musetric_native_engine::{
    System,
    calibration::Notice,
    loop_tries::LoopTries,
    messenger::{Clock, Page, non_finite_name},
    native::{Loop, Measured, Mount, Native, Piece, StemLayout, Take, Window},
    output::Output,
    pages::{Blob, Masters, Sound},
    route::{Became, RouteChange, RouteDevice},
};
use musetric_server::{BoxedError, ByteSpan, EmbeddedServer, MasterType};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, RunEvent, Runtime, WindowEvent,
    ipc::Channel,
    plugin::{Builder, PluginApi, TauriPlugin},
};

use crate::{MAIN_WINDOW, blocking::blocking};

use tauri::ipc::InvokeResponseBody;
#[cfg(target_os = "android")]
use tauri::plugin::PluginHandle;

#[cfg(target_vendor = "apple")]
use crate::now_playing;
#[cfg(target_os = "android")]
use crate::remote;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use musetric_native_engine::SystemVolume;
#[cfg(target_os = "ios")]
use musetric_native_engine::apple::interruptions::Interruptions as SystemWatch;
#[cfg(target_os = "macos")]
use musetric_native_engine::apple::sleep::Sleep as SystemWatch;

const PLUGIN_NAME: &str = "engine";
#[cfg(target_os = "android")]
const ANDROID_PACKAGE: &str = "com.musetric.client";
#[cfg(target_os = "android")]
const ANDROID_PLUGIN: &str = "EnginePlugin";
const PAGE_MARK: &str = "window.musetricNativeEngine = true;";
const NANOS_PER_MS: f64 = 1_000_000.0;
const POISONED: &str = "the native engine's state is poisoned";
const NOT_OPEN: &str = "the native engine is not open";
const NO_HOST: &str = "the host is not running";
const STEM_MASTERS: [MasterType; 3] = [
    MasterType::Lead,
    MasterType::Backing,
    MasterType::Instrumental,
];

#[cfg(target_os = "android")]
struct AndroidPlugin<R: Runtime>(PluginHandle<R>);

struct Host<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Masters for Host<R> {
    fn read(&self, blob: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
        let server = self.0.try_state::<EmbeddedServer>().ok_or(NO_HOST)?;
        let span = ByteSpan { from, to };
        match blob {
            Blob::Master { project, stem } => {
                let master = *STEM_MASTERS.get(*stem).ok_or("no such stem")?;
                server.master_bytes(*project, master, span)
            }
            Blob::Piece { blob } => server.blob_bytes(blob, span),
        }
    }
}

struct PageChannel {
    events: Channel<Value>,
    heard: Channel,
}

fn word_value(word: f64) -> Value {
    non_finite_name(word).map_or_else(|| json!(word), |name| json!(name))
}

impl PageChannel {
    fn post(&self, message: &Value) {
        if let Err(error) = self.events.send(message.clone()) {
            log::error!("could not post to the page: {error}");
        }
    }

    fn tell(&self, message: &impl Serialize) {
        match serde_json::to_value(message) {
            Ok(value) => self.post(&value),
            Err(error) => log::error!("could not write a message to the page: {error}"),
        }
    }

    fn round_trip(&self, microphone: u64, latency_frames: f64) {
        self.post(&json!({
            "type": "roundTrip",
            "microphone": microphone,
            "latencyFrames": latency_frames,
        }));
    }

    fn microphone_lost(&self, microphone: u64, reason: &str) {
        log::warn!("the native engine lost the microphone {microphone}: {reason}");
        self.post(&json!({
            "type": "microphoneLost",
            "microphone": microphone,
            "reason": reason,
        }));
    }
}

impl Page for PageChannel {
    fn events(&self, words: &[f64]) {
        let values: Vec<Value> = words.iter().copied().map(word_value).collect();
        self.post(&json!({ "type": "events", "words": values }));
    }

    fn failed(&self, reason: &str) {
        log::error!("the native engine failed: {reason}");
        self.post(&json!({ "type": "failed", "reason": reason }));
    }

    fn ask(&self, number: u64) {
        self.post(&json!({ "type": "ask", "number": number }));
    }

    fn input_level(&self, level: f64) {
        self.post(&json!({ "type": "inputLevel", "level": level }));
    }

    fn calibrated(&self, notice: &Notice, latency_frames: Option<f64>) {
        self.post(&calibration::notice_message(notice, latency_frames));
    }

    fn clock(&self, clock: &Clock) {
        let mut message = json!({
            "type": "clock",
            "frame": clock.frame,
            "nanos": clock.nanos,
            "written": clock.written,
            "readNanos": clock.read_nanos,
            "xruns": clock.xruns,
            "bufferFrames": clock.buffer_frames,
            "burstFrames": clock.burst_frames,
            "processed": clock.processed,
        });
        if let Some(stand) = clock.stand {
            message["stand"] = json!(stand);
        }
        self.post(&message);
    }

    fn reopened(&self, report: &str) {
        log::info!("the native output opened again: {report}");
        self.post(&json!({ "type": "reopened", "report": report }));
    }

    fn closed(&self, reason: &str) {
        log::warn!("the native output closed: {reason}");
        self.post(&json!({ "type": "closed", "reason": reason }));
    }

    fn route_changed(&self, change: RouteChange) {
        let RouteChange { device, became } = change;
        log::info!("the {device:?} in use of the native engine is {became:?}");
        self.post(&json!({
            "type": "routeChanged",
            "device": match device {
                RouteDevice::Output => "output",
                RouteDevice::Microphone => "microphone",
            },
            "became": match became {
                Became::Gone => "gone",
                Became::TakenOver => "takenOver",
            },
        }));
    }

    fn heard(&self, chunk: &[u8]) {
        let body = InvokeResponseBody::Raw(chunk.to_vec());
        if let Err(error) = self.heard.send(body) {
            log::error!("could not post what the microphone heard: {error}");
        }
    }
}

struct Open {
    native: Native,
    page: Arc<PageChannel>,
}

#[derive(Default)]
struct Engine {
    open: Mutex<Option<Open>>,
    opening: Mutex<()>,
    microphones: AtomicU64,
    loop_tries: Arc<LoopTries>,
    #[cfg(target_vendor = "apple")]
    watch: Mutex<Option<SystemWatch>>,
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    volume: Mutex<Option<SystemVolume>>,
}

impl Engine {
    fn open(&self) -> Result<MutexGuard<'_, Option<Open>>, String> {
        self.open.lock().map_err(|_| POISONED.to_owned())
    }

    fn page(&self) -> Result<Arc<PageChannel>, String> {
        let held = self.open()?;
        let open = held.as_ref().ok_or(NOT_OPEN)?;
        Ok(Arc::clone(&open.page))
    }

    #[cfg(target_vendor = "apple")]
    fn follow(&self, watch: Option<SystemWatch>) -> Result<(), String> {
        let mut held = self.watch.lock().map_err(|_| POISONED)?;
        *held = watch;
        Ok(())
    }

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    fn follow_volume(&self, volume: Option<SystemVolume>) -> Result<(), String> {
        let mut held = self.volume.lock().map_err(|_| POISONED)?;
        *held = volume;
        Ok(())
    }

    fn busy(&self) -> bool {
        match self.open.try_lock() {
            Ok(held) => held.as_ref().is_some_and(|open| open.native.busy()),
            Err(_) => true,
        }
    }

    fn with<T>(&self, act: impl FnOnce(&Native) -> Result<T, String>) -> Result<T, String> {
        let held = self.open()?;
        act(&held.as_ref().ok_or(NOT_OPEN)?.native)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    output: String,
    awaits_headphones: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LayoutMessage {
    frame_count: i64,
    page_starts: Vec<i64>,
}

impl LayoutMessage {
    fn layout(self) -> StemLayout {
        StemLayout {
            frame_count: self.frame_count,
            page_starts: self.page_starts,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum SoundMessage {
    Blob(String),
    LoopTry(String),
}

impl SoundMessage {
    fn sound(self, loop_tries: &LoopTries) -> Option<Sound> {
        match self {
            Self::Blob(blob) => Some(Sound::Stored(Blob::Piece { blob })),
            Self::LoopTry(id) => {
                let held = loop_tries.find(&id);
                if held.is_none() {
                    log::warn!("the try {id} is laid after it was let go");
                }
                held.map(|sung| Sound::Held(sung.samples))
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TakeMessage {
    track: usize,
    sound: SoundMessage,
    frame_count: i64,
    page_starts: Vec<i64>,
    song_start_frame: f64,
    moved_frames: f64,
    tempo: f64,
    transpose: i32,
    octave: i32,
    gain_db: f64,
    correction_db: f64,
    take: usize,
    sounding: bool,
}

impl TakeMessage {
    fn take(self, loop_tries: &LoopTries) -> Result<Option<Take>, String> {
        let frames = usize::try_from(self.frame_count).map_err(|error| error.to_string())?;
        Ok(self.sound.sound(loop_tries).map(|sound| Take {
            track: self.track,
            sound,
            piece: Piece {
                song_start: self.song_start_frame,
                moved: self.moved_frames,
                tempo: self.tempo,
                transpose: self.transpose,
                octave: self.octave,
                gain_db: self.gain_db,
                correction_db: self.correction_db,
                take: self.take,
                track: self.track,
                frame_count: frames,
            },
            layout: StemLayout {
                frame_count: self.frame_count,
                page_starts: self.page_starts,
            },
            sounding: self.sounding,
        }))
    }
}

impl Engine {
    fn takes_of(&self, messages: Vec<TakeMessage>) -> Result<Vec<Take>, String> {
        let named: Vec<String> = messages
            .iter()
            .filter_map(|take| match &take.sound {
                SoundMessage::LoopTry(id) => Some(id.clone()),
                SoundMessage::Blob(_) => None,
            })
            .collect();
        self.loop_tries.lay(&named);
        let takes = messages.into_iter().map(|take| take.take(&self.loop_tries));
        takes.filter_map(Result::transpose).collect()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MountMessage {
    project_id: i64,
    frame_count: f64,
    stems: Vec<LayoutMessage>,
    takes: Vec<TakeMessage>,
    resident_page_limit: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WindowMessage {
    frame: f64,
    loop_from: Option<f64>,
    loop_to: Option<f64>,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the clock's nanoseconds since the start of the system stay below 2^53 for a hundred days, and lose less than a microsecond for centuries"
)]
fn clock_ms(nanos: i64) -> f64 {
    nanos as f64 / NANOS_PER_MS
}

#[tauri::command]
fn clock() -> f64 {
    clock_ms(System::clock_nanos())
}

fn close_engine<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    if let Err(error) = remote::release(app) {
        log::warn!("could not release the media session: {error}");
    }
    #[cfg(target_vendor = "apple")]
    app.state::<Engine>().follow(None)?;
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    app.state::<Engine>().follow_volume(None)?;
    #[cfg(target_vendor = "apple")]
    now_playing::forget(app);
    let open = app.state::<Engine>().open()?.take();
    drop(open);
    Ok(())
}

fn open_engine<R: Runtime>(
    app: &AppHandle<R>,
    on_event: Channel<Value>,
    on_heard: Channel,
    chosen: Option<String>,
) -> Result<Opened, String> {
    let engine = app.state::<Engine>();
    let _turn = engine.opening.lock().map_err(|_| POISONED)?;
    close_engine(app)?;
    #[cfg(target_os = "android")]
    let card = Some(remote::card(app));
    #[cfg(target_vendor = "apple")]
    let card = Some(now_playing::card(app));
    #[cfg(not(any(target_os = "android", target_vendor = "apple")))]
    let card = None;
    let page = Arc::new(PageChannel {
        events: on_event,
        heard: on_heard,
    });
    let native = Native::start::<System>(
        Arc::new(Host(app.clone())),
        Arc::<PageChannel>::clone(&page),
        card,
        chosen,
    )?;
    let output = native.describe_output();
    log::info!("the native engine opened: {output}");
    #[cfg(target_os = "android")]
    remote::follow(app, native.remote())?;
    #[cfg(target_os = "ios")]
    engine.follow(Some(SystemWatch::follow(
        &native.remote(),
        &native.monitoring(),
    )))?;
    #[cfg(target_os = "macos")]
    engine.follow(Some(SystemWatch::follow(
        &native.remote(),
        &native.microphone(),
    )))?;
    #[cfg(target_vendor = "apple")]
    now_playing::follow(app, native.remote());
    *engine.open()? = Some(Open { native, page });
    #[cfg(target_os = "android")]
    volume::follow(app)?;
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    engine.follow_volume(Some(volume::follow(app)))?;
    Ok(Opened {
        output,
        awaits_headphones: monitoring::AWAITS_HEADPHONES,
    })
}

#[tauri::command]
async fn open<R: Runtime>(
    app: AppHandle<R>,
    on_event: Channel<Value>,
    on_heard: Channel,
    output: Option<String>,
) -> Result<Opened, String> {
    blocking(move || open_engine(&app, on_event, on_heard, output)).await
}

#[tauri::command]
async fn choose_output<R: Runtime>(
    app: AppHandle<R>,
    output: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let asked = {
            let engine = app.state::<Engine>();
            let held = engine.open()?;
            held.as_ref().map(|open| open.native.choose_output(output))
        };
        let Some(answered) = asked else {
            return Ok(());
        };
        answered?.recv().map_err(|error| error.to_string())?
    })
    .await
}

#[tauri::command]
async fn close<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    blocking(move || {
        let engine = app.state::<Engine>();
        let _turn = engine.opening.lock().map_err(|_| POISONED)?;
        close_engine(&app)
    })
    .await
}

#[tauri::command]
fn command<R: Runtime>(app: AppHandle<R>, words: Vec<f64>) -> Result<(), String> {
    app.state::<Engine>().with(|native| native.command(&words))
}

#[tauri::command]
fn mount<R: Runtime>(app: AppHandle<R>, mount: MountMessage) -> Result<(), String> {
    let engine = app.state::<Engine>();
    let takes = engine.takes_of(mount.takes)?;
    let stems = mount.stems.into_iter().map(LayoutMessage::layout).collect();
    let project = mount.project_id;
    engine.with(|native| {
        native.mount(Mount {
            project,
            frame_count: mount.frame_count,
            stems,
            takes,
            resident_pages: mount.resident_page_limit,
        })
    })?;
    #[cfg(target_vendor = "apple")]
    now_playing::name(&app, project);
    Ok(())
}

#[tauri::command]
fn set_takes<R: Runtime>(
    app: AppHandle<R>,
    takes: Vec<TakeMessage>,
    resident_page_limit: usize,
) -> Result<(), String> {
    let engine = app.state::<Engine>();
    let laid = engine.takes_of(takes)?;
    engine.with(|native| native.set_takes(&laid, resident_page_limit))
}

#[tauri::command]
fn unmount<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let engine = app.state::<Engine>();
    engine.loop_tries.lay(&[]);
    engine.with(Native::unmount)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MetronomeMessage {
    beats: Vec<i32>,
    downbeats: Vec<u8>,
    enabled: bool,
    volume: f64,
}

#[tauri::command]
fn metronome<R: Runtime>(app: AppHandle<R>, metronome: MetronomeMessage) -> Result<(), String> {
    let MetronomeMessage {
        beats,
        downbeats,
        enabled,
        volume,
    } = metronome;
    app.state::<Engine>()
        .with(|native| native.set_metronome((beats, downbeats), enabled, volume))
}

#[tauri::command]
fn target<R: Runtime>(app: AppHandle<R>, window: WindowMessage) -> Result<(), String> {
    let loop_span = window
        .loop_from
        .zip(window.loop_to)
        .map(|(from, to)| Loop { from, to });
    app.state::<Engine>().with(|native| {
        native.target(Window {
            frame: window.frame,
            loop_span,
        })
    })
}

#[tauri::command]
fn measure<R: Runtime>(app: AppHandle<R>, gain: Option<f32>, fault: bool) -> Result<Value, String> {
    let engine = app.state::<Engine>();
    #[cfg(feature = "measure")]
    engine.with(|native| native.measure(gain, fault))?;
    #[cfg(not(feature = "measure"))]
    if gain.is_some() || fault {
        return Err("only the measure build sets the gain or a fault".to_owned());
    }
    let measured = engine.with(Native::measured)?;
    let mut answer = json!({
        "output": measured.output,
        "underruns": measured.underruns,
        "allocations": measured.allocations,
        "callbackTimes": measured.callback_times,
        "takeFramesSent": measured.take_frames,
        "inputLostFrames": measured.input_lost_frames,
        "inputOverruns": measured.input_overruns,
    });
    #[cfg(feature = "measure")]
    {
        answer["freshSnapshot"] = json!(true);
    }
    add_longest_callback(&mut answer, &measured);
    if let Some(server) = app.try_state::<EmbeddedServer>() {
        let cleanings = server.cleanings();
        answer["cleaningsStarted"] = json!(cleanings.started);
        answer["cleaningsDone"] = json!(cleanings.done);
    }
    Ok(answer)
}

#[cfg(feature = "measure")]
fn add_longest_callback(answer: &mut Value, measured: &Measured) {
    answer["longestCallbackMicros"] = json!(measured.longest_callback_micros);
}

#[cfg(not(feature = "measure"))]
const fn add_longest_callback(_: &mut Value, _: &Measured) {}

#[tauri::command]
fn tap_input<R: Runtime>(app: AppHandle<R>, tapped: bool) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.tap_input(tapped))
}

pub(crate) fn player_busy<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Engine>()
        .is_some_and(|engine| engine.busy())
}

pub(crate) async fn close_without_page<R: Runtime>(app: AppHandle<R>) {
    if app.try_state::<Engine>().is_none() {
        return;
    }
    if let Err(error) = close(app).await {
        log::error!("could not close the native engine: {error}");
    }
}

fn close_with_the_page<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let RunEvent::WindowEvent {
        label,
        event: WindowEvent::Destroyed,
        ..
    } = event
        && label == MAIN_WINDOW
    {
        tauri::async_runtime::spawn(close_without_page(app.clone()));
    }
}

#[cfg(target_os = "android")]
fn register_android_plugin<R: Runtime>(
    app: &AppHandle<R>,
    api: &PluginApi<R, ()>,
) -> Result<(), Box<dyn std::error::Error>> {
    let handle = api.register_android_plugin(ANDROID_PACKAGE, ANDROID_PLUGIN)?;
    app.manage(AndroidPlugin(handle));
    monitoring::follow_outputs(app);
    Ok(())
}

#[cfg(not(target_os = "android"))]
#[expect(
    clippy::unnecessary_wraps,
    reason = "Android registers the plugin that answers the system's inputs here, which may fail"
)]
const fn register_android_plugin<R: Runtime>(
    _: &AppHandle<R>,
    _: &PluginApi<R, ()>,
) -> Result<(), Box<dyn std::error::Error>> {
    Ok(())
}

pub(crate) fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .js_init_script(PAGE_MARK)
        .invoke_handler(tauri::generate_handler![
            clock,
            open,
            choose_output,
            close,
            command,
            mount,
            set_takes,
            unmount,
            metronome,
            target,
            measure,
            tap_input,
            #[cfg(feature = "measure")]
            measure_take::measure_create,
            #[cfg(feature = "measure")]
            measure_take::measure_bind,
            #[cfg(feature = "measure")]
            measure_take::measure_fresh,
            #[cfg(feature = "measure")]
            measure_take::measure_cancel,
            microphone::open_microphone,
            microphone::close_microphone,
            microphone::set_input_gain,
            monitoring::open_monitoring,
            monitoring::close_monitoring,
            monitoring::set_app_left,
            monitoring::set_monitor_level,
            monitoring::set_monitor_reverb,
            monitoring::monitoring_state,
            #[cfg(feature = "measure")]
            monitoring::monitoring_levels,
            #[cfg(feature = "measure")]
            monitoring::simulate_monitoring_route,
            #[cfg(feature = "measure")]
            monitoring::limit_monitoring_delay,
            #[cfg(feature = "measure")]
            monitoring::stall_voice_input,
            calibration::watch_input_level,
            calibration::start_voice_level,
            calibration::sing_voice_level,
            calibration::finish_voice_level,
            calibration::calibrate,
            calibration::stop_calibration,
            calibration::start_click_round,
            loop_tries::start_loop_try,
            loop_tries::clean_loop_try,
            loop_tries::read_loop_try,
            loop_tries::take_loop_try_song,
            loop_tries::keep_loop_tries,
            take::start_take,
            take::answer,
            #[cfg(not(target_os = "android"))]
            devices::audio_devices,
            #[cfg(not(target_os = "android"))]
            devices::watch_devices,
            #[cfg(any(target_vendor = "apple", target_os = "windows"))]
            devices::microphone_access,
            #[cfg(any(target_vendor = "apple", target_os = "windows"))]
            devices::ask_microphone,
            #[cfg(target_os = "ios")]
            devices::open_microphone_settings,
            #[cfg(not(target_os = "android"))]
            inputs::prepare_input,
            #[cfg(not(target_os = "android"))]
            inputs::watch_output_volume
        ])
        .setup(|app, api| {
            app.manage(Engine::default());
            register_android_plugin(app, &api)?;
            #[cfg(not(target_os = "android"))]
            app.manage(devices::Watched::default());
            #[cfg(target_vendor = "apple")]
            app.manage(now_playing::SharedCard::default());
            Ok(())
        })
        .on_event(close_with_the_page)
        .build()
}
