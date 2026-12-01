use super::{motion::Motion, playhead::PlayheadLine, range::Loop};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ack {
    pub command: f64,
    pub playing: bool,
    pub motion: Motion,
    pub frame: f64,
    pub revision: f64,
    pub ended: bool,
    pub glide: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RecordingView {
    pub playing: bool,
    pub frame: f64,
    pub pending_output: f64,
    pub tempo: f64,
    pub loop_span: Option<Loop>,
    pub input_latency: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    Ack(Ack),
    Mounted,
    Playhead(PlayheadLine),
    RequestWindow { frame: f64, loop_span: Option<Loop> },
    RecordingStart(RecordingView),
    RecordingSeek { frame: f64, view: RecordingView },
    RecordingInputReset(RecordingView),
}
