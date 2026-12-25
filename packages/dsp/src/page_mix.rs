use std::{
    f64::consts::FRAC_PI_2,
    mem,
    ops::{Add, Rem, Sub},
};

use crate::{BoxedError, mix::add_gained};

pub const FADE_FRAMES: i64 = 256;
pub const CROSSFADE_FRAMES: i64 = 1_488;
pub const READY_MARGIN_FRAMES: i64 = 16_384;
pub const READY_STEP_FRAMES: i64 = 4_096;
pub const OUTPUT_RESERVE_FRAMES: usize = 65_536;

const NO_TRACK: &str = "The mixer has no such track";
const NO_PAGE: &str = "The track has no such page";
const TOO_WIDE: &str = "The page has more channels than the mixer";

#[must_use]
pub fn wrap_loop<Frame>(frame: Frame, from: Frame, to: Frame) -> Frame
where
    Frame: Copy + PartialOrd + Add<Output = Frame> + Sub<Output = Frame> + Rem<Output = Frame>,
{
    if frame < to {
        return frame;
    }
    from + (frame - from) % (to - from)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LoopRange {
    pub from: i64,
    pub to: i64,
    pub end: i64,
    pub cycle: bool,
}

impl LoopRange {
    #[must_use]
    pub fn song_frame(&self, frame: i64) -> i64 {
        if !self.cycle {
            return frame;
        }
        wrap_loop(frame, self.from, self.to)
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a crossfade is 1488 frames, far below the precision of f64"
    )]
    fn turn_angle(&self, song_frame: i64) -> Option<f64> {
        let into = song_frame - (self.to - CROSSFADE_FRAMES);
        (self.cycle && into >= 0 && song_frame < self.to)
            .then(|| (into as f64 + 0.5) / CROSSFADE_FRAMES as f64 * FRAC_PI_2)
    }

    #[must_use]
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        reason = "a fade is 256 frames, far below the precision of f32, and a gain is an f32"
    )]
    pub fn gain(&self, song_frame: i64) -> f32 {
        if let Some(angle) = self.turn_angle(song_frame) {
            return libm::cos(angle) as f32;
        }
        if song_frame >= self.end {
            return 0.0;
        }
        if self.cycle || song_frame < self.from {
            return 1.0;
        }
        let ramp = |distance: i64| {
            if distance < FADE_FRAMES {
                distance.max(0) as f32 / FADE_FRAMES as f32
            } else {
                1.0
            }
        };
        ramp(song_frame - self.from).min(ramp(self.end - song_frame))
    }

    #[must_use]
    #[expect(clippy::cast_possible_truncation, reason = "a gain is an f32")]
    pub fn lead_in(&self, song_frame: i64) -> Option<(i64, f32)> {
        self.turn_angle(song_frame)
            .map(|angle| (song_frame - (self.to - self.from), libm::sin(angle) as f32))
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PageShape {
    pub track: usize,
    pub index: usize,
    pub frames: usize,
    pub channels: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MixRequest {
    pub first: i64,
    pub count: usize,
    pub mask: u32,
}

#[derive(Clone, Copy)]
struct Resident {
    slot: usize,
    frames: usize,
    channels: usize,
}

#[derive(Default)]
pub struct Track {
    frame_count: i64,
    page_starts: Vec<i64>,
    pages: Vec<Option<Resident>>,
}

impl Track {
    #[must_use]
    pub fn new(frame_count: i64, page_starts: Vec<i64>) -> Self {
        let pages = vec![None; page_starts.len()];
        Self {
            frame_count,
            page_starts,
            pages,
        }
    }

    fn same_layout(&self, other: &Self) -> bool {
        self.frame_count == other.frame_count && self.page_starts == other.page_starts
    }

    fn page_of(&self, frame: i64) -> Option<usize> {
        if frame < 0 || frame >= self.frame_count || self.page_starts.is_empty() {
            return None;
        }
        Some(
            self.page_starts
                .partition_point(|start| *start <= frame)
                .saturating_sub(1),
        )
    }

    fn resident_at(&self, frame: i64) -> Option<(Resident, usize)> {
        let index = self.page_of(frame)?;
        let page = self.pages[index]?;
        Some((
            page,
            usize::try_from(frame - self.page_starts[index]).unwrap_or(0),
        ))
    }

    fn page_end(&self, index: usize) -> i64 {
        self.page_starts
            .get(index + 1)
            .copied()
            .unwrap_or(self.frame_count)
    }

    fn resident(&self, frame: i64) -> bool {
        self.page_of(frame)
            .is_none_or(|index| self.pages[index].is_some())
    }

    fn runs(&self, first: i64, count: usize) -> impl Iterator<Item = (Resident, Span)> {
        let end = first + i64::try_from(count).unwrap_or(i64::MAX);
        let mut frame = first.max(0);
        std::iter::from_fn(move || {
            let index = self.page_of(frame).filter(|_| frame < end)?;
            let start = self.page_starts[index];
            let stop = self.page_end(index).min(end);
            let span = Span {
                from: usize::try_from(frame - start).unwrap_or(0),
                to: usize::try_from(stop - start).unwrap_or(0),
                offset: usize::try_from(frame - first).unwrap_or(0),
            };
            frame = stop;
            Some((self.pages[index], span))
        })
        .filter_map(|(resident, span)| Some((resident?, span)))
    }
}

fn page_channel(slots: &[Vec<f32>], page: Resident, channel: usize) -> &[f32] {
    let source = channel.min(page.channels - 1);
    &slots[page.slot][source * page.frames..(source + 1) * page.frames]
}

fn page_sample(slots: &[Vec<f32>], place: Option<(Resident, usize)>, channel: usize) -> f32 {
    place.map_or(0.0, |(page, at)| page_channel(slots, page, channel)[at])
}

#[derive(Clone, Copy)]
struct StemMix<'mixed> {
    stem: &'mixed Track,
    volume: f32,
}

#[derive(Clone, Copy)]
struct Span {
    from: usize,
    to: usize,
    offset: usize,
}

struct Output<'mixed> {
    samples: &'mixed mut [f32],
    channels: usize,
    slots: &'mixed [Vec<f32>],
}

