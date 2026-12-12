use std::{
    sync::{Arc, Mutex, Weak, mpsc::Sender},
    time::Instant,
};

use musetric_dsp::player::{
    self, Command, PlayheadLine, Transport,
    words::{self, Place},
};

use crate::{
    Refused,
    output::SAMPLE_RATE,
    pages::Data,
    take::{Cut, TakeOrder},
};

const DRIFT_SECONDS: f64 = 0.2;
const SPEED_STEP: f64 = 0.02;

#[derive(Clone)]
pub struct Remote {
    data: Weak<Mutex<Data>>,
    takes: Sender<TakeOrder>,
}

impl Remote {
    pub(crate) fn new(data: &Arc<Mutex<Data>>, takes: Sender<TakeOrder>) -> Self {
        Self {
            data: Arc::downgrade(data),
            takes,
        }
    }

    fn order(&self, order: player::Remote) -> Result<(), Refused> {
        let held = self.data.upgrade().ok_or(Refused::Closed)?;
        let mut data = held.lock().map_err(|_| Refused::Closed)?;
        data.control
            .apply(Command::Transport(Transport::Remote(order)))
    }

    pub fn play(&self) -> Result<(), Refused> {
        self.order(player::Remote::Play)
    }

    pub fn pause(&self) -> Result<(), Refused> {
        self.order(player::Remote::Pause)
    }

    pub fn pause_for_the_system(&self) {
        match self.pause() {
            Ok(()) | Err(Refused::Unmounted | Refused::Closed) => (),
            Err(refused) => log::error!("the song did not stop for the system: {refused}"),
        }
    }

    pub fn lose_output(&self) -> Result<(), Refused> {
        self.pause()?;
        self.takes
            .send(TakeOrder::Cut(Cut::Output, None))
            .map_err(|_| Refused::Closed)
    }

    pub fn toggle(&self) -> Result<(), Refused> {
        self.order(player::Remote::Toggle)
    }

