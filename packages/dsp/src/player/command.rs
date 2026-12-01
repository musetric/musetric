use super::range::PlayRange;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Latency {
    pub total: f64,
    pub input: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Play {
        command: f64,
        revision: f64,
        latency: Latency,
    },
    Stop {
        command: f64,
        revision: f64,
        frame: f64,
    },
    Hold {
        command: f64,
        held: bool,
    },
    Seek {
        command: f64,
        revision: f64,
        frame: f64,
    },
    SetLatency(Latency),
    SetOutputOffset(f64),
    SetRange {
        command: f64,
        range: Option<PlayRange>,
    },
    StartTake {
        revision: f64,
        latency: Latency,
    },
    Mount {
        frame_count: f64,
    },
    Unmount,
}
