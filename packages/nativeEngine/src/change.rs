use musetric_dsp::{
    page_mix::{PageShape, Room, Track},
    player::{Beats, Command, Player},
    render::LaidPieces,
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
    #[cfg(feature = "measure")]
    Gain(f32),
    #[cfg(feature = "measure")]
    Fault,
    Restart(Box<Player>),
}

pub(crate) enum Returned {
    Track {
        track: usize,
        layout: Track,
        refused: bool,
    },
    Takes(LaidPieces),
    Room(Room),
    Page {
        shape: PageShape,
        samples: Vec<f32>,
        refused: bool,
    },
    Beats(Beats),
    Player(Box<Player>),
}
