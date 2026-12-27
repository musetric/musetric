use std::{
    mem,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
        mpsc::Receiver,
    },
};

use musetric_dsp::{
    calibration::{Beats, CLICK_COUNT, Clicks, HeardClick, Round, RoundStart, Session, seconds},
    microphone::MicrophoneCurve,
    render::{CHANNELS, QUANTUM},
};
use rtrb::{Consumer, Producer, RingBuffer};

pub use musetric_dsp::calibration::{Notice, Outcome, Peak, Verdict};

use crate::{
    capture::Read,
    messenger::{AUDIO_THREAD_FAILED, Clock, Page},
    output::SAMPLE_RATE,
    pages::Data,
    tap::{InputTap, Tapping},
    voice_level::{VoiceListening, VoiceOrder, answer_unasked},
};

const HEARD_QUANTA: usize = 512;
const LOST: &str = "the engine lost a part of the input";
const MOVED: &str = "the microphone hears farther behind the song than when the calibration began";
const LEVEL_QUANTA: usize = 8;
const POISONED: &str = "the native engine's state is poisoned";
const RATE: f64 = SAMPLE_RATE as f64;

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

#[expect(
    clippy::cast_precision_loss,
    reason = "a level is of 1024 frames, far below the f64 mantissa"
)]
const LEVEL_FRAMES: f64 = (LEVEL_QUANTA * QUANTUM) as f64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plan {
    pub click_count: usize,
    pub seconds: f64,
}

impl Plan {
    pub(crate) const KNOWN: Self = Self {
        click_count: CLICK_COUNT,
        seconds: seconds(),
    };
}

type Samples = [f32; QUANTUM];

pub(crate) type Sounded = [Samples; CHANNELS];

pub(crate) struct Heard {
    at: f64,
    latency_frames: Option<f64>,
    samples: Option<Samples>,
    played: Option<Sounded>,
}

pub(crate) enum Sounds {
    Clicks(Clicks),
    Round { round: Round, gap: Arc<AtomicU64> },
}

pub(crate) struct Listening {
    sounds: Option<Sounds>,
    started: bool,
    heard: Producer<Heard>,
    sound: Samples,
    tapping: Option<Tapping>,
    played: Option<Sounded>,
}

impl Listening {
    pub(crate) fn new(
        sounds: Option<Sounds>,
        tapping: Option<Tapping>,
        keeps_played: bool,
    ) -> (Self, Consumer<Heard>) {
        let (sender, receiver) = RingBuffer::new(HEARD_QUANTA);
        let listening = Self {
            sounds,
            started: false,
            heard: sender,
            sound: [0.0; QUANTUM],
            tapping,
            played: keeps_played.then_some([[0.0; QUANTUM]; CHANNELS]),
        };
        (listening, receiver)
    }

    pub(crate) const fn keeps_played(&self) -> bool {
        self.played.is_some()
    }

    pub(crate) fn keep_played(&mut self, played: [&[f32]; CHANNELS]) {
        if let Some(kept) = &mut self.played {
            for (channel, samples) in kept.iter_mut().zip(played) {
                channel.copy_from_slice(samples);
            }
        }
    }

    pub(crate) fn tap(&mut self, read: Read, at: f64, samples: &[f32]) {
        if let Some(tapping) = &mut self.tapping {
            tapping.tap(read, at, samples);
        }
    }

    pub(crate) fn hear(&mut self, at: f64, latency_frames: Option<f64>, samples: Option<&Samples>) {
        if let Some(Sounds::Clicks(clicks)) = &mut self.sounds
            && !mem::replace(&mut self.started, true)
        {
            clicks.start(at / RATE);
        }
        let heard = Heard {
            at,
            latency_frames,
            samples: samples.copied(),
            played: self.played,
        };
        self.heard.push(heard).ok();
    }

