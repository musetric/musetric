use axum::extract::ws::{CloseFrame, Message, Utf8Bytes};
use serde_json::{Map, Value, json};

use crate::{
    realtime::{
        TakeStart,
        session::{HeldRun, MovedRun},
    },
    recording::RecordingSummary,
};

pub(crate) fn text(event: &Value) -> Message {
    Message::Text(Utf8Bytes::from(event.to_string()))
}

pub(crate) fn close(code: u16, reason: &str) -> Message {
    Message::Close(Some(CloseFrame {
        code,
        reason: Utf8Bytes::from(reason.to_owned()),
    }))
}

pub(crate) fn project_opened(stem_files: &Map<String, Value>) -> Value {
    json!({ "type": "project.opened", "stemBlobIds": stem_files })
}

pub(crate) fn recording_started(start: &TakeStart) -> Value {
    json!({
        "type": "recording.started",
        "sessionId": start.take_id,
        "recordingId": start.recording_id,
        "tempo": start.format.tempo,
        "transpose": start.format.transpose,
        "octave": start.format.octave,
        "gainDb": start.format.gain_db,
    })
}

pub(crate) fn recording_resumed(start: &TakeStart, runs: &[HeldRun]) -> Value {
    let held: Vec<Value> = runs
        .iter()
        .map(|run| {
            json!({
                "startFrame": run.start_frame,
                "frameCount": run.frame_count,
                "shift": run.shift,
            })
        })
        .collect();
    json!({
        "type": "recording.resumed",
        "sessionId": start.take_id,
        "recordingId": start.recording_id,
        "octave": start.format.octave,
        "runs": held,
    })
}

pub(crate) fn run_moved(session_id: &str, moved: MovedRun) -> Value {
    json!({
        "type": "recording.runMoved",
        "sessionId": session_id,
        "run": moved.run,
        "startFrame": moved.start_frame,
        "shift": moved.shift,
    })
}

pub(crate) fn beat() -> Value {
    json!({ "type": "beat" })
}

pub(crate) fn recording_finished(session_id: &str, unsaved: bool, cut: bool) -> Value {
    json!({
        "type": "recording.finished",
        "sessionId": session_id,
        "unsaved": unsaved,
        "cut": cut,
    })
}

pub(crate) fn recording_refused(session_id: &str, held: bool) -> Value {
    let mut refused = recording_finished(session_id, false, false);
    if held {
        refused["held"] = Value::Bool(true);
    }
    refused
}

pub(crate) fn recording_changed(recording_id: i64) -> Value {
    json!({ "type": "recording.changed", "recordingId": recording_id })
}

pub(crate) fn recording_item(recording: &RecordingSummary) -> Value {
    let unsaved: Vec<&str> = recording.unsaved.iter().map(|fault| fault.name()).collect();
    json!({
        "id": recording.id,
        "name": recording.name,
        "active": recording.active,
        "empty": recording.empty,
        "lost": recording.lost,
        "unsaved": unsaved,
    })
}

pub(crate) fn recording_list(recordings: &[RecordingSummary]) -> Value {
    let listed: Vec<Value> = recordings.iter().map(recording_item).collect();
    json!({ "type": "recording.list", "recordings": listed })
}

pub(crate) fn peaks_changed(recording_id: i64, start_peak_index: usize, peaks: &[f32]) -> Value {
    json!({
        "type": "recording.peaksChanged",
        "recordingId": recording_id,
        "startPeakIndex": start_peak_index,
        "peaks": peaks,
    })
}

pub(crate) fn failed(error: &str) -> Value {
    json!({ "type": "error", "error": error })
}
