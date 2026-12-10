use crate::page_mix::FADE_FRAMES;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gap {
    pub frames: i64,
    pub before: f32,
    pub after: f32,
}

impl Gap {
    #[must_use]
    pub fn sample(&self, frame: i64) -> f32 {
        let reach = self.frames.min(FADE_FRAMES);
        self.before * fade(frame, reach) + self.after * fade(self.frames - 1 - frame, reach)
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a fade lasts a few hundred frames"
)]
#[must_use]
pub fn silent_frames(frames: f64) -> f64 {
    (frames - 2.0 * FADE_FRAMES as f64).max(0.0)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a fade lasts a few hundred frames"
)]
#[must_use]
pub fn fade(frame: i64, reach: i64) -> f32 {
    if frame >= reach {
        return 0.0;
    }
    let left = 1.0 - (frame + 1) as f32 / (reach + 1) as f32;
    left * left * (3.0 - 2.0 * left)
}