    pub(crate) fn play(&mut self, at: f64, quantum: &mut [f32]) {
        let Some(sounds) = &mut self.sounds else {
            return;
        };
        self.sound.fill(0.0);
        match sounds {
            Sounds::Clicks(clicks) => clicks.add(at, &mut self.sound),
            Sounds::Round { round, gap } => {
                round.lay(f64::from_bits(gap.load(Ordering::Relaxed)));
                round.add(at, &mut self.sound);
            }
        }
        let (frames, _) = quantum.as_chunks_mut::<CHANNELS>();
        for (frame, sound) in frames.iter_mut().zip(&self.sound) {
            for sample in frame {
                *sample += sound;
            }
        }
    }
}

pub(crate) enum ListenOrder {
    Level(bool),
    Calibrate { search_offset: f64 },
    Round { gap: f64, lead: f64, heard: bool },
    LayRound { gap: f64 },
    Stop,
    TapInput(bool),
    Microphone { phone: Option<String> },
    Voice(VoiceOrder),
}

#[derive(Default)]
struct Level {
    sum: f64,
    quanta: usize,
    sounded: bool,
}

impl Level {
    fn hear(&mut self, samples: Option<&Samples>) -> Option<f64> {
        let Some(heard) = samples else {
            let sounded = mem::take(self).sounded;
            return sounded.then_some(0.0);
        };
        self.sounded = true;
        self.sum += heard
            .iter()
            .map(|sample| f64::from(*sample).powi(2))
            .sum::<f64>();
        self.quanta += 1;
        if self.quanta < LEVEL_QUANTA {
            return None;
        }
        self.quanta = 0;
        Some((mem::take(&mut self.sum) / LEVEL_FRAMES).sqrt())
    }
}

struct Calibrating {
    session: Session,
    search_offset: f64,
    next: Option<f64>,
    latency_frames: Option<f64>,
}

impl Calibrating {
    fn hear(&mut self, heard: &Heard, page: &dyn Page) -> bool {
        let expected = self.next.replace(heard.at + QUANTUM_FRAMES);
        let known = self.latency_frames;
        self.latency_frames = known.or(heard.latency_frames);
        let moved = known
            .zip(heard.latency_frames)
            .is_some_and(|(first, now)| first.to_bits() != now.to_bits());
        let failed = match expected {
            None => {
                self.session.start(heard.at / RATE, self.search_offset);
                None
            }
            Some(next) if heard.at > next => Some(LOST),
            Some(_) => moved.then_some(MOVED),
        };
        if let Some(reason) = failed {
            page.calibrated(&Notice::Failed { reason }, known);
            return true;
        }
        let samples = heard.samples.as_ref().map(Samples::as_slice);
        self.session.process(heard.at, samples, &mut [0.0; QUANTUM]);
        let mut over = false;
        let latency_frames = self.latency_frames;
        self.session.drain(|notice| {
            over |= matches!(notice, Notice::Done { .. } | Notice::Failed { .. });
            page.calibrated(notice, latency_frames);
        });
        over
    }
}

struct Rounding {
    gap: Arc<AtomicU64>,
    lead: f64,
    heard: Option<HeardClick>,
    beats: Option<Beats>,
}

impl Rounding {
    fn hear(&mut self, at: f64, page: &dyn Page) {
        let Some(beats) = &mut self.beats else {
            return;
        };
        beats.start(at);
        if let Some(index) = beats.begun(at, QUANTUM) {
            page.calibrated(&Notice::Beat { index }, None);
        }
    }

    fn sound(&mut self) -> Sounds {
        let start = RoundStart {
            heard: self.heard.as_ref(),
            gap: f64::from_bits(self.gap.load(Ordering::Relaxed)),
            lead: self.lead,
        };
        let round = Round::new(RATE, &start);
        self.beats = Some(round.beats());
        Sounds::Round {
            round,
            gap: Arc::clone(&self.gap),
        }
    }
}

pub(crate) struct Listener {
    orders: Receiver<ListenOrder>,
    data: Arc<Mutex<Data>>,
    page: Arc<dyn Page>,
    heard: Option<Consumer<Heard>>,
    level: Option<Level>,
    calibrating: Option<Calibrating>,
    rounding: Option<Rounding>,
    kept: Option<HeardClick>,
    voice: Option<VoiceListening>,
    tapped: bool,
    tap: Option<InputTap>,
    phone: Option<String>,
    processing: Option<MicrophoneCurve>,
}

