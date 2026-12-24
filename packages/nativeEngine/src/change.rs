use crate::{calibration::Listening, capture::Capture, monitor::Monitor};
use musetric_dsp::{
    page_mix::{PageShape, Room, Track},
    player::{Beats, Command, Player},
    render::LaidPieces,
    reverb::Choice,
};

pub(crate) enum Change {
    Command(Command),
    Track {
        track: usize,
        layout: Track,
    },
    Takes(LaidPieces),
    Room(Room),
    Page {
        shape: PageShape,
        samples: Vec<f32>,
    },
    DropPage {
        track: usize,
        index: usize,
    },
    Beats(Beats),
    Metronome {
        enabled: bool,
        volume: f64,
    },
    Capture(Option<Box<Capture>>),
    InputGain(f32),
    SystemVolume {
        at: Option<f64>,
        gain: f32,
    },
    Listening(Option<Box<Listening>>),
    Monitor(Option<Box<Monitor>>),
    MonitorLevel(f32),
    MonitorReverb(Choice),
    #[cfg(feature = "measure")]
    Gain(f32),
    #[cfg(feature = "measure")]
    Fault,
    Restart(Box<Player>),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Fate {
    Taken,
    Refused,
    Failed,
}

pub(crate) enum Returned {
    Track {
        track: usize,
        layout: Track,
        fate: Fate,
    },
    Takes(LaidPieces),
    Room(Room),
    Page {
        shape: PageShape,
        samples: Vec<f32>,
        fate: Fate,
    },
    Beats(Beats),
    Capture(Option<Box<Capture>>),
    Listening(Option<Box<Listening>>),
    Monitor(Option<Box<Monitor>>),
    Player(Box<Player>),
}
