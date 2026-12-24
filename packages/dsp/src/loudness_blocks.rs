use ebur128::{EbuR128, Mode};

use crate::{BoxedError, CHANNELS, holes::hole_frames};

pub const BLOCK_SECONDS: f64 = 0.1;
const BLOCK_MILLISECONDS: u32 = 100;
const BLOCKS_IN_SECOND: usize = 10;
const SILENT_LUFS: f64 = -120.0;

#[expect(
    clippy::cast_precision_loss,
    reason = "a block holds a tenth of a second of frames"
)]
fn whole_over_sounding_db(frames: usize, sounding: usize) -> f64 {
    10.0 * libm::log10(frames as f64 / sounding as f64)
}

pub struct LoudnessBlocks {
    state: EbuR128,
    sample_rate: usize,
    frames: Vec<f32>,
    blocks: Vec<f64>,
    failure: Option<ebur128::Error>,
}

impl LoudnessBlocks {
    pub fn create(sample_rate: u32) -> Result<Self, BoxedError> {
        let channels = u32::try_from(CHANNELS)?;
        Ok(Self {
            state: EbuR128::new(channels, sample_rate, Mode::M)?,
            sample_rate: usize::try_from(sample_rate)?,
            frames: Vec::new(),
            blocks: Vec::new(),
            failure: None,
        })
    }

    pub fn push(&mut self, chunk: &[f32]) {
        let mut rest = chunk;
        while self.failure.is_none() && !rest.is_empty() {
            let wanted = self.next_block_frames() * CHANNELS - self.frames.len();
            let (taken, left) = rest.split_at(wanted.min(rest.len()));
            self.frames.extend_from_slice(taken);
            rest = left;
            if taken.len() == wanted {
                match self.measure() {
                    Ok(loudness) => self.blocks.push(loudness),
                    Err(failure) => self.failure = Some(failure),
                }
                self.frames.clear();
            }
        }
    }

    #[must_use]
    pub fn measured(&self) -> &[f64] {
        &self.blocks
    }

    pub fn finish(self) -> Result<Vec<f64>, BoxedError> {
        match self.failure {
            Some(failure) => Err(failure.into()),
            None => Ok(self.blocks),
        }
    }

    fn next_block_frames(&self) -> usize {
        let start = self.blocks.len() * self.sample_rate / BLOCKS_IN_SECOND;
        let end = (self.blocks.len() + 1) * self.sample_rate / BLOCKS_IN_SECOND;
        end - start
    }

    fn measure(&mut self) -> Result<f64, ebur128::Error> {
        self.state.add_frames_f32(&self.frames)?;
        let loudness = self.state.loudness_window(BLOCK_MILLISECONDS)?;
        let frames = self.frames.len() / CHANNELS;
        let sounding = frames - hole_frames(&self.frames, CHANNELS);
        if sounding == 0 {
            return Ok(SILENT_LUFS);
        }
        Ok((loudness + whole_over_sounding_db(frames, sounding)).max(SILENT_LUFS))
    }
}