impl Listener {
    pub(crate) const fn new(
        orders: Receiver<ListenOrder>,
        data: Arc<Mutex<Data>>,
        page: Arc<dyn Page>,
    ) -> Self {
        Self {
            orders,
            data,
            page,
            heard: None,
            level: None,
            calibrating: None,
            rounding: None,
            kept: None,
            voice: None,
            tapped: false,
            tap: None,
            phone: None,
            processing: None,
        }
    }

    pub(crate) fn step_tap(&mut self, clock: Option<&Clock>) {
        if let Some(tap) = &mut self.tap {
            tap.step(clock, self.processing.as_mut(), &*self.page);
        }
    }

    pub(crate) fn step(&mut self) {
        while let Ok(order) = self.orders.try_recv() {
            self.follow(order);
        }
        self.take_heard();
    }

    fn take_heard(&mut self) {
        while let Some(heard) = self.heard.as_mut().and_then(|ring| ring.pop().ok()) {
            self.hear(&heard);
        }
    }

    pub(crate) fn fail(&mut self) {
        if let Some(calibrating) = &self.calibrating {
            let failed = Notice::Failed {
                reason: AUDIO_THREAD_FAILED,
            };
            self.page.calibrated(&failed, calibrating.latency_frames);
            self.stop();
        }
    }

    fn follow(&mut self, order: ListenOrder) {
        match order {
            ListenOrder::Level(watched) => {
                self.level = watched.then(Level::default);
                if self.calibrating.is_none() {
                    self.listen();
                }
            }
            ListenOrder::Round { gap, lead, heard } => {
                self.calibrating = None;
                self.rounding = Some(Rounding {
                    gap: Arc::new(AtomicU64::new(gap.to_bits())),
                    lead,
                    heard: self.kept.clone().filter(|_| heard),
                    beats: None,
                });
                self.listen();
            }
            ListenOrder::LayRound { gap } => {
                if let Some(rounding) = &self.rounding {
                    rounding.gap.store(gap.to_bits(), Ordering::Relaxed);
                }
            }
            ListenOrder::Calibrate { search_offset } => {
                self.rounding = None;
                self.kept = None;
                self.calibrating = Some(Calibrating {
                    session: Session::new(RATE),
                    search_offset,
                    next: None,
                    latency_frames: None,
                });
                self.listen();
            }
            ListenOrder::Stop => self.stop(),
            ListenOrder::TapInput(tapped) => {
                self.tapped = tapped;
                self.begin_processing();
                if self.calibrating.is_none() {
                    self.listen();
                }
            }
            ListenOrder::Microphone { phone } => {
                self.phone = phone;
                self.begin_processing();
            }
            ListenOrder::Voice(voice) => self.follow_voice(voice),
        }
    }

    fn follow_voice(&mut self, order: VoiceOrder) {
        match order {
            VoiceOrder::Start { takes_out_song } => {
                self.voice = Some(VoiceListening::start(takes_out_song));
            }
            VoiceOrder::Sing => {
                if let Some(voice) = &mut self.voice {
                    voice.sing();
                }
                return;
            }
            VoiceOrder::Finish(answer) => {
                self.take_heard();
                match self.voice.take() {
                    Some(voice) => {
                        answer.try_send(Ok(voice)).ok();
                    }
                    None => answer_unasked(&answer),
                }
            }
        }
        if self.calibrating.is_none() {
            self.listen();
        }
    }

    fn begin_processing(&mut self) {
        self.processing = self.phone.as_deref().map(MicrophoneCurve::new);
    }

    fn stop(&mut self) {
        let calibrated = self.calibrating.take().is_some();
        if self.rounding.take().is_some() || calibrated {
            self.listen();
        }
    }

    fn hear(&mut self, heard: &Heard) {
        let level = self.level.as_mut();
        if let Some(found) = level.and_then(|known| known.hear(heard.samples.as_ref())) {
            self.page.input_level(found);
        }
        if let Some(voice) = &mut self.voice {
            voice.hear(heard.at, heard.samples.as_ref(), heard.played.as_ref());
        }
        if let Some(rounding) = &mut self.rounding {
            rounding.hear(heard.at, &*self.page);
        }
        if let Some(calibrating) = &mut self.calibrating
            && calibrating.hear(heard, &*self.page)
        {
            self.kept = calibrating.session.take_heard();
            self.stop();
        }
    }