impl Output<'_> {
    fn add_page(&mut self, page: Resident, span: Span, volume: f32) {
        let stride = self.samples.len() / self.channels;
        for channel in 0..self.channels {
            let source = &page_channel(self.slots, page, channel)[span.from..span.to];
            let at = channel * stride + span.offset;
            add_gained(
                &mut self.samples[at..at + (span.to - span.from)],
                source,
                volume,
            );
        }
    }

    fn add_run(&mut self, mix: StemMix<'_>, request: MixRequest) {
        for (page, span) in mix.stem.runs(request.first, request.count) {
            self.add_page(page, span, mix.volume);
        }
    }

    fn add_range(&mut self, mix: StemMix<'_>, range: &LoopRange, request: MixRequest) {
        let StemMix { stem, volume } = mix;
        let stride = self.samples.len() / self.channels;
        for offset in 0..request.count {
            let frame = request.first + i64::try_from(offset).unwrap_or(0);
            let song_frame = range.song_frame(frame);
            let here = stem.resident_at(song_frame);
            let gain = range.gain(song_frame);
            let (before, lead_gain) = range
                .lead_in(song_frame)
                .map_or((None, 0.0), |(at, fade)| (stem.resident_at(at), fade));
            for channel in 0..self.channels {
                let sample = page_sample(self.slots, here, channel) * volume * gain;
                let lead = page_sample(self.slots, before, channel) * volume * lead_gain;
                self.samples[channel * stride + offset] += sample + lead;
            }
        }
    }
}

pub struct Room {
    slots: Vec<Vec<f32>>,
    free: Vec<usize>,
    tracks: Vec<Track>,
    slot_count: usize,
    track_count: usize,
}

impl Room {
    #[must_use]
    pub fn new(slot_count: usize, track_count: usize) -> Self {
        Self {
            slots: Vec::with_capacity(slot_count),
            free: Vec::with_capacity(slot_count),
            tracks: Vec::with_capacity(track_count),
            slot_count,
            track_count,
        }
    }
}

