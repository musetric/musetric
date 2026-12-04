use std::{
    collections::BTreeSet,
    sync::{
        Arc, Mutex,
        mpsc::{Receiver, TryRecvError},
    },
};

use musetric_dsp::{
    BoxedError,
    flac_pages::FlacPages,
    page_mix::PageShape,
    page_window::{Aim, Placement, Window},
    render::StemLayout,
};

use crate::Control;

const PREFIX_BYTES: u64 = 1 << 16;
const PREFIX_LIMIT: u64 = 1 << 24;
const WAV_HEADER_BYTES: u64 = 44;
const WAV_SAMPLE_BYTES: u64 = 2;
const WAV_FULL_SCALE: f32 = 32_768.0;
const POISONED: &str = "the engine's data are poisoned";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Blob {
    Master { project: i64, stem: usize },
    Piece { blob: String },
}

#[derive(Clone)]
pub enum Sound {
    Stored(Blob),
    Held(Arc<[f32]>),
}

pub trait Masters: Send + Sync {
    fn read(&self, blob: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError>;
}

pub struct Track {
    pub track: usize,
    pub sound: Sound,
    pub layout: StemLayout,
    pub placement: Placement,
}

pub struct Data {
    pub control: Control,
    pub layout_revision: u64,
}

pub struct Laid {
    pub tracks: Vec<Track>,
    pub layout_revision: u64,
}

pub enum Order {
    Mount(Laid),
    Takes(Laid),
    Window(Window),
    Target(Window),
    Unmount,
    Quit,
}

pub trait Failures: Send + Sync {
    fn failed(&self, reason: String);
}

enum Put {
    Taken,
    Stale,
}

struct Wanted {
    index: usize,
    distance: f64,
}

struct Loaded {
    track: Track,
    flac: Option<FlacPages>,
    resident: BTreeSet<usize>,
    wanted: Vec<Wanted>,
}

pub struct Feed {
    pub masters: Arc<dyn Masters>,
    pub data: Arc<Mutex<Data>>,
    pub failures: Arc<dyn Failures>,
}

pub struct Loader {
    masters: Arc<dyn Masters>,
    data: Arc<Mutex<Data>>,
    failures: Arc<dyn Failures>,
    orders: Receiver<Order>,
    sample_rate: f64,
    tracks: Vec<Loaded>,
    layout_revision: u64,
    window: Window,
    played: Window,
}

const START: Window = Window {
    frame: 0.0,
    loop_span: None,
};

fn whole(value: u64) -> Result<usize, BoxedError> {
    Ok(usize::try_from(value)?)
}

impl Loader {
    #[must_use]
    pub fn new(feed: Feed, orders: Receiver<Order>, sample_rate: u32) -> Self {
        let Feed {
            masters,
            data,
            failures,
        } = feed;
        Self {
            masters,
            data,
            failures,
            orders,
            sample_rate: f64::from(sample_rate),
            tracks: Vec::new(),
            layout_revision: 0,
            window: START,
            played: START,
        }
    }

    pub fn run(mut self) {
        while let Ok(order) = self.orders.recv() {
            if !self.apply(order) || !self.drain() {
                return;
            }
        }
    }

    fn drain(&mut self) -> bool {
        loop {
            let next = match self.orders.try_recv() {
                Ok(next) => next,
                Err(TryRecvError::Empty) if self.pump_one() => continue,
                Err(TryRecvError::Empty) => return true,
                Err(TryRecvError::Disconnected) => return false,
            };
            if !self.apply(next) {
                return false;
            }
        }
    }

    fn apply(&mut self, order: Order) -> bool {
        match order {
            Order::Mount(laid) => {
                self.layout_revision = laid.layout_revision;
                self.tracks = laid.tracks.into_iter().map(loaded).collect();
                self.window = START;
                self.played = START;
                self.aim();
            }
            Order::Takes(laid) => {
                self.layout_revision = laid.layout_revision;
                let stems = self
                    .tracks
                    .drain(..)
                    .filter(|kept| matches!(kept.track.sound, Sound::Stored(Blob::Master { .. })));
                self.tracks = stems.chain(laid.tracks.into_iter().map(loaded)).collect();
                self.aim();
            }
            Order::Window(window) => {
                self.played = window;
                self.window = window;
                self.aim();
            }
            Order::Target(window) => {
                self.window = window;
                self.aim();
            }
            Order::Unmount => self.tracks.clear(),
            Order::Quit => return false,
        }
        true
    }

    fn aim(&mut self) {
        let aim = Aim::new(self.window, self.played, self.sample_rate);
        let mut dropped = Vec::new();
        for state in &mut self.tracks {
            let place = &state.track.placement;
            let kept: BTreeSet<usize> = aim.kept(&state.track.layout, place).into_iter().collect();
            let track = state.track.track;
            dropped.extend(
                state
                    .resident
                    .difference(&kept)
                    .map(|index| (track, *index)),
            );
            state.resident.retain(|index| kept.contains(index));
            state.wanted = aim
                .wanted(&state.track.layout, place)
                .into_iter()
                .map(|index| Wanted {
                    index,
                    distance: aim.distance(&state.track.layout, place, index),
                })
                .collect();
        }
        let Ok(mut data) = self.data.lock() else {
            self.failures.failed(POISONED.to_owned());
            return;
        };
        for (track, index) in dropped {
            if let Err(refused) = data.control.drop_page(track, index) {
                self.failures.failed(refused.to_string());
            }
        }
    }

