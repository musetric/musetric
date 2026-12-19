use super::{motion::Motion, playhead::PlayheadLine, range::Loop, recording::CHUNK_FRAMES};

const EVENTS_RESERVE: usize = 256;
const CHUNKS_RESERVE: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Ack {
    pub command: f64,
    pub playing: bool,
    pub motion: Motion,
    pub frame: f64,
    pub revision: f64,
    pub ended: bool,
    pub glide: bool,
    pub pauses: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Event {
    Ack(Ack),
    Mounted,
    Playhead {
        line: PlayheadLine,
        command: f64,
    },
    RequestWindow {
        frame: f64,
        loop_span: Option<Loop>,
    },
    RecordingStarted {
        take: f64,
    },
    RecordingChunk {
        sequence: f64,
        start_frame: f64,
        offset: f64,
        first_sample: usize,
        length: usize,
    },
    RecordingFlushed {
        sequence: f64,
        active: bool,
        tap: Option<Tap>,
    },
    RecordingPlayed {
        sequence: f64,
        start_frame: f64,
        offset: f64,
        first_sample: usize,
        length: usize,
    },
    RecordingPassStarted,
    RecordingPassEnded {
        complete: bool,
    },
    LoopTurned {
        revision: f64,
        from: f64,
        to: f64,
        output_frame: f64,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tap {
    pub start_frame: f64,
    pub offset: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct ChunkPlace {
    pub(super) sequence: f64,
    pub(super) start_frame: f64,
    pub(super) offset: f64,
}

pub(super) struct Outbox {
    events: Vec<Event>,
    samples: Vec<f32>,
}

impl Outbox {
    pub(super) fn new() -> Self {
        Self {
            events: Vec::with_capacity(EVENTS_RESERVE),
            samples: Vec::with_capacity(CHUNKS_RESERVE * CHUNK_FRAMES),
        }
    }

    pub(super) fn push(&mut self, event: Event) {
        self.events.push(event);
    }

    pub(super) fn push_chunk(&mut self, place: ChunkPlace, samples: &[f32]) {
        let first_sample = self.samples.len();
        self.samples.extend_from_slice(samples);
        self.events.push(Event::RecordingChunk {
            sequence: place.sequence,
            start_frame: place.start_frame,
            offset: place.offset,
            first_sample,
            length: samples.len(),
        });
    }

    pub(super) fn push_played(&mut self, place: ChunkPlace, left: &[f32], right: &[f32]) {
        let first_sample = self.samples.len();
        for (left_sample, right_sample) in left.iter().zip(right) {
            self.samples
                .extend_from_slice(&[*left_sample, *right_sample]);
        }
        self.events.push(Event::RecordingPlayed {
            sequence: place.sequence,
            start_frame: place.start_frame,
            offset: place.offset,
            first_sample,
            length: left.len().min(right.len()),
        });
    }

    pub(super) fn chunks(&self) -> impl Iterator<Item = (ChunkPlace, &[f32])> {
        self.events.iter().filter_map(|event| match *event {
            Event::RecordingChunk {
                sequence,
                start_frame,
                offset,
                first_sample,
                length,
            } => Some((
                ChunkPlace {
                    sequence,
                    start_frame,
                    offset,
                },
                &self.samples[first_sample..first_sample + length],
            )),
            _ => None,
        })
    }

    pub(super) fn clear(&mut self) {
        self.events.clear();
        self.samples.clear();
    }

    pub(super) fn drain(&mut self, mut post: impl FnMut(&Event, &[f32])) {
        let Self { events, samples } = self;
        for event in events.drain(..) {
            post(&event, samples);
        }
        samples.clear();
    }
}
