use musetric_dsp::{gap::fade, page_mix::FADE_FRAMES};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(super) struct Seam {
    level: Option<f32>,
    offset: f32,
    age: i64,
}

impl Seam {
    pub(super) const fn break_off(&mut self) {
        self.level = None;
    }

    pub(super) fn cross(&mut self, samples: &mut [f32]) {
        let Some(first) = samples.first() else {
            return;
        };
        self.offset = self.level.map_or(0.0, |level| level - first);
        self.age = 0;
        self.go_on(samples);
    }

    pub(super) fn go_on(&mut self, samples: &mut [f32]) {
        for sample in samples.iter_mut() {
            if self.age < FADE_FRAMES {
                *sample += self.offset * fade(self.age, FADE_FRAMES);
                self.age += 1;
            }
            self.level = Some(*sample);
        }
    }
}
