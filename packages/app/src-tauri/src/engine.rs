#![expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands a command its arguments by value"
)]

use std::sync::{Arc, Mutex, MutexGuard};

use musetric_native_engine::{
    messenger::{Clock, Page},
    native::{Loop, Mount, Native, Piece, Sharing, StemLayout, Take, Window},
    pages::{Blob, Masters},
};
use musetric_server::{BoxedError, ByteSpan, EmbeddedServer, MasterType};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Runtime,
    ipc::Channel,
    plugin::{Builder, TauriPlugin},
};

const PLUGIN_NAME: &str = "engine";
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
    if word.is_finite() {
        json!(word)
    } else if word.is_nan() {
        json!("NaN")
    } else if word > 0.0 {
        json!("Infinity")
    } else {
        json!("-Infinity")
    }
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
}

#[derive(Default)]
struct Engine(Mutex<Option<Native>>);

impl Engine {
    fn native(&self) -> Result<MutexGuard<'_, Option<Native>>, String> {
        self.0.lock().map_err(|_| POISONED.to_owned())
    }

    fn with<T>(&self, act: impl FnOnce(&Native) -> Result<T, String>) -> Result<T, String> {
        let held = self.native()?;
        act(held.as_ref().ok_or(NOT_OPEN)?)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Opened {
    sample_rate: i32,
    burst_frames: i32,
    buffer_frames: i32,
    capacity_frames: i32,
    exclusive: bool,
    device_id: i32,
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

#[tauri::command]
fn open<R: Runtime>(app: AppHandle<R>, on_event: Channel<Value>) -> Result<Opened, String> {
    let engine = app.state::<Engine>();
    let mut held = engine.native()?;
    *held = None;
    let native = Native::start(Arc::new(Host(app.clone())), Arc::new(PageChannel(on_event)))?;
    let granted = native.granted;
    let output = native.describe_output();
    log::info!("the native engine opened: {output}");
    *held = Some(native);
    Ok(Opened {
        sample_rate: granted.sample_rate,
        burst_frames: granted.burst_frames,
        buffer_frames: granted.buffer_frames,
        capacity_frames: granted.capacity_frames,
        exclusive: granted.sharing == Sharing::Exclusive,
        device_id: granted.device_id,
        output,
    })
}

#[tauri::command]
fn close<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    *app.state::<Engine>().native()? = None;
    Ok(())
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
        "takeFramesSent": 0,
    }))
}

pub(crate) fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new(PLUGIN_NAME)
        .invoke_handler(tauri::generate_handler![
            open, close, command, mount, set_takes, unmount, metronome, target, measure
        ])
        .setup(|app, _| {
            app.manage(Engine::default());
            Ok(())
        })
        .build()
}
