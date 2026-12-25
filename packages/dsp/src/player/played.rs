use crate::{
    render::{CHANNELS, QUANTUM},
    volume_turns::VolumeTurns,
};

const KEPT: usize = 1 << 15;
const KEPT_FRAMES: u64 = KEPT as u64;

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "a frame of the output is whole, not negative and far below 2^53"
)]
const fn whole(frame: f64) -> u64 {
    frame as u64
}

fn slot(frame: u64) -> usize {
    usize::try_from(frame % KEPT_FRAMES).unwrap_or_default()
}

fn keep_channel(channel: &mut [f32], from: u64, samples: &[f32]) {
    for (frame, sample) in (from..).zip(samples) {
        channel[slot(frame)] = *sample;
    }
}

fn read_channel(channel: &[f32], frames: impl Iterator<Item = Option<u64>>, read: &mut Vec<f32>) {
    read.clear();
    read.extend(frames.map(|frame| frame.map_or(0.0, |kept| channel[slot(kept)])));
}

#[derive(Clone, Copy)]
struct Wanted {
    first: Option<u64>,
    frames: u64,
    kept_from: u64,
    end: u64,
}

impl Wanted {
    fn frames(self) -> impl Iterator<Item = Option<u64>> {
        (0..self.frames).map(move |index| {
            self.first
                .map(|start| start + index)
                .filter(|frame| (self.kept_from..self.end).contains(frame))
        })
    }
}

pub(super) struct PlayedSong {
    channels: [Vec<f32>; CHANNELS],
    end: u64,
    read: [Vec<f32>; CHANNELS],
    volume: VolumeTurns,
}

impl PlayedSong {
    pub(super) fn new() -> Self {
        let kept = || vec![0.0; KEPT];
        let read = || Vec::with_capacity(QUANTUM);
        Self {
            channels: [kept(), kept()],
            end: 0,
            read: [read(), read()],
            volume: VolumeTurns::new(),
        }
    }

    pub(super) fn turn_volume(&mut self, at: f64, gain: f32) {
        self.volume.turn(whole(at.max(0.0)), gain);
    }

    pub(super) fn keep(&mut self, at: f64, planar: &[f32]) {
        let frames = planar.len() / CHANNELS;
        let from = whole(at);
        if frames > 0 {
            for (channel, samples) in self.channels.iter_mut().zip(planar.chunks_exact(frames)) {
                keep_channel(channel, from, samples);
            }
        }
        self.end = from + frames as u64;
    }

    pub(super) fn keep_silence(&mut self, at: f64, frames: usize) {
        let from = whole(at);
        let to = from + frames as u64;
        for channel in &mut self.channels {
            (from..to).for_each(|frame| channel[slot(frame)] = 0.0);
        }
        self.end = to;
    }

    pub(super) fn read(&mut self, from: f64, frames: usize) -> [&[f32]; CHANNELS] {
        let wanted = Wanted {
            first: (from >= 0.0).then(|| whole(from)),
            frames: frames as u64,
            kept_from: self.end.saturating_sub(KEPT_FRAMES),
            end: self.end,
        };
        for (channel, read) in self.channels.iter().zip(&mut self.read) {
            read_channel(channel, wanted.frames(), read);
        }
        let [left, right] = &mut self.read;
        let samples = left.iter_mut().zip(right.iter_mut());
        for (frame, (left_sample, right_sample)) in wanted.frames().zip(samples) {
            if let Some(kept) = frame {
                let gain = self.volume.gain(kept);
                *left_sample *= gain;
                *right_sample *= gain;
            }
        }
        [left, right]
    }
}
