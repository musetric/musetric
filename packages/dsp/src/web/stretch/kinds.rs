#![expect(
    clippy::float_cmp,
    reason = "wasm_bindgen reads a kind from a number of JavaScript by comparing it with each one"
)]

use wasm_bindgen::prelude::wasm_bindgen;

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlayerCommandKind {
    Play = 1,
    Stop = 2,
    SetFrozen = 3,
    Seek = 4,
    SetLatency = 5,
    SetOutputOffset = 6,
    SetRange = 7,
    StartRecording = 8,
    Mount = 9,
    Unmount = 10,
    FlushRecording = 11,
    SetTempo = 12,
    SetTranspose = 13,
    SetVoice = 14,
    SetVolumes = 15,
    SetRecordingVolume = 16,
}

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlayerEventKind {
    Ack = 1,
    Mounted = 2,
    Playhead = 3,
    RequestWindow = 4,
    RecordingStarted = 5,
    RecordingChunk = 6,
    RecordingFlushed = 7,
    RecordingPassStarted = 8,
    RecordingPassEnded = 9,
}

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlayerMotionKind {
    Stopped = 0,
    Rolling = 1,
    Held = 2,
    Buffering = 3,
}
