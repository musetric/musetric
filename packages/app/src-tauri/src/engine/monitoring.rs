#[cfg(feature = "measure")]
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(feature = "measure")]
use musetric_native_engine::monitor::Loudness;
use musetric_native_engine::monitoring::{
    Monitoring, MonitoringState, OpenedMonitoring, OutputKind, Refusal, ReverbKind,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::{Engine, microphone::PhoneMessage};
use crate::blocking::blocking;

#[cfg(any(target_os = "android", target_os = "ios"))]
const MOST_DELAY_MS: f64 = 60.0;
const FRAMES_PER_MS: f64 = 48.0;

#[cfg(target_os = "ios")]
const CURRENT_OUTPUT: Option<fn() -> Option<OutputKind>> =
    Some(musetric_native_engine::apple::session_ports::current_output_kind);
#[cfg(not(target_os = "ios"))]
const CURRENT_OUTPUT: Option<fn() -> Option<OutputKind>> = None;
pub(super) const AWAITS_HEADPHONES: bool = CURRENT_OUTPUT.is_some();

#[cfg(feature = "measure")]
static HEADPHONES_SIMULATED: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Output {
    Speaker,
    Wired,
    Usb,
    UsbHeadset,
    Bluetooth,
    Hdmi,
    Other,
}

impl From<OutputKind> for Output {
    fn from(kind: OutputKind) -> Self {
        match kind {
            OutputKind::Speaker => Self::Speaker,
            OutputKind::Wired => Self::Wired,
            OutputKind::Usb => Self::Usb,
            OutputKind::UsbHeadset => Self::UsbHeadset,
            OutputKind::Bluetooth => Self::Bluetooth,
            OutputKind::Hdmi => Self::Hdmi,
            OutputKind::Other => Self::Other,
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum PageRefusal {
    Output { output: Output },
    UnknownOutput,
    Late { delay_ms: f64, most_ms: f64 },
    Untimed,
    Feedback { coupling_db: f64, most_level: f64 },
    Noise { most_level: f64 },
    Take,
    Left,
    Failed { reason: String },
}

impl From<&Refusal> for PageRefusal {
    fn from(refusal: &Refusal) -> Self {
        match refusal {
            Refusal::Output(kind) => Self::Output {
                output: (*kind).into(),
            },
            Refusal::UnknownOutput(_) => Self::UnknownOutput,
            Refusal::Late {
                latency_frames,
                most_frames,
            } => Self::Late {
                delay_ms: delay_ms(*latency_frames),
                most_ms: delay_ms(*most_frames),
            },
            Refusal::Untimed => Self::Untimed,
            Refusal::Feedback {
                coupling_db,
                most_level,
            } => Self::Feedback {
                coupling_db: f64::from(*coupling_db),
                most_level: f64::from(*most_level),
            },
            Refusal::Noise { most_level } => Self::Noise {
                most_level: f64::from(*most_level),
            },
            Refusal::Take => Self::Take,
            Refusal::Left => Self::Left,
            Refusal::Failed(reason) => Self::Failed {
                reason: reason.clone(),
            },
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(super) enum MonitoringOpening {
    Heard { device_id: String, delay_ms: f64 },
    Muted { refusal: PageRefusal },
    Refused { refusal: PageRefusal },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageMonitoringState {
    #[serde(skip_serializing_if = "Option::is_none")]
    delay_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    muted: Option<PageRefusal>,
    reopenings: u32,
}

impl From<&MonitoringState> for PageMonitoringState {
    fn from(state: &MonitoringState) -> Self {
        Self {
            delay_ms: state.latency_frames.map(delay_ms),
            muted: state.muted.as_ref().map(PageRefusal::from),
            reopenings: state.reopenings,
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum MonitoringNotice<'reason> {
    Monitoring {
        opening: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        delay_ms: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        muted: Option<PageRefusal>,
    },
    MonitoringLost {
        opening: u32,
        reason: &'reason str,
    },
}

#[cfg(any(target_os = "android", feature = "measure"))]
fn output_kind_named(name: &str) -> Option<OutputKind> {
    match name {
        "speaker" => Some(OutputKind::Speaker),
        "wired" => Some(OutputKind::Wired),
        "usb" => Some(OutputKind::Usb),
        "usbHeadset" => Some(OutputKind::UsbHeadset),
        "bluetooth" => Some(OutputKind::Bluetooth),
        "hdmi" => Some(OutputKind::Hdmi),
        "other" => Some(OutputKind::Other),
        _ => None,
    }
}

fn reverb_kind_named(name: &str) -> Option<ReverbKind> {
    match name {
        "room" => Some(ReverbKind::Room),
        "plate" => Some(ReverbKind::Plate),
        "hall" => Some(ReverbKind::Hall),
        _ => None,
    }
}

#[cfg(target_os = "android")]
mod route {
    use std::time::Duration;

    use musetric_native_engine::monitoring::OutputKind;
    use serde::{Deserialize, de::DeserializeOwned};
    use serde_json::json;
    use tauri::{AppHandle, Manager, Runtime, async_runtime};

    use crate::engine::AndroidPlugin;

    const PATIENCE: Duration = Duration::from_secs(1);
    const LOSS_PATIENCE: Duration = Duration::from_millis(300);

    #[derive(Deserialize)]
    struct Kind {
        kind: Option<String>,
    }

    #[derive(Deserialize)]
    struct Stay {
        stays: bool,
    }

    fn ask<R: Runtime, A: DeserializeOwned>(
        app: &AppHandle<R>,
        question: &str,
        id: i32,
        patience: Duration,
    ) -> Option<A> {
        let plugin = &app.state::<AndroidPlugin<R>>().0;
        let asked = async_runtime::block_on(async {
            let answer = plugin.run_mobile_plugin_async::<A>(question, json!({ "deviceId": id }));
            tokio::time::timeout(patience, answer).await
        });
        match asked {
            Ok(Ok(answer)) => Some(answer),
            Ok(Err(error)) => {
                log::error!("{question} of the output {id} is unknown: {error}");
                None
            }
            Err(_) => {
                log::error!("{question} of the output {id} did not come in {patience:?}");
                None
            }
        }
    }

    pub(super) fn output_kind<R: Runtime>(
        app: &AppHandle<R>,
        device_id: &str,
    ) -> Option<OutputKind> {
        let id: i32 = device_id.parse().ok()?;
        let told: Kind = ask(app, "outputKind", id, PATIENCE)?;
        told.kind.as_deref().and_then(super::output_kind_named)
    }

    pub(super) fn output_stays<R: Runtime>(app: &AppHandle<R>, id: i32) -> Option<bool> {
        ask(app, "outputStays", id, LOSS_PATIENCE).map(|told: Stay| told.stays)
    }
}

#[cfg(target_os = "android")]
pub(super) fn follow_outputs<R: Runtime>(app: &AppHandle<R>) {
    let asked = app.clone();
    musetric_native_engine::follow_outputs(move |id| route::output_stays(&asked, id));
    let kinds = app.clone();
    musetric_native_engine::know_speakers(move |id| {
        #[cfg(feature = "measure")]
        if HEADPHONES_SIMULATED.load(Ordering::Acquire) {
            return Some(false);
        }
        route::output_kind(&kinds, &id.to_string()).map(|kind| kind == OutputKind::Speaker)
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(
    not(any(target_os = "android", target_os = "ios")),
    expect(dead_code, reason = "only Android and iOS play the voice")
)]
pub(super) struct VoiceRequest {
    device_id: Option<String>,
    phone: PhoneMessage,
    opening: u32,
    output_correction_frames: Option<f64>,
    usb_headphones: bool,
}

#[cfg(target_os = "android")]
fn output_route<R: Runtime>(app: &AppHandle<R>) -> musetric_native_engine::monitoring::Route {
    let routes = app.clone();
    Box::new(move |device| route::output_kind(&routes, device))
}

#[cfg(target_os = "ios")]
fn output_route<R: Runtime>(_: &AppHandle<R>) -> musetric_native_engine::monitoring::Route {
    Box::new(musetric_native_engine::apple::session_ports::output_kind)
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn open<R: Runtime>(
    app: &AppHandle<R>,
    monitoring: &Monitoring,
    request: VoiceRequest,
) -> Result<OpenedMonitoring, Refusal> {
    use std::sync::Arc;

    use musetric_native_engine::{
        SystemFastInput,
        monitoring::{Current, MonitoringRequest},
    };

    let VoiceRequest {
        device_id,
        phone,
        opening,
        output_correction_frames,
        usb_headphones,
    } = request;
    let page = app.state::<Engine>().page().map_err(Refusal::Failed)?;
    let lost = Arc::clone(&page);
    let changed = page;
    monitoring.open::<SystemFastInput>(MonitoringRequest {
        device_id,
        phone: cfg!(target_os = "android").then(|| phone.into()),
        route: output_route(app),
        current: CURRENT_OUTPUT.map(|read| Box::new(read) as Current),
        usb_headphones,
        most_frames: MOST_DELAY_MS * FRAMES_PER_MS,
        output_correction_frames,
        lost: Box::new(move |reason| {
            log::error!("monitoring is lost: {reason}");
            lost.tell(&MonitoringNotice::MonitoringLost { opening, reason });
        }),
        changed: Box::new(move |state| {
            if let Some(refusal) = &state.muted {
                log::info!("the voice is muted: {refusal}");
            }
            let PageMonitoringState {
                delay_ms, muted, ..
            } = state.into();
            changed.tell(&MonitoringNotice::Monitoring {
                opening,
                delay_ms,
                muted,
            });
        }),
    })
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn open<R: Runtime>(
    _: &AppHandle<R>,
    _: &Monitoring,
    _: VoiceRequest,
) -> Result<OpenedMonitoring, Refusal> {
    Err(Refusal::Failed(
        "the native engine monitors no voice on this system".to_owned(),
    ))
}

fn delay_ms(frames: f64) -> f64 {
    frames / FRAMES_PER_MS
}

#[tauri::command]
pub(super) async fn open_monitoring<R: Runtime>(
    app: AppHandle<R>,
    voice: VoiceRequest,
) -> Result<MonitoringOpening, String> {
    blocking(move || {
        #[cfg(target_os = "ios")]
        crate::require_microphone_permission()?;
        let engine = app.state::<Engine>();
        let monitoring = engine.with(|native| Ok(native.monitoring()))?;
        match open(&app, &monitoring, voice) {
            Ok(OpenedMonitoring::Heard {
                granted,
                latency_frames,
            }) => {
                log::info!(
                    "the native engine plays the voice of the device {} by {}, {:.1} ms late",
                    granted.device_id,
                    granted.path,
                    delay_ms(latency_frames)
                );
                Ok(MonitoringOpening::Heard {
                    device_id: granted.device_id,
                    delay_ms: delay_ms(latency_frames),
                })
            }
            Ok(OpenedMonitoring::Muted(refusal)) => {
                log::info!("the native engine waits for headphones to play the voice: {refusal}");
                Ok(MonitoringOpening::Muted {
                    refusal: (&refusal).into(),
                })
            }
            Err(refusal) => {
                log::info!("the native engine plays no voice: {refusal}");
                Ok(MonitoringOpening::Refused {
                    refusal: (&refusal).into(),
                })
            }
        }
    })
    .await
}

#[tauri::command]
pub(super) async fn close_monitoring<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    blocking(move || {
        app.state::<Engine>()
            .with(|native| Ok(native.monitoring()))?
            .close()
    })
    .await
}

#[tauri::command]
pub(super) fn set_app_left<R: Runtime>(app: AppHandle<R>, left: bool) -> Result<(), String> {
    app.state::<Engine>().with(|native| {
        native.monitoring().leave_app(left);
        Ok(())
    })
}

#[tauri::command]
pub(super) fn set_monitor_level<R: Runtime>(app: AppHandle<R>, level: f32) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.monitoring().set_level(level))
}

#[tauri::command]
pub(super) fn set_monitor_reverb<R: Runtime>(
    app: AppHandle<R>,
    kind: String,
    level: f32,
) -> Result<(), String> {
    let reverb = reverb_kind_named(&kind).ok_or(format!("{kind} is no kind of reverb"))?;
    app.state::<Engine>()
        .with(|native| native.monitoring().set_reverb(reverb, level))
}

#[tauri::command]
pub(super) fn monitoring_state<R: Runtime>(
    app: AppHandle<R>,
) -> Result<PageMonitoringState, String> {
    let state = app
        .state::<Engine>()
        .with(|native| native.monitoring().state())?;
    Ok((&state).into())
}

#[cfg(feature = "measure")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HeardLevel {
    peak: f32,
    rms: f64,
    frames: u64,
}

#[cfg(feature = "measure")]
impl From<Loudness> for HeardLevel {
    fn from(loudness: Loudness) -> Self {
        Self {
            peak: loudness.peak,
            rms: loudness.rms(),
            frames: loudness.frames,
        }
    }
}

#[cfg(feature = "measure")]
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VoiceMeasure {
    #[serde(skip_serializing_if = "Option::is_none")]
    delay_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    muted: Option<PageRefusal>,
    reopenings: u32,
    silences: u32,
    longest_silence_ms: f64,
    input: HeardLevel,
    mixed: HeardLevel,
    lowest_ceiling: f32,
    limited_frames: u64,
    cut_frames: u64,
    played_frames: u64,
    held_frames: u64,
    gaps: u64,
    drops: u64,
    dropped_frames: u64,
    clamped_frames: u64,
    broken_frames: u64,
    long_calls: u64,
}

#[cfg(feature = "measure")]
#[tauri::command]
pub(super) fn monitoring_levels<R: Runtime>(app: AppHandle<R>) -> Result<VoiceMeasure, String> {
    let (levels, state) = app.state::<Engine>().with(|native| {
        let monitoring = native.monitoring();
        Ok((monitoring.take_levels()?, monitoring.state()?))
    })?;
    let counts = state.counts;
    Ok(VoiceMeasure {
        delay_ms: state.latency_frames.map(delay_ms),
        muted: state.muted.as_ref().map(PageRefusal::from),
        reopenings: state.reopenings,
        silences: state.silences,
        longest_silence_ms: state.longest_silence.as_secs_f64() * 1_000.0,
        input: levels.input.into(),
        mixed: levels.mixed.into(),
        lowest_ceiling: levels.lowest_ceiling,
        limited_frames: levels.limited_frames,
        cut_frames: levels.cut_frames,
        played_frames: counts.played_frames,
        held_frames: counts.held_frames,
        gaps: counts.gaps,
        drops: counts.drops,
        dropped_frames: counts.dropped_frames,
        clamped_frames: counts.clamped_frames,
        broken_frames: counts.broken_frames,
        long_calls: counts.long_calls,
    })
}

#[cfg(feature = "measure")]
#[tauri::command]
pub(super) fn simulate_monitoring_route<R: Runtime>(
    app: AppHandle<R>,
    kind: Option<String>,
) -> Result<(), String> {
    let simulated = kind
        .map(|name| output_kind_named(&name).ok_or(format!("{name} is no kind of output")))
        .transpose()?;
    HEADPHONES_SIMULATED.store(
        matches!(
            simulated,
            Some(OutputKind::Wired | OutputKind::Usb | OutputKind::UsbHeadset)
        ),
        Ordering::Release,
    );
    #[cfg(target_os = "ios")]
    musetric_native_engine::apple::session_ports::simulate_output_kind(simulated);
    app.state::<Engine>()
        .with(|native| native.monitoring().simulate_route(simulated))
}

#[cfg(feature = "measure")]
#[tauri::command]
pub(super) fn limit_monitoring_delay<R: Runtime>(
    app: AppHandle<R>,
    most_ms: Option<f64>,
) -> Result<(), String> {
    let most_frames = most_ms.map(|most| most * FRAMES_PER_MS);
    app.state::<Engine>()
        .with(|native| native.monitoring().limit_delay(most_frames))
}

#[cfg(feature = "measure")]
#[tauri::command]
pub(super) fn stall_voice_input<R: Runtime>(
    app: AppHandle<R>,
    lag_frames: u64,
) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.monitoring().stall_input(lag_frames))
}