    fn open_tap(&mut self) -> Option<Tapping> {
        self.tap = None;
        self.tapped.then(|| {
            let (tap, tapping) = InputTap::open();
            self.tap = Some(tap);
            tapping
        })
    }

    fn listen(&mut self) {
        let sounds = match &mut self.rounding {
            Some(rounding) => Some(rounding.sound()),
            None => self
                .calibrating
                .is_some()
                .then(|| Sounds::Clicks(Clicks::new(RATE))),
        };
        self.heard = None;
        let tapping = self.open_tap();
        let tapped = tapping.is_some();
        let listening =
            (self.level.is_some() || self.voice.is_some() || sounds.is_some() || tapped).then(
                || {
                    let keeps_played = self
                        .voice
                        .as_ref()
                        .is_some_and(VoiceListening::takes_out_song);
                    let (listening, heard) = Listening::new(sounds, tapping, keeps_played);
                    self.heard = Some(heard);
                    Box::new(listening)
                },
            );
        let installed = self
            .data
            .lock()
            .map_err(|_| POISONED.to_owned())
            .and_then(|mut data| {
                data.control
                    .set_listening(listening)
                    .map_err(|refused| refused.to_string())
            });
        if let Err(reason) = installed {
            self.page.failed(&reason);
        }
    }
}

#[cfg(test)]
mod tests {
    use musetric_dsp::{
        calibration::{Notice, Session},
        render::QUANTUM,
    };

    use super::{Calibrating, Heard, LEVEL_QUANTA, LOST, Level, MOVED, QUANTUM_FRAMES, RATE};
    use crate::messenger::Noted;

    const ROUND_TRIP: f64 = 8_640.0;

    fn hear_each(quanta: [(f64, f64); 3]) -> (Vec<bool>, Vec<Notice>) {
        let page = Noted::default();
        let mut calibrating = Calibrating {
            session: Session::new(RATE),
            search_offset: 0.0,
            next: None,
            latency_frames: None,
        };
        let over = quanta.map(|(quantum, latency_frames)| {
            let heard = Heard {
                at: 4_800.0 + quantum * QUANTUM_FRAMES,
                latency_frames: Some(latency_frames),
                samples: Some([0.0; QUANTUM]),
                played: None,
            };
            calibrating.hear(&heard, &page)
        });
        let told = page.notices.into_inner().expect("nothing panicked");
        (over.to_vec(), told)
    }

    #[test]
    fn tells_the_level_of_several_quanta_and_one_silence() {
        let mut level = Level::default();
        for _ in 0..2 {
            for _ in 1..LEVEL_QUANTA {
                assert_eq!(level.hear(Some(&[0.5; QUANTUM])), None);
            }
            assert_eq!(level.hear(Some(&[0.5; QUANTUM])), Some(0.5));
        }
        assert_eq!(level.hear(None), Some(0.0));
        assert_eq!(level.hear(None), None);
    }

    #[test]
    fn fails_a_calibration_of_which_a_quantum_was_not_heard() {
        let heard = [(0.0, ROUND_TRIP), (1.0, ROUND_TRIP), (2.0, ROUND_TRIP)];
        assert_eq!(hear_each(heard), (vec![false; 3], Vec::new()));
        let unheard = [(0.0, ROUND_TRIP), (1.0, ROUND_TRIP), (3.0, ROUND_TRIP)];
        let failed = Notice::Failed { reason: LOST };
        assert_eq!(hear_each(unheard), (vec![false, false, true], vec![failed]));
    }

    #[test]
    fn fails_a_calibration_whose_round_trip_moved() {
        let moved = [(0.0, ROUND_TRIP), (1.0, ROUND_TRIP), (2.0, 16_640.0)];
        let failed = Notice::Failed { reason: MOVED };
        assert_eq!(hear_each(moved), (vec![false, false, true], vec![failed]));
    }
}
