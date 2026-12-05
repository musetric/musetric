use crate::{gap::fade, page_mix::FADE_FRAMES};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Seam {
    level: Option<f32>,
    offset: f32,
    left: i64,
}

impl Seam {
    pub const fn break_off(&mut self) {
        self.level = None;
        self.left = 0;
    }

    pub fn cross(&mut self, samples: &mut [f32]) {
        let Some(first) = samples.first() else {
            return;
        };
        if let Some(level) = self.level {
            self.offset = level - first;
            self.left = FADE_FRAMES;
        }
        self.go_on(samples);
    }

    pub fn go_on(&mut self, samples: &mut [f32]) {
        for sample in samples.iter_mut() {
            if self.left > 0 {
                *sample += self.offset * fade(FADE_FRAMES - self.left, FADE_FRAMES);
                self.left -= 1;
            }
            self.level = Some(*sample);
        }
    }
}
