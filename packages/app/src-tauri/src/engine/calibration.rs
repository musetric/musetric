use musetric_native_engine::{
    calibration::{Notice, Outcome, Peak, Verdict},
    native::Native,
    voice_level::VoiceHeard,
};
use musetric_server::EmbeddedServer;
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, Runtime};

use super::{Engine, NO_HOST};
use crate::blocking::blocking;

const fn name_verdict(verdict: Verdict) -> &'static str {
    Verdict::NAMES[verdict.code()]
}

fn click_message(kind: &str, click_index: usize, (peak, verdict): (&Peak, Verdict)) -> Value {
    json!({
        "kind": kind,
        "clickIndex": click_index,
        "peak": {
            "clickFrame": peak.click_frame,
            "onsetFrame": peak.onset_frame,
            "peakValue": peak.peak_value,
            "noiseValue": peak.noise_value,
        },
        "verdict": name_verdict(verdict),
    })
}

fn outcome_message(outcome: &Outcome) -> Value {
    let kind = Outcome::NAMES[outcome.code()];
    match outcome {
        Outcome::Measured {
            frame_counts,
            latency,
        } => json!({
            "kind": kind,
            "latencyFrameCount": latency,
            "measuredLatencyFrameCounts": frame_counts,
        }),
        _ => json!({ "kind": kind }),
    }
}

pub(super) fn notice_message(notice: &Notice, latency_frames: Option<f64>) -> Value {
    let message = match notice {
        Notice::Level {
            click_index,
            level,
            quiet,
        } => {
            let mut heard = json!({
                "kind": "level",
                "clickIndex": click_index.map_or(json!(-1), |index| json!(index)),
                "level": level,
            });
            if let Some(room) = quiet {
                heard["quiet"] = json!(room);
            }
            heard
        }
        Notice::Heard {
            click_index,
            peak,
            verdict,
        } => click_message("heard", *click_index, (peak, *verdict)),
        Notice::Closed {
            click_index,
            peak,
            verdict,
        } => click_message("closed", *click_index, (peak, *verdict)),
        Notice::Done {
            verdicts,
            outcome,
            guess,
        } => {
            let mut done = json!({
                "kind": "done",
                "verdicts": verdicts.iter().copied().map(name_verdict).collect::<Vec<_>>(),
                "outcome": outcome_message(outcome),
            });
            if let Some(frames) = latency_frames {
                done["roundTripFrameCount"] = json!(frames);
            }
            if let Some(frames) = guess {
                done["guessFrameCount"] = json!(frames);
            }
            done
        }
        Notice::Failed { reason } => json!({ "kind": "failed", "reason": reason }),
        Notice::Beat { index } => json!({ "kind": "beat", "index": index }),
    };
    json!({ "type": "calibration", "notice": message })
}

#[tauri::command]
pub(super) fn watch_input_level<R: Runtime>(
    app: AppHandle<R>,
    watched: bool,
) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.watch_input_level(watched))
}

#[tauri::command]
pub(super) fn calibrate<R: Runtime>(
    app: AppHandle<R>,
    search_offset_frames: f64,
) -> Result<Value, String> {
    let plan = app
        .state::<Engine>()
        .with(|native| native.calibrate(search_offset_frames))?;
    Ok(json!({ "clickCount": plan.click_count, "seconds": plan.seconds }))
}

#[tauri::command]
pub(super) fn start_click_round<R: Runtime>(
    app: AppHandle<R>,
    gap_frames: f64,
    lead_frames: f64,
    heard: bool,
) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.start_round(gap_frames, lead_frames, heard))
}

#[tauri::command]
pub(super) fn lay_click_round<R: Runtime>(
    app: AppHandle<R>,
    gap_frames: f64,
) -> Result<(), String> {
    app.state::<Engine>()
        .with(|native| native.lay_round(gap_frames))
}

#[tauri::command]
pub(super) fn stop_calibration<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.state::<Engine>().with(Native::stop_calibration)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HeardVoice {
    floor_db: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    loudness_db: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    over_floor_db: Option<f64>,
    sung_seconds: f64,
    singing_seconds: f64,
    lost_seconds: f64,
}

#[tauri::command]
pub(super) fn start_voice_level<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.state::<Engine>().with(Native::start_voice_level)
}

#[tauri::command]
pub(super) fn sing_voice_level<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    app.state::<Engine>().with(Native::sing_voice_level)
}

#[tauri::command]
pub(super) async fn finish_voice_level<R: Runtime>(
    app: AppHandle<R>,
) -> Result<HeardVoice, String> {
    let workers = app
        .try_state::<EmbeddedServer>()
        .ok_or(NO_HOST)?
        .cleaning_workers();
    let finish = app.state::<Engine>().with(Native::finish_voice_level)?;
    blocking(move || {
        let VoiceHeard {
            floor_db,
            loudness_db,
            over_floor_db,
            sung_seconds,
            singing_seconds,
            lost_seconds,
        } = finish.wait(&workers)?;
        Ok(HeardVoice {
            floor_db,
            loudness_db,
            over_floor_db,
            sung_seconds,
            singing_seconds,
            lost_seconds,
        })
    })
    .await
}
