use std::mem;

use super::{
    Arm, Event, Latency, Player, PlayheadLine, Remote, Setting, Transport, range::PlayRange,
    round_trip,
};

impl Player {
    const fn sounding(&self) -> bool {
        self.playing && !self.held.any() && self.mounted
    }

    pub(super) fn cut(&mut self, order: Transport) {
        if self.queue.is_empty() && (!self.sounding() || self.fade.silent()) {
            self.fade.mute();
            self.run(order);
            return;
        }
        self.queue.push_back(order);
        self.fade.rise(false);
    }

    pub(super) fn after(&mut self, order: Transport) {
        if self.queue.is_empty() {
            self.run(order);
            return;
        }
        self.queue.push_back(order);
    }

    pub(super) fn settle(&mut self) {
        if !self.queue.is_empty() && (self.fade.silent() || !self.sounding()) {
            self.flush();
        }
    }

    fn flush(&mut self) {
        self.fade.mute();
        while let Some(order) = self.queue.pop_front() {
            self.run(order);
        }
    }

    fn run(&mut self, order: Transport) {
        match order {
            Transport::Play {
                command,
                revision,
                latency,
                pauses,
            } => {
                self.meet(command, revision);
                if self.mounted && pauses >= self.pauses {
                    self.play(latency);
                }
                self.ack(false);
            }
            Transport::Stop {
                command,
                revision,
                frame,
            } => self.stop(command, revision, frame),
            Transport::Remote(remote) => self.obey(remote),
            Transport::SetFrozen { command, frozen } => {
                self.command = command;
                self.held.frozen = frozen;
                self.renderer.reset();
                self.ack(false);
            }
            Transport::Seek {
                command,
                revision,
                frame,
            } => self.seek(command, revision, frame),
            Transport::SetRange { command, range } => self.set_range(command, range),
            Transport::StartRecording {
                take,
                revision,
                latency,
                frame,
                pass,
                played,
            } => {
                self.revision = self.revision.max(revision);
                self.apply_latency(latency);
                self.renderer.settle_tempo();
                if self.held.any() {
                    self.follow_recording(false);
                }
                let placement = self.placement();
                let arm = Arm {
                    take,
                    frame,
                    pass,
                    played,
                };
                self.recording.start(arm, &placement, &mut self.outbox);
            }
            Transport::FlushRecording => {
                let latency = if self.sounding() {
                    self.input_latency.floor()
                } else {
                    round_trip(self.input_latency, self.output_latency)
                };
                self.recording.flush_after_drain(latency, &mut self.outbox);
            }
            Transport::Set(setting) => self.set(setting),
        }
    }

