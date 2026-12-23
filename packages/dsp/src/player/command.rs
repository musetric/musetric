use super::range::PlayRange;
use crate::render::STEM_COUNT;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Setting {
    Tempo(f64),
    Transpose(i32),
    Voice { octave: i32, shifted: bool },
    Volumes([f32; STEM_COUNT]),
    RecordingVolume(f32),
    Limiter { enabled: bool },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Latency {
    pub(super) total: f64,
    pub(super) input: f64,
}

impl Latency {
    #[must_use]
    pub fn new(total: f64, input: f64) -> Option<Self> {
        (total.is_finite() && input.is_finite() && input.fract() == 0.0)
            .then_some(Self { total, input })
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Remote {
    Play,
    Pause,
    Toggle,
    Seek { frame: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Transport {
    Play {
        command: f64,
        revision: f64,
        latency: Latency,
        pauses: f64,
    },
    Stop {
        command: f64,
        revision: f64,
        frame: f64,
    },
    Remote(Remote),
    SetFrozen {
        command: f64,
        frozen: bool,
    },
    Seek {
        command: f64,
        revision: f64,
        frame: f64,
    },
    SetRange {
        command: f64,
        range: Option<PlayRange>,
    },
    StartRecording {
        take: f64,
        revision: f64,
        latency: Latency,
        frame: f64,
        pass: bool,
        played: bool,
    },
    FlushRecording,
    Set(Setting),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Transport(Transport),
    SetLatency(Latency),
    SetOutputOffset(f64),
    Mount { frame_count: f64 },
    Unmount,
    MoveRun { run: f64, shift: f64 },
}
