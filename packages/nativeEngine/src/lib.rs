mod callback;
mod change;
mod control;

use std::sync::Arc;

use musetric_dsp::player::Player;
use rtrb::RingBuffer;

pub use callback::Callback;
pub use control::{Commands, Data, Events, Refused};

use callback::{Queues, Shared};

const COMMANDS: usize = 256;
const CHANGES: usize = 1_024;
const WORDS: usize = 1 << 16;

pub struct Engine {
    pub commands: Commands,
    pub data: Data,
    pub events: Events,
    pub callback: Callback,
}

#[must_use]
pub fn open(sample_rate: u32) -> Engine {
    let (command_sender, commands) = RingBuffer::new(COMMANDS);
    let (change_sender, changes) = RingBuffer::new(CHANGES);
    let (returned, returned_reader) = RingBuffer::new(2 * CHANGES);
    let (words, word_reader) = RingBuffer::new(WORDS);
    let shared = Arc::new(Shared::default());
    let queues = Queues {
        commands,
        changes,
        returned,
        words,
        shared: Arc::clone(&shared),
    };
    Engine {
        commands: Commands::new(command_sender),
        data: Data::new(change_sender, returned_reader, sample_rate),
        events: Events::new(word_reader, shared),
        callback: Callback::new(Box::new(Player::new(sample_rate)), queues),
    }
}