pub struct PageMixer {
    channels: usize,
    slot_samples: usize,
    slots: Vec<Vec<f32>>,
    free: Vec<usize>,
    stem_count: usize,
    tracks: Vec<Track>,
    range: Option<LoopRange>,
    output: Vec<f32>,
}

impl PageMixer {
    #[must_use]
    pub fn new(channels: usize, stem_count: usize) -> Self {
        Self {
            channels,
            slot_samples: 0,
            slots: Vec::new(),
            free: Vec::new(),
            stem_count,
            tracks: (0..stem_count).map(|_| Track::default()).collect(),
            range: None,
            output: Vec::with_capacity(channels * OUTPUT_RESERVE_FRAMES),
        }
    }

    pub fn set_track(
        &mut self,
        track: usize,
        frame_count: i64,
        page_starts: &[i64],
    ) -> Result<(), BoxedError> {
        if track >= self.tracks.len() {
            self.tracks.resize_with(track + 1, Track::default);
        }
        let current = &self.tracks[track];
        if current.frame_count == frame_count && current.page_starts == page_starts {
            return Ok(());
        }
        let layout = Track::new(frame_count, page_starts.to_vec());
        let longest = (0..layout.page_starts.len())
            .map(|index| layout.page_end(index) - layout.page_starts[index])
            .max()
            .unwrap_or(0);
        let samples = usize::try_from(longest)? * self.channels;
        if samples > self.slot_samples {
            self.slot_samples = samples;
            for slot in &mut self.slots {
                slot.reserve_exact(samples.saturating_sub(slot.len()));
            }
        }
        self.install_track(track, layout).map_err(|_| NO_TRACK)?;
        Ok(())
    }

    pub fn install_track(&mut self, track: usize, layout: Track) -> Result<Track, Track> {
        let Some(current) = self.tracks.get_mut(track) else {
            return Err(layout);
        };
        if current.same_layout(&layout) {
            return Ok(layout);
        }
        let mut replaced = mem::replace(current, layout);
        for page in replaced.pages.iter_mut().filter_map(Option::take) {
            self.free.push(page.slot);
        }
        Ok(replaced)
    }

    pub fn reserve_pages(&mut self, count: usize) {
        while self.slots.len() < count {
            self.free.push(self.slots.len());
            self.slots.push(Vec::with_capacity(self.slot_samples));
        }
    }

    pub fn grow(&mut self, mut room: Room) -> Room {
        if room.track_count > self.tracks.len() {
            room.tracks.append(&mut self.tracks);
            room.tracks.resize_with(room.track_count, Track::default);
            mem::swap(&mut self.tracks, &mut room.tracks);
        }
        if room.slot_count > self.slots.len() {
            room.slots.append(&mut self.slots);
            room.free.append(&mut self.free);
            while room.slots.len() < room.slot_count {
                room.free.push(room.slots.len());
                room.slots.push(Vec::new());
            }
            mem::swap(&mut self.slots, &mut room.slots);
            mem::swap(&mut self.free, &mut room.free);
        }
        room
    }

    pub fn page_input(&mut self, shape: PageShape) -> Result<&mut [f32], BoxedError> {
        if shape.channels == 0 || shape.channels > self.channels {
            return Err(TOO_WIDE.into());
        }
        self.drop_page(shape.track, shape.index)?;
        let slot = if let Some(slot) = self.free.pop() {
            slot
        } else {
            self.slots.push(Vec::with_capacity(self.slot_samples));
            self.slots.len() - 1
        };
        let target = self.tracks.get_mut(shape.track).ok_or(NO_TRACK)?;
        *target.pages.get_mut(shape.index).ok_or(NO_PAGE)? = Some(Resident {
            slot,
            frames: shape.frames,
            channels: shape.channels,
        });
        let input = &mut self.slots[slot];
        input.resize(shape.frames * shape.channels, 0.0);
        Ok(input)
    }