    pub fn seek(&self, seconds: f64) -> Result<(), Refused> {
        if !seconds.is_finite() {
            return Err(Refused::Unknown);
        }
        self.order(player::Remote::Seek {
            frame: (seconds * f64::from(SAMPLE_RATE)).round(),
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct NowPlaying {
    pub playing: bool,
    pub seconds: f64,
    pub speed: f64,
    pub duration: f64,
}

pub trait Card: Send + Sync {
    fn show(&self, now: &NowPlaying);
    fn clear(&self);
}

fn seconds_of(frames: f64) -> f64 {
    frames / f64::from(SAMPLE_RATE)
}

#[derive(Clone, Copy)]
struct Shown {
    now: NowPlaying,
    at: Instant,
}

impl Shown {
    fn holds(&self, now: &NowPlaying, at: Instant) -> bool {
        let passed = if self.now.playing {
            at.duration_since(self.at).as_secs_f64() * self.now.speed
        } else {
            0.0
        };
        self.now.playing == now.playing
            && (self.now.duration - now.duration).abs() <= f64::EPSILON
            && (self.now.speed - now.speed).abs() <= SPEED_STEP
            && (self.now.seconds + passed - now.seconds).abs() <= DRIFT_SECONDS
    }
}

pub(crate) struct Heard<'events> {
    pub(crate) events: &'events [f64],
    pub(crate) song: Option<f64>,
    pub(crate) output_frame: Option<f64>,
}

pub(crate) struct Follower {
    card: Arc<dyn Card>,
    now: NowPlaying,
    line: Option<PlayheadLine>,
    shown: Option<Shown>,
}

impl Follower {
    pub(crate) fn new(card: Arc<dyn Card>) -> Self {
        Self {
            card,
            now: NowPlaying::default(),
            line: None,
            shown: None,
        }
    }

    pub(crate) fn follow(&mut self, heard: &Heard<'_>) {
        let Some(frames) = heard.song else {
            self.clear();
            return;
        };
        let mut left = heard.events;
        while let Some(length) = words::event_length(left) {
            let (event, rest) = left.split_at(length);
            if let Some(place) = words::place(event) {
                self.take(place);
            }
            left = rest;
        }
        if let (Some(line), Some(output_frame)) = (self.line, heard.output_frame) {
            self.now.seconds = seconds_of(line.heard_at(output_frame));
        }
        self.now.duration = seconds_of(frames);
        self.show(Instant::now());
    }

    pub(crate) fn stop(&mut self) {
        self.now.playing = false;
        self.show(Instant::now());
    }

    fn take(&mut self, place: Place) {
        match place {
            Place::Mounted => self.clear(),
            Place::Told { playing, frame } => {
                self.now.playing = playing;
                self.now.seconds = seconds_of(frame);
                self.line = None;
            }
            Place::Heard(line) => {
                self.now.speed = line.rate;
                self.now.seconds = seconds_of(line.frame);
                self.line = Some(line);
            }
        }
    }

    fn show(&mut self, at: Instant) {
        let told = self
            .shown
            .map_or(!self.now.playing, |shown| shown.holds(&self.now, at));
        if told {
            return;
        }
        self.shown = Some(Shown { now: self.now, at });
        self.card.show(&self.now);
    }

    fn clear(&mut self) {
        self.now = NowPlaying::default();
        self.line = None;
        if self.shown.take().is_some() {
            self.card.clear();
        }
    }
}

impl Drop for Follower {
    fn drop(&mut self) {
        self.clear();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use musetric_dsp::player::{Ack, Event, Loop, Motion, PlayheadLine, Shape, words};

    use super::{Card, Follower, Heard, NowPlaying};

    #[derive(Default)]
    struct Seen(Mutex<Vec<Option<NowPlaying>>>);

    impl Card for Seen {
        fn show(&self, now: &NowPlaying) {
            self.0.lock().expect("the card is free").push(Some(*now));
        }

        fn clear(&self) {
            self.0.lock().expect("the card is free").push(None);
        }
    }

    fn told(playing: bool, frame: f64) -> Event {
        Event::Ack(Ack {
            command: 1.0,
            playing,
            motion: Motion::Rolling,
            frame,
            revision: 1.0,
            ended: false,
            glide: false,
            pauses: 0.0,
        })
    }

    fn heard(frame: f64, rate: f64) -> PlayheadLine {
        PlayheadLine {
            shape: Shape::Heard,
            output_frame: 96_000.0,
            start_output_frame: 96_000.0,
            rate,
            end_frame: 480_000.0,
            ..PlayheadLine::held(frame, 1.0)
        }
    }

    const fn line_told(line: PlayheadLine) -> Event {
        Event::Playhead { line, command: 1.0 }
    }

    fn last_shown(events: &[Event], output_frame: f64) -> Option<NowPlaying> {
        let seen = Arc::new(Seen::default());
        let mut follower = Follower::new(Arc::clone(&seen) as Arc<dyn Card>);
        let mut sent = Vec::new();
        for event in events {
            words::event(&mut sent, event, &[]);
        }
        follower.follow(&Heard {
            events: &sent,
            song: Some(480_000.0),
            output_frame: Some(output_frame),
        });
        let shown = seen.0.lock().expect("the card is free");
        shown.last().copied().flatten()
    }

    #[test]
    fn shows_the_place_the_output_has_come_to() {
        let half = line_told(heard(48_000.0, 0.5));
        let played = last_shown(&[told(true, 48_000.0), half], 144_000.0);
        assert_eq!(
            played,
            Some(NowPlaying {
                playing: true,
                seconds: 1.5,
                speed: 0.5,
                duration: 10.0,
            })
        );
    }

    #[test]
    fn shows_the_start_until_it_is_heard() {
        let line = line_told(heard(48_000.0, 1.0));
        let waiting = last_shown(&[told(true, 48_000.0), line], 86_400.0);
        assert_eq!(waiting.map(|now| now.seconds), Some(1.0));
    }

    #[test]
    fn shows_a_place_within_the_loop_and_the_song() {
        let circle = PlayheadLine {
            loop_span: Some(Loop {
                from: 24_000.0,
                to: 72_000.0,
            }),
            ..heard(48_000.0, 1.0)
        };
        let turned = last_shown(&[told(true, 48_000.0), line_told(circle)], 132_000.0);
        assert_eq!(turned.map(|now| now.seconds), Some(0.75));
        let late = line_told(heard(456_000.0, 1.0));
        let ended = last_shown(&[told(true, 456_000.0), late], 192_000.0);
        assert_eq!(ended.map(|now| now.seconds), Some(10.0));
    }
}
