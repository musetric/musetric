use musetric_dsp::{
    page_mix::{PageShape, Room, Track},
    player::{Beats, Command, Player},
    render::LaidPieces,
};

pub(crate) enum Change {
    Command(Command),
    Track { track: usize, layout: Track },
    Takes(LaidPieces),
    Room(Room),
    Page { shape: PageShape, samples: Vec<f32> },
    DropPage { track: usize, index: usize },
    Beats(Beats),
    Metronome { enabled: bool, volume: f64 },
    Gain(f32),
    Fault,
    Restart(Box<Player>),
}

pub(crate) enum Returned {
    Track(Track),
    Takes(LaidPieces),
    Room(Room),
    Page { samples: Vec<f32>, refused: bool },
    Beats(Beats),
    Player(Box<Player>),
}