    fn set(&mut self, setting: Setting) {
        let heard = self.sounding() && !self.fade.silent();
        let renderer = &mut self.renderer;
        match setting {
            Setting::Tempo(tempo) => renderer.set_tempo(tempo),
            Setting::Transpose(semitones) => renderer.set_transpose(semitones),
            Setting::Voice { octave, shifted } => {
                renderer.set_voice(octave, shifted);
                renderer.refill();
            }
            Setting::Volumes(volumes) => {
                renderer.turn_volumes(volumes);
                renderer.refill();
            }
            Setting::RecordingVolume(volume) => renderer.turn_recording_volume(volume),
            Setting::Limiter { enabled } => self.limiter.enable(enabled),
        }
        if !heard {
            self.renderer.settle_volumes();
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

    const fn meet(&mut self, command: f64, revision: f64) {
        self.command = command;
        self.revision = self.revision.max(revision);
    }

    fn play(&mut self, latency: Latency) {
        self.apply_latency(latency);
        self.roll_from_rest();
        self.own_place = false;
        self.waiting = None;
    }

    fn roll_from_rest(&mut self) {
        self.metronome.seek(self.timeline.frame());
        self.renderer.settle_volumes();
        self.playing = true;
    }

    fn stop(&mut self, command: f64, revision: f64, asked: f64) {
        self.meet(command, revision);
        self.waiting = None;
        let frame = if mem::take(&mut self.own_place) {
            self.timeline.frame()
        } else {
            asked
        };
        self.halt(frame);
        self.ack(false);
        self.request_window(self.timeline.frame(), true);
    }

    fn halt(&mut self, asked: f64) {
        let frame = if self.playing && self.held.lost && self.recording.active() {
            self.timeline.frame()
        } else {
            asked
        };
        let sound_end = if self.playing && !self.held.any() {
            let started = self.glide.start(
                self.heard(),
                self.timeline.sound_end(self.range.as_ref()),
                self.last_output_frame,
            );
            started.map(|line: PlayheadLine| {
                self.publish_now(line);
                line.rest()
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
    }

    fn obey(&mut self, order: Remote) {
        match order {
            Remote::Toggle if self.playing || self.waiting.is_some() => self.pause_remotely(),
            Remote::Pause => self.pause_remotely(),
            Remote::Toggle | Remote::Play => self.play_remotely(),
            Remote::Seek { frame } => {
                self.revision += 1.0;
                let song = frame.min(self.frame_count - 1.0).max(0.0);
                let place = self.range.map_or(song, |bounds| bounds.clamp(song));
                self.jump(place);
            }
        }
        self.own_place = true;
        self.ack(false);
        self.request_window(self.timeline.frame(), true);
    }

    pub(super) fn end_waiting(&mut self) {
        if !self.recording.drains()
            && let Some(order) = self.waiting.take()
        {
            self.obey(order);
        }
    }

    fn pause_remotely(&mut self) {
        self.pauses += 1.0;
        self.waiting = None;
        if self.playing {
            self.halt(self.timeline.frame());
        }
    }

    fn play_remotely(&mut self) {
        if !self.mounted || self.playing {
            return;
        }
        if self.recording.drains() {
            self.waiting = Some(Remote::Play);
            return;
        }
        if let Some(once) = self.range.filter(|bounds| !bounds.cycle) {
            self.lay_range(Some(once.cycled()));
        }
        if self.recording.active() {
            let placement = self.placement();
            let frame = self.timeline.frame();
            self.recording.go_on(frame, &placement, &mut self.outbox);
        }
        self.roll_from_rest();
    }

    fn seek(&mut self, command: f64, revision: f64, frame: f64) {
        self.meet(command, revision);
        self.own_place = false;
        self.jump(frame);
        self.request_window(frame, true);
        self.ack(false);
    }

    fn jump(&mut self, frame: f64) {
        self.glide.seek(frame, self.revision);
        self.timeline.begin(frame);
        if self.recording.active() {
            let placement = self.placement();
            self.recording.seek(frame, &placement, &mut self.outbox);
        }
        self.renderer.reset();
        self.metronome.seek(frame);
        self.metronome.clear();
        if !self.glide.active() {
            self.publish_held();
        }
    }

    fn set_range(&mut self, command: f64, range: Option<PlayRange>) {
        self.lay_range(range);
        self.request_window(self.timeline.frame(), true);
        self.command = command;
        self.ack(false);
    }

    fn lay_range(&mut self, range: Option<PlayRange>) {
        self.glide.clear();
        self.range = range;
        self.renderer
            .set_range(range.as_ref().map(PlayRange::rendered));
        self.renderer.refill();
    }

    pub(super) fn end_playback(&mut self, frame: f64) {
        self.glide.clear();
        self.timeline.begin(frame);
        self.playing = false;
        self.fade.mute();
        self.renderer.reset();
        self.metronome.seek(frame);
        self.metronome.clear();
        self.publish_held();
        self.ack(true);
        self.revision += 1.0;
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
        self.own_place = false;
        self.waiting = None;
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
        self.waiting = None;
        self.renderer.reset();
        self.publish_held();
        self.ack(false);
    }
}
