use super::{Command, Event, Latency, Player, PlayheadLine, TakeState, range::PlayRange};

impl Player {
    const fn sounding(&self) -> bool {
        self.playing && !self.held && self.mounted
    }

    pub(super) fn cut(&mut self, command: Command) {
        if self.queue.is_empty() && (!self.sounding() || self.fade.silent()) {
            self.fade.mute();
            self.run(command);
            return;
        }
        self.queue.push_back(command);
        self.fade.rise(false);
    }

    pub(super) fn after(&mut self, command: Command) {
        if self.queue.is_empty() {
            self.run(command);
            return;
        }
        self.queue.push_back(command);
    }

    pub(super) fn settle(&mut self) {
        if !self.queue.is_empty() && (self.fade.silent() || !self.sounding()) {
            self.flush();
        }
    }

    fn flush(&mut self) {
        self.fade.mute();
        while let Some(command) = self.queue.pop_front() {
            self.run(command);
        }
    }

    fn run(&mut self, command: Command) {
        match command {
            Command::Play {
                command,
                revision,
                latency,
            } => self.play(command, revision, latency),
            Command::Stop {
                command,
                revision,
                frame,
            } => self.stop(command, revision, frame),
            Command::Hold { command, held } => {
                self.command = command;
                self.held = held;
                self.renderer.reset();
                self.ack(false);
            }
            Command::Seek {
                command,
                revision,
                frame,
            } => self.seek(command, revision, frame),
            Command::SetRange { command, range } => self.set_range(command, range),
            Command::StartTake { revision, latency } => {
                self.revision = revision;
                self.apply_latency(latency);
                self.take = TakeState {
                    active: true,
                    draining: false,
                };
                self.outbox.push(Event::TakeStart(self.view()));
            }
            Command::SetLatency(_)
            | Command::SetOutputOffset(_)
            | Command::Mount { .. }
            | Command::Unmount => {}
        }
    }

    pub(super) fn apply_latency(&mut self, latency: Latency) {
        self.input_latency = latency.input.max(0.0);
        self.output_latency = (latency.total.max(0.0) - self.input_latency).max(0.0);
        self.timeline.set_output_latency(self.output_latency);
        if self.playing {
            self.timeline.refresh(self.range.as_ref());
        }
    }

    fn take_reset(&mut self) {
        self.outbox.push(Event::TakeReset(self.view()));
    }

    fn play(&mut self, command: f64, revision: f64, latency: Latency) {
        self.command = command;
        self.revision = revision;
        if !self.mounted {
            self.ack(false);
            return;
        }
        self.apply_latency(latency);
        self.metronome.seek(self.timeline.frame());
        self.playing = true;
        self.take_reset();
        self.ack(false);
    }

    fn stop(&mut self, command: f64, revision: f64, frame: f64) {
        self.command = command;
        self.revision = revision;
        let sound_end = if self.playing && !self.held {
            let started = self.glide.start(
                self.heard(),
                self.timeline.render_frame(),
                self.last_output_frame,
            );
            started.map(|line: PlayheadLine| {
                self.publish_now(line);
                line.end_frame
            })
        } else {
            None
        };
        self.playing = false;
        if let Some(end) = sound_end {
            self.timeline.begin(end);
        } else if !self.glide.active() {
            self.timeline.begin(frame);
            self.publish_held();
        }
        self.metronome.clear();
        self.ack(false);
        self.request_window(self.timeline.frame(), true);
    }

    fn seek(&mut self, command: f64, revision: f64, frame: f64) {
        self.command = command;
        self.revision = revision;
        self.glide.seek(frame, revision);
        self.timeline.begin(frame);
        self.outbox.push(Event::TakeSeek {
            frame,
            view: self.view(),
        });
        if self.take.draining {
            self.take = TakeState::default();
        }
        self.renderer.reset();
        self.metronome.seek(frame);
        self.metronome.clear();
        if !self.glide.active() {
            self.publish_held();
        }
        self.request_window(frame, true);
        self.ack(false);
    }

    fn set_range(&mut self, command: f64, range: Option<PlayRange>) {
        self.glide.clear();
        self.range = range;
        self.renderer
            .set_range(range.as_ref().map(PlayRange::rendered));
        self.renderer.refill();
        self.request_window(self.timeline.frame(), true);
        self.command = command;
        self.ack(false);
    }

    pub(super) fn finish(&mut self, frame: f64) {
        self.glide.clear();
        self.timeline.begin(frame);
        self.playing = false;
        self.fade.mute();
        self.take_reset();
        self.renderer.reset();
        self.metronome.seek(frame);
        self.metronome.clear();
        self.publish_held();
        self.ack(true);
    }

    pub(super) fn mount(&mut self, frame_count: f64) {
        self.flush();
        self.glide.clear();
        self.frame_count = frame_count;
        self.mounted = true;
        self.window = None;
        self.renderer.refill();
        self.timeline.begin(0.0);
        self.playing = false;
        self.take_reset();
        self.publish_held();
        self.ack(false);
        self.request_window(0.0, true);
        self.outbox.push(Event::Mounted);
    }

    pub(super) fn unmount(&mut self) {
        self.flush();
        self.glide.clear();
        self.frame_count = 0.0;
        self.mounted = false;
        self.window = None;
        self.timeline.begin(0.0);
        self.playing = false;
        self.take_reset();
        self.renderer.reset();
        self.publish_held();
        self.ack(false);
    }
}