    fn pump_one(&mut self) -> bool {
        let nearest = self
            .tracks
            .iter()
            .enumerate()
            .filter_map(|(at, state)| {
                let mut wanted = state.wanted.iter();
                wanted
                    .find(|page| !state.resident.contains(&page.index))
                    .map(|page| (at, page))
            })
            .min_by(|(_, left), (_, right)| left.distance.total_cmp(&right.distance));
        let Some((at, &Wanted { index, .. })) = nearest else {
            return false;
        };
        self.tracks[at].resident.insert(index);
        match self.load(at, index) {
            Ok(Put::Taken) => true,
            Ok(Put::Stale) => {
                self.tracks[at].resident.remove(&index);
                false
            }
            Err(error) => {
                self.failures.failed(format!(
                    "the page {index} of the track {} could not be read: {error}",
                    self.tracks[at].track.track
                ));
                true
            }
        }
    }

    fn load(&mut self, at: usize, index: usize) -> Result<Put, BoxedError> {
        let buffer = self.data.lock().map_err(|_| POISONED)?.control.buffer();
        let masters = Arc::clone(&self.masters);
        let Loaded { track, flac, .. } = &mut self.tracks[at];
        let read = match &track.sound {
            Sound::Stored(blob @ Blob::Master { .. }) => {
                read_master((masters.as_ref(), blob), flac, index, buffer)?
            }
            Sound::Stored(blob @ Blob::Piece { .. }) => {
                read_piece((masters.as_ref(), blob), &track.layout, index, buffer)?
            }
            Sound::Held(held) => read_held(held, &track.layout, index, buffer)?,
        };
        let shape = PageShape {
            track: track.track,
            index,
            frames: read.frames,
            channels: read.channels,
        };
        let mut data = self.data.lock().map_err(|_| POISONED)?;
        if data.layout_revision != self.layout_revision {
            return Ok(Put::Stale);
        }
        data.control.put_page(shape, read.samples)?;
        Ok(Put::Taken)
    }
}

fn loaded(track: Track) -> Loaded {
    Loaded {
        track,
        flac: None,
        resident: BTreeSet::new(),
        wanted: Vec::new(),
    }
}

fn open_master(masters: &dyn Masters, blob: &Blob) -> Result<FlacPages, BoxedError> {
    let mut length = PREFIX_BYTES;
    loop {
        let prefix = masters.read(blob, 0, Some(length))?;
        if let Some(pages) = FlacPages::read(&prefix)? {
            return Ok(pages);
        }
        if u64::try_from(prefix.len())? < length || length >= PREFIX_LIMIT {
            return Err("the master's header does not fit its first bytes".into());
        }
        length *= 4;
    }
}

struct PageSound {
    frames: usize,
    channels: usize,
    samples: Vec<f32>,
}

fn read_master(
    (masters, blob): (&dyn Masters, &Blob),
    flac: &mut Option<FlacPages>,
    index: usize,
    mut samples: Vec<f32>,
) -> Result<PageSound, BoxedError> {
    let pages = match flac {
        Some(opened) => opened,
        None => flac.insert(open_master(masters, blob)?),
    };
    let page = *pages
        .pages()
        .get(index)
        .ok_or("the master has no such page")?;
    let bytes = masters.read(blob, page.byte_start, page.byte_end)?;
    pages.decode(index, &bytes)?;
    samples.clear();
    samples.extend_from_slice(pages.samples());
    Ok(PageSound {
        frames: whole(page.frames)?,
        channels: pages.channels(),
        samples,
    })
}

fn page_span(layout: &StemLayout, index: usize) -> Result<(i64, i64), BoxedError> {
    let starts = &layout.page_starts;
    let start = starts.get(index).ok_or("the take has no such page")?;
    let end = starts.get(index + 1).unwrap_or(&layout.frame_count);
    Ok((*start, *end))
}

fn read_held(
    held: &[f32],
    layout: &StemLayout,
    index: usize,
    mut samples: Vec<f32>,
) -> Result<PageSound, BoxedError> {
    let (start, end) = page_span(layout, index)?;
    let page = held
        .get(usize::try_from(start)?..usize::try_from(end)?)
        .ok_or("the held take is shorter than its layout")?;
    samples.clear();
    samples.extend_from_slice(page);
    Ok(PageSound {
        frames: page.len(),
        channels: 1,
        samples,
    })
}

fn read_piece(
    (masters, blob): (&dyn Masters, &Blob),
    layout: &StemLayout,
    index: usize,
    mut samples: Vec<f32>,
) -> Result<PageSound, BoxedError> {
    let (start, end) = page_span(layout, index)?;
    let from = u64::try_from(start)?;
    let to = u64::try_from(end)?;
    let bytes = masters.read(
        blob,
        WAV_HEADER_BYTES + from * WAV_SAMPLE_BYTES,
        Some(WAV_HEADER_BYTES + to * WAV_SAMPLE_BYTES),
    )?;
    let frames = whole(to - from)?;
    if bytes.len() < frames * 2 {
        return Err("the piece of the recording is shorter than its layout".into());
    }
    samples.clear();
    samples.extend(
        bytes
            .as_chunks::<2>()
            .0
            .iter()
            .take(frames)
            .map(|pair| f32::from(i16::from_le_bytes(*pair)) / WAV_FULL_SCALE),
    );
    Ok(PageSound {
        frames,
        channels: 1,
        samples,
    })
}
