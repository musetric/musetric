use crate::{page_mix::FADE_FRAMES, render::CHANNELS};

pub struct CutFade {
    level: i64,
    rising: bool,
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the level of a fade is at most 256, far below the f64 mantissa"
)]
const fn level_to_f64(level: i64) -> f64 {
    level as f64
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "an output sample is an f32, which a faded sample rounds to"
)]
fn fade_frame(output: &mut [f32], frames: usize, frame: usize, gain: f64) {
    for channel in output.chunks_exact_mut(frames) {
        channel[frame] = (f64::from(channel[frame]) * gain) as f32;
    }
}

impl CutFade {
    #[must_use]
    pub const fn new() -> Self {
        Self {
            level: 0,
            rising: false,
        }
    }

    #[must_use]
    pub const fn silent(&self) -> bool {
        self.level == 0 && !self.rising
    }

    pub const fn rise(&mut self, rising: bool) {
        self.rising = rising;
    }

    pub const fn mute(&mut self) {
        self.level = 0;
        self.rising = false;
    }

    pub fn apply(&mut self, output: &mut [f32]) {
        if self.rising && self.level == FADE_FRAMES {
            return;
        }
        let frames = output.len() / CHANNELS;
        for frame in 0..frames {
            let gain = level_to_f64(self.level) / level_to_f64(FADE_FRAMES);
            fade_frame(output, frames, frame, gain);
            self.level = if self.rising {
                (self.level + 1).min(FADE_FRAMES)
            } else {
                (self.level - 1).max(0)
            };
        }
    }
}

impl Default for CutFade {
    fn default() -> Self {
        Self::new()
    }
}