    pub fn put_page(&mut self, shape: PageShape, samples: Vec<f32>) -> Result<Vec<f32>, Vec<f32>> {
        let fits = shape.channels > 0
            && shape.channels <= self.channels
            && self.page_frames(shape.track, shape.index) == Some(shape.frames)
            && samples.len() == shape.frames * shape.channels;
        if !fits {
            return Err(samples);
        }
        let target = &mut self.tracks[shape.track];
        if let Some(page) = target.pages[shape.index].take() {
            self.free.push(page.slot);
        }
        let Some(slot) = self.free.pop() else {
            return Err(samples);
        };
        target.pages[shape.index] = Some(Resident {
            slot,
            frames: shape.frames,
            channels: shape.channels,
        });
        Ok(mem::replace(&mut self.slots[slot], samples))
    }

    #[must_use]
    pub fn page_frames(&self, track: usize, index: usize) -> Option<usize> {
        let target = self.tracks.get(track)?;
        let start = *target.page_starts.get(index)?;
        usize::try_from(target.page_end(index) - start).ok()
    }

    pub fn drop_page(&mut self, track: usize, index: usize) -> Result<(), BoxedError> {
        let target = self.tracks.get_mut(track).ok_or(NO_TRACK)?;
        if let Some(page) = target.pages.get_mut(index).and_then(Option::take) {
            self.free.push(page.slot);
        }
        Ok(())
    }

    pub fn set_range(&mut self, range: Option<LoopRange>) {
        self.range = range;
    }

    #[must_use]
    pub fn track_resident(&self, track: usize, frame: i64) -> bool {
        self.tracks
            .get(track)
            .is_none_or(|target| target.resident(frame))
    }

    pub fn read_track(&self, track: usize, first: i64, samples: &mut [f32]) {
        samples.fill(0.0);
        let Some(target) = self.tracks.get(track) else {
            return;
        };
        for (page, span) in target.runs(first, samples.len()) {
            samples[span.offset..span.offset + span.to - span.from]
                .copy_from_slice(&page_channel(&self.slots, page, 0)[span.from..span.to]);
        }
    }

    fn resident(&self, song_frame: i64) -> bool {
        self.tracks[..self.stem_count]
            .iter()
            .all(|stem| stem.resident(song_frame))
    }

    pub fn probes(&self, frame: i64, behind: bool) -> impl Iterator<Item = (i64, i64)> {
        let first = if behind {
            frame - READY_MARGIN_FRAMES
        } else {
            frame
        };
        let looped = self.range;
        (first..=frame + READY_MARGIN_FRAMES)
            .step_by(usize::try_from(READY_STEP_FRAMES).unwrap_or(1))
            .map(move |at| {
                let song_frame = looped.map_or(at, |range| range.song_frame(at));
                let until = song_frame + READY_STEP_FRAMES;
                let limit = looped
                    .filter(|range| range.cycle && song_frame < range.to)
                    .map_or(until, |range| until.min(range.to));
                (song_frame, limit)
            })
    }

    #[must_use]
    pub fn ready(&self, frame: i64, behind: bool) -> bool {
        let last = frame + READY_MARGIN_FRAMES;
        self.probes(frame, behind)
            .all(|(song_frame, _)| self.resident(song_frame))
            && self
                .range
                .filter(|range| range.cycle && last >= range.to - CROSSFADE_FRAMES)
                .is_none_or(|range| {
                    self.resident(range.from - CROSSFADE_FRAMES) && self.resident(range.from - 1)
                })
    }

    pub fn mix(&mut self, request: MixRequest, volumes: &[f32]) -> &mut [f32] {
        self.output.clear();
        self.output.resize(request.count * self.channels, 0.0);
        let mut output = Output {
            samples: &mut self.output,
            channels: self.channels,
            slots: &self.slots,
        };
        for (index, stem) in self.tracks[..self.stem_count].iter().enumerate() {
            if request.mask & (1 << index) == 0 {
                continue;
            }
            let mix = StemMix {
                stem,
                volume: volumes.get(index).copied().unwrap_or(1.0),
            };
            match &self.range {
                None => output.add_run(mix, request),
                Some(range) => output.add_range(mix, range, request),
            }
        }
        &mut self.output
    }
}
