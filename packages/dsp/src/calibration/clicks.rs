use super::{
    frames::{to_f64, to_index},
    schedule::{Schedule, click, schedule},
};

pub struct Clicks {
    sample_rate: f64,
    sound: Vec<f32>,
    schedule: Option<Schedule>,
}

impl Clicks {
    #[must_use]
    pub fn new(sample_rate: f64) -> Self {
        Self {
            sample_rate,
            sound: click(sample_rate),
            schedule: None,
        }
    }

    pub fn start(&mut self, now: f64) -> Schedule {
        *self.schedule.insert(schedule(now, self.sample_rate))
    }

    pub fn add(&self, frame: f64, output: &mut [f32]) {
        if let Some(planned) = &self.schedule {
            for click_frame in planned.click_frames {
                self.add_click(frame - click_frame, output);
            }
        }
    }

    fn add_click(&self, first: f64, output: &mut [f32]) {
        let length = to_f64(self.sound.len());
        for (index, sample) in output.iter_mut().enumerate() {
            let at = first + to_f64(index);
            if at >= 0.0 && at < length {
                *sample += self.sound[to_index(at)];
            }
        }
    }
}
