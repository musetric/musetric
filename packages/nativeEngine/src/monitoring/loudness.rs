use musetric_dsp::loudness::LoudnessMeter;

use crate::output::SAMPLE_RATE;

const BLOCK_FRAMES: u32 = 4_800;
const QUIET_SQUARE: f64 = 1.0e-5;
const NOTHING: &str = "the microphone gave no voice to measure";

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct VoiceLoudness {
    pub loudness_db: f64,
    pub true_peak_db: f64,
    pub sung_seconds: f64,
    pub heard_seconds: f64,
    pub lost_frames: u64,
}

pub struct Listening {
    meter: LoudnessMeter,
    pairs: Vec<f32>,
    squares: f64,
    block_frames: u32,
    sung_blocks: u32,
    heard_frames: u64,
    lost_frames: u64,
}

impl Listening {
    pub fn new() -> Result<Self, String> {
        let meter = LoudnessMeter::create(SAMPLE_RATE).map_err(|error| error.to_string())?;
        Ok(Self {
            meter,
            pairs: Vec::new(),
            squares: 0.0,
            block_frames: 0,
            sung_blocks: 0,
            heard_frames: 0,
            lost_frames: 0,
        })
    }

    pub fn hear(&mut self, samples: &[f32]) {
        self.pairs.clear();
        for &sample in samples {
            self.pairs.extend([sample, sample]);
            let wide = f64::from(sample);
            self.squares += wide * wide;
            self.block_frames += 1;
            if self.block_frames == BLOCK_FRAMES {
                let sung = self.squares / f64::from(BLOCK_FRAMES) >= QUIET_SQUARE;
                self.sung_blocks += u32::from(sung);
                self.squares = 0.0;
                self.block_frames = 0;
            }
        }
        self.meter.push(&self.pairs);
        self.heard_frames += samples.len() as u64;
    }

    pub const fn lose(&mut self, frames: u64) {
        self.lost_frames += frames;
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a phrase lasts seconds, far below 2^52 frames"
    )]
    pub fn finish(self) -> Result<VoiceLoudness, String> {
        if self.heard_frames == 0 {
            return Err(NOTHING.to_owned());
        }
        let loudness = self
            .meter
            .finish()
            .map_err(|error| format!("{NOTHING}: {error}"))?;
        let rate = f64::from(SAMPLE_RATE);
        Ok(VoiceLoudness {
            loudness_db: loudness.integrated_loudness_db,
            true_peak_db: loudness.true_peak_db,
            sung_seconds: f64::from(self.sung_blocks) * f64::from(BLOCK_FRAMES) / rate,
            heard_seconds: self.heard_frames as f64 / rate,
            lost_frames: self.lost_frames,
        })
    }
}
