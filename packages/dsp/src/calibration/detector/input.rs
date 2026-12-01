use super::{Detector, Event, FADED_RATIO, Run, Verdict, to_f64, to_offset, to_sample, verdict};

enum Step {
    Next,
    Finish,
}

impl Run {
    pub(super) fn close_up_to(&mut self, count: usize, events: &mut Vec<Event>) {
        while self.closed_count < count {
            events.push(Event::Closed {
                click_index: self.closed_count,
                peak: self.windows[self.closed_count].peak(),
            });
            self.closed_count += 1;
        }
    }

    fn advance_click_index(&mut self, frame: f64, events: &mut Vec<Event>) {
        while self.click_index < self.click_frames.len() {
            if frame < self.search_end(self.click_index) {
                return;
            }
            self.click_index += 1;
            self.close_up_to(self.click_index, events);
        }
    }

    fn send_level(&mut self, frame: f64, value: f64, events: &mut Vec<Event>) {
        self.level_peak = self.level_peak.max(value);
        self.level_frames += 1.0;
        if self.level_frames < self.level_period {
            return;
        }
        let started = self
            .windows
            .first()
            .is_some_and(|window| frame >= window.click_frame);
        events.push(Event::Level {
            click_index: started.then_some(self.click_index),
            level: self.level_peak,
            quiet: self.quiet.value,
        });
        self.level_frames = 0.0;
        self.level_peak = 0.0;
    }

    fn take(&mut self, frame: f64, sample: f32, events: &mut Vec<Event>) -> Step {
        let value = self.band_pass.filter(f64::from(sample)).abs();
        self.quiet.add(value);
        self.send_level(frame, value, events);
        self.advance_click_index(frame, events);
        let end_frame = self.end_frame;
        let Some(click) = self.windows.get_mut(self.click_index) else {
            return Step::Finish;
        };
        if frame < click.click_frame {
            return Step::Next;
        }
        if frame >= end_frame {
            return Step::Finish;
        }
        let offset = to_offset(frame - click.click_frame);
        if let Some(level) = click.levels.get_mut(offset) {
            *level = to_sample(value);
        }
        click.level_sum += value;
        click.block_peak_value = click.block_peak_value.max(value);
        if value > click.peak_value {
            click.peak_offset = offset;
            click.peak_value = value;
        }
        Step::Next
    }

    fn listen(&mut self, filled: f64, events: &mut Vec<Event>) {
        let fade_limit = self.fade_limit;
        let click_index = self.click_index;
        let Some(click) = self.windows.get_mut(click_index) else {
            return;
        };
        let block_peak_value = click.block_peak_value;
        click.block_peak_value = 0.0;
        if click.heard || click.judged_peak_offset == Some(click.peak_offset) {
            return;
        }
        let faded = block_peak_value <= click.peak_value * FADED_RATIO
            || filled - to_f64(click.peak_offset) >= fade_limit;
        if !faded {
            return;
        }
        click.judged_peak_offset = Some(click.peak_offset);
        let Some(peak) = click.heard_peak(filled) else {
            return;
        };
        if verdict(&peak) == Verdict::Missed {
            return;
        }
        click.heard = true;
        events.push(Event::Heard { click_index, peak });
    }
}

impl Detector {
    pub(super) fn process_input(&mut self, frame: f64, samples: &[f32]) {
        let Self { run, events, .. } = self;
        let Some(running) = run.as_mut() else {
            return;
        };
        let mut at = frame;
        for sample in samples {
            if matches!(running.take(at, *sample, events), Step::Finish) {
                self.finish();
                return;
            }
            at += 1.0;
        }
        let last_frame = frame + to_f64(samples.len()) - 1.0;
        let click_frame = running
            .windows
            .get(running.click_index)
            .map(|click| click.click_frame);
        if click_frame.is_some_and(|first| last_frame >= first) {
            let filled = last_frame - click_frame.unwrap_or(last_frame) + 1.0;
            running.listen(filled, events);
        }
        if frame + to_f64(samples.len()) >= running.end_frame {
            self.finish();
        }
    }
}
