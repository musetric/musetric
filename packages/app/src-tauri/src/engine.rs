#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands a command its arguments by value"
)]

use std::sync::{Arc, Mutex, MutexGuard};

use musetric_native_engine::{
    System,
    messenger::{Clock, Page, non_finite_name},
    native::{Loop, Mount, Native, Piece, StemLayout, Take, Window},
    output::Output,
    pages::{Blob, Masters},
};
use musetric_server::{BoxedError, ByteSpan, EmbeddedServer, MasterType};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, RunEvent, Runtime, WindowEvent,
    ipc::Channel,
    plugin::{Builder, TauriPlugin},
};

use crate::{MAIN_WINDOW, blocking::blocking};

#[cfg(target_os = "android")]
use crate::remote;

const PLUGIN_NAME: &str = "engine";
const PAGE_MARK: &str = "window.musetricNativeEngine = true;";
const NANOS_PER_MS: f64 = 1_000_000.0;
const POISONED: &str = "the native engine's state is poisoned";
const NOT_OPEN: &str = "the native engine is not open";
const STEM_MASTERS: [MasterType; 3] = [
    MasterType::Lead,
    MasterType::Backing,
    MasterType::Instrumental,
];

struct Host<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Masters for Host<R> {
    fn read(&self, blob: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
        let server = self
            .0
            .try_state::<EmbeddedServer>()
            .ok_or("the host is not running")?;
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

struct PageChannel(Channel<Value>);

fn word_value(word: f64) -> Value {
    non_finite_name(word).map_or_else(|| json!(word), |name| json!(name))
}

impl PageChannel {
    fn post(&self, message: &Value) {
        if let Err(error) = self.0.send(message.clone()) {
            log::error!("could not post to the page: {error}");
        }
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

    fn clock(&self, clock: &Clock) {
        self.post(&json!({
            "type": "clock",
            "frame": clock.frame,
            "nanos": clock.nanos,
            "written": clock.written,
            "readNanos": clock.read_nanos,
            "xruns": clock.xruns,
            "bufferFrames": clock.buffer_frames,
            "burstFrames": clock.burst_frames,
        }));
    }

    fn reopened(&self, report: &str) {
        log::info!("the native engine lost its output: {report}");
        self.post(&json!({ "type": "reopened", "report": report }));
    }

    fn closed(&self, reason: &str) {
        self.post(&json!({ "type": "closed", "reason": reason }));
    }
}

#[derive(Default)]
struct Engine {
    native: Mutex<Option<Native>>,
    opening: Mutex<()>,
}

impl Engine {
    fn native(&self) -> Result<MutexGuard<'_, Option<Native>>, String> {
        self.native.lock().map_err(|_| POISONED.to_owned())
    }

    fn with<T>(&self, act: impl FnOnce(&Native) -> Result<T, String>) -> Result<T, String> {
        let held = self.native()?;
        act(held.as_ref().ok_or(NOT_OPEN)?)
    }
}

#[derive(Serialize)]
struct Opened {
    output: String,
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
struct TakeMessage {
    track: usize,
    blob: String,
    frame_count: i64,
    page_starts: Vec<i64>,
    song_start_frame: f64,
    tempo: f64,
    transpose: i32,
    octave: i32,
    sounding: bool,
}

impl TakeMessage {
    fn take(self) -> Result<Take, String> {
        let frames = usize::try_from(self.frame_count).map_err(|error| error.to_string())?;
        Ok(Take {
            track: self.track,
            blob: self.blob,
            piece: Piece {
                song_start: self.song_start_frame,
                tempo: self.tempo,
                transpose: self.transpose,
                octave: self.octave,
                track: self.track,
                frame_count: frames,
            },
            layout: StemLayout {
                frame_count: self.frame_count,
                page_starts: self.page_starts,
            },
            sounding: self.sounding,
        })
    }
}

fn takes_of(messages: Vec<TakeMessage>) -> Result<Vec<Take>, String> {
    messages.into_iter().map(TakeMessage::take).collect()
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
    let open = app.state::<Engine>().native()?.take();
    drop(open);
    Ok(())
}

fn open_engine<R: Runtime>(
    app: &AppHandle<R>,
    on_event: Channel<Value>,
    chosen: Option<String>,
) -> Result<Opened, String> {
    let engine = app.state::<Engine>();
    let _turn = engine.opening.lock().map_err(|_| POISONED)?;
    close_engine(app)?;
    #[cfg(target_os = "android")]
    let card = Some(remote::card(app));
    #[cfg(not(target_os = "android"))]
    let card = None;
    let page = Arc::new(PageChannel(on_event));
    let native = Native::start::<System>(Arc::new(Host(app.clone())), page, card, chosen)?;
    let output = native.describe_output();
    let device = native
        .started()
        .map_or_else(|| "none".to_owned(), |started| started.granted.device_id);
    log::info!("the native engine opened on the device {device}: {output}");
    #[cfg(target_os = "android")]
    remote::follow(app, native.remote())?;
    *engine.native()? = Some(native);
    Ok(Opened { output })
}

#[tauri::command]
async fn open<R: Runtime>(
    app: AppHandle<R>,
    on_event: Channel<Value>,
    output: Option<String>,
) -> Result<Opened, String> {
    blocking(move || open_engine(&app, on_event, output)).await
}

#[tauri::command]
async fn choose_output<R: Runtime>(
    app: AppHandle<R>,
    output: Option<String>,
) -> Result<(), String> {
    blocking(move || {
        let asked = {
            let engine = app.state::<Engine>();
            let held = engine.native()?;
            held.as_ref().map(|native| native.choose_output(output))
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
    let takes = takes_of(mount.takes)?;
    let stems = mount.stems.into_iter().map(LayoutMessage::layout).collect();
    app.state::<Engine>().with(|native| {
        native.mount(Mount {
            project: mount.project_id,
            frame_count: mount.frame_count,
            stems,
            takes,
            resident_pages: mount.resident_page_limit,
        })
    })
}

#[tauri::command]
fn set_takes<R: Runtime>(
    app: AppHandle<R>,
    takes: Vec<TakeMessage>,
    resident_page_limit: usize,
) -> Result<(), String> {
    let laid = takes_of(takes)?;
    app.state::<Engine>()
        .with(|native| native.set_takes(&laid, resident_page_limit))
}

#[tauri::command]
fn unmount<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.state::<Engine>().with(Native::unmount)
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
    Ok(json!({
        "output": measured.output,
        "underruns": measured.underruns,
        "allocations": measured.allocations,
        "callbackTimes": measured.callback_times,
        "takeFramesSent": 0,
    }))
}

fn close_with_the_page<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    if let RunEvent::WindowEvent {
        label,
        event: WindowEvent::Destroyed,
        ..
    } = event
        && label == MAIN_WINDOW
    {
        let closing = close(app.clone());
        tauri::async_runtime::spawn(async {
            if let Err(error) = closing.await {
                log::error!("could not close the native engine: {error}");
            }
        });
    }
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
            measure
        ])
        .setup(|app, _| {
            app.manage(Engine::default());
            Ok(())
        })
        .on_event(close_with_the_page)
        .build()
}
