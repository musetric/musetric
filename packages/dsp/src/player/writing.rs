use super::{
    event::Outbox,
    played::PlayedSong,
    recording::{Arm, Input, Placement, Recording},
};
use crate::render::CHANNELS;

#[derive(Clone, Copy)]
pub(super) struct Hearing {
    pub(super) at: f64,
    pub(super) frames: usize,
}

fn lanes_of<'song>(
    song: &'song mut PlayedSong,
    from: f64,
    input: Option<Input<'_>>,
) -> Option<[Input<'song>; 2]> {
    let given = input?;
    let frames = given.frames();
    if given.is_missing() {
        return Some([Input::missing(frames), Input::missing(frames)]);
    }
    let [left, right] = song.read(from, frames);
    Some([Input::mono(left), Input::mono(right)])
}

pub(super) struct Writing {
    take: Recording,
    played: [Recording; 2],
    beside: [Outbox; 2],
    song: PlayedSong,
    round_trip: f64,
}

impl Writing {
    pub(super) fn new(sample_rate: u32) -> Self {
        Self {
            take: Recording::new(sample_rate),
            played: [
                Recording::played(sample_rate),
                Recording::played(sample_rate),
            ],
            beside: [Outbox::new(), Outbox::new()],
            song: PlayedSong::new(),
            round_trip: 0.0,
        }
    }

    pub(super) const fn active(&self) -> bool {
        self.take.active()
    }

    pub(super) const fn drains(&self) -> bool {
        self.take.drains()
    }

    pub(super) const fn rolls(&self) -> bool {
        self.take.rolls()
    }

    pub(super) fn keep_played(&mut self, at: f64, planar: &[f32]) {
        self.song.keep(at, planar);
    }

    pub(super) fn keep_silence(&mut self, at: f64, frames: usize) {
        self.song.keep_silence(at, frames);
    }

    pub(super) fn turn_volume(&mut self, at: f64, gain: f32) {
        self.song.turn_volume(at, gain);
    }

    pub(super) fn played_beside(&mut self, at: f64, frames: usize) -> [&[f32]; CHANNELS] {
        self.song.read(at - self.round_trip, frames)
    }

    fn beside(&mut self, outbox: &mut Outbox, write: impl Fn(&mut Recording, &mut Outbox)) {
        if self.played[0].active() {
            for (lane, beside) in self.played.iter_mut().zip(&mut self.beside) {
                write(lane, beside);
            }
        }
        self.pair(outbox);
    }

    pub(super) fn follow(&mut self, rolls: bool, latency: f64) {
        self.round_trip = latency;
        for lane in &mut self.played {
            lane.follow(rolls, latency);
        }
        self.take.follow(rolls, latency);
    }

    pub(super) fn tap(&mut self, input_latency: f64) {
        self.take.tap(input_latency);
    }

    pub(super) fn stop_at_loss(&mut self, unheard: f64) {
        let left = self.round_trip - unheard;
        for lane in &mut self.played {
            lane.stop_after(left);
        }
        self.take.stop_after(left);
    }

    pub(super) fn hear(&mut self, hearing: Hearing, input: Option<Input<'_>>, outbox: &mut Outbox) {
        if self.played[0].active() {
            let lanes = lanes_of(&mut self.song, hearing.at - self.round_trip, input);
            let beside = self.played.iter_mut().zip(&mut self.beside);
            for (index, (lane, kept)) in beside.enumerate() {
                lane.hear(hearing.frames, lanes.map(|given| given[index]), kept);
            }
            self.pair(outbox);
        }
        self.take.hear(hearing.frames, input, outbox);
    }

    fn pair(&mut self, outbox: &mut Outbox) {
        let [left, right] = &mut self.beside;
        for ((place, left_samples), (_, right_samples)) in left.chunks().zip(right.chunks()) {
            outbox.push_played(place, left_samples, right_samples);
        }
        left.clear();
        right.clear();
    }

    pub(super) fn start(&mut self, arm: Arm, placement: &Placement, outbox: &mut Outbox) {
        for (lane, beside) in self.played.iter_mut().zip(&mut self.beside) {
            if arm.played {
                lane.start(arm, placement, beside);
            } else if lane.active() {
                lane.close(beside);
            }
        }
        self.pair(outbox);
        self.take.start(arm, placement, outbox);
    }

    pub(super) fn close(&mut self, outbox: &mut Outbox) -> usize {
        self.beside(outbox, |lane, beside| {
            lane.close(beside);
        });
        self.take.close(outbox)
    }

    pub(super) fn flush_after_drain(&mut self, latency: f64, outbox: &mut Outbox) {
        self.beside(outbox, |lane, beside| {
            lane.flush_after_drain(latency, beside);
        });
        self.take.flush_after_drain(latency, outbox);
    }

    pub(super) fn seek(&mut self, frame: f64, placement: &Placement, outbox: &mut Outbox) {
        self.beside(outbox, |lane, beside| lane.seek(frame, placement, beside));
        self.take.seek(frame, placement, outbox);
    }

    pub(super) fn resume(&mut self, frame: f64, placement: &Placement) {
        for lane in &mut self.played {
            lane.resume(frame, placement);
        }
        self.take.resume(frame, placement);
    }

    pub(super) fn move_run(&mut self, run: f64, shift: f64) {
        for lane in &mut self.played {
            lane.move_run(run, shift);
        }
        self.take.move_run(run, shift);
    }

    pub(super) fn go_on(&mut self, frame: f64, placement: &Placement, outbox: &mut Outbox) {
        self.beside(outbox, |lane, beside| lane.go_on(frame, placement, beside));
        self.take.go_on(frame, placement, outbox);
    }
}
