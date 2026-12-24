use crate::{BoxedError, loudness::LoudnessMeter};

pub const OVER_FLOOR_DB: f64 = 12.0;
const BLOCKS_PER_SECOND: u32 = 10;
const DIGITAL_FLOOR_POWER: f64 = 1.0e-10;
const HOLE_FRAMES: usize = 128;
const NOTHING: &str = "the microphone gave nothing to measure";
const NO_ROOM: &str = "the room was not heard before the singing";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VoiceHeard {
    pub floor_db: f64,
    pub loudness_db: Option<f64>,
    pub over_floor_db: Option<f64>,
    pub sung_seconds: f64,
    pub singing_seconds: f64,
    pub lost_seconds: f64,
}

pub struct VoiceLevelMeter {
    rate: f64,
    block_frames: usize,
    block: Vec<f32>,
    singing: bool,
    singing_frames: u64,
    floor: Vec<f64>,
    floor_power: Option<f64>,
    sung: Vec<f64>,
    pairs: Vec<f32>,
    meter: LoudnessMeter,
    sounded: bool,
    lost_frames: u64,
}

fn power_db(power: f64) -> f64 {
    10.0 * libm::log10(power)
}

fn has_hole(block: &[f32]) -> bool {
    block
        .chunk_by(|&left, &right| (left == 0.0) == (right == 0.0))
        .any(|run| run.len() >= HOLE_FRAMES && run[0] == 0.0)
}

fn median(values: &mut [f64]) -> Option<f64> {
    values.sort_by(f64::total_cmp);
    values.get(values.len() / 2).copied()
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a measure lasts seconds, far below 2^52 frames"
)]
const fn to_f64(frames: usize) -> f64 {
    frames as f64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a measure lasts seconds, far below 2^52 frames"
)]
const fn frames_to_f64(frames: u64) -> f64 {
    frames as f64
}

impl VoiceLevelMeter {
    pub fn create(sample_rate: u32) -> Result<Self, BoxedError> {
        let block_frames = usize::try_from(sample_rate / BLOCKS_PER_SECOND)?;
        if block_frames == 0 {
            return Err(format!("a rate of {sample_rate} holds no block").into());
        }
        Ok(Self {
            rate: f64::from(sample_rate),
            block_frames,
            block: Vec::with_capacity(block_frames),
            singing: false,
            singing_frames: 0,
            floor: Vec::new(),
            floor_power: None,
            sung: Vec::new(),
            pairs: Vec::with_capacity(block_frames * 2),
            meter: LoudnessMeter::create(sample_rate)?,
            sounded: false,
            lost_frames: 0,
        })
    }

    pub fn begin_singing(&mut self) {
        self.singing = true;
        self.block.clear();
    }

    pub fn hear(&mut self, samples: &[f32]) {
        for &sample in samples {
            self.sounded |= sample != 0.0;
            self.block.push(sample);
            self.singing_frames += u64::from(self.singing);
            if self.block.len() == self.block_frames {
                self.end_block();
            }
        }
    }

    pub fn lose(&mut self, frames: u64) {
        self.lost_frames += frames;
        if self.singing {
            self.singing_frames += frames;
        }
        self.block.clear();
    }

    fn end_block(&mut self) {
        let squares = self
            .block
            .iter()
            .map(|&sample| f64::from(sample) * f64::from(sample))
            .sum::<f64>();
        let power = squares / to_f64(self.block.len());
        if !self.singing {
            self.floor.push(power);
        } else if let Some(floor) = self.floor_of()
            && power >= floor * libm::pow(10.0, OVER_FLOOR_DB / 10.0)
            && !has_hole(&self.block)
        {
            self.pairs.clear();
            self.pairs
                .extend(self.block.iter().flat_map(|&sample| [sample, sample]));
            self.meter.push(&self.pairs);
            self.sung.push(power);
        }
        self.block.clear();
    }

    fn floor_of(&mut self) -> Option<f64> {
        if self.floor_power.is_none() {
            self.floor_power = median(&mut self.floor).map(|power| power.max(DIGITAL_FLOOR_POWER));
        }
        self.floor_power
    }

    pub fn finish(mut self) -> Result<VoiceHeard, BoxedError> {
        if !self.sounded {
            return Err(NOTHING.into());
        }
        let floor = self.floor_of().ok_or(NO_ROOM)?;
        let block_seconds = to_f64(self.block_frames) / self.rate;
        let sung_seconds = to_f64(self.sung.len()) * block_seconds;
        let voice = median(&mut self.sung);
        let loudness_db = if self.sung.is_empty() {
            None
        } else {
            Some(self.meter.finish()?.integrated_loudness_db)
        };
        Ok(VoiceHeard {
            floor_db: power_db(floor),
            loudness_db,
            over_floor_db: voice.map(|power| power_db(power / floor)),
            sung_seconds,
            singing_seconds: frames_to_f64(self.singing_frames) / self.rate,
            lost_seconds: frames_to_f64(self.lost_frames) / self.rate,
        })
    }
}
