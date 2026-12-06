use std::{
    mem,
    sync::{Arc, Mutex, mpsc::Receiver},
};

use musetric_dsp::{
    calibration::{CLICK_COUNT, Clicks, Session, seconds},
    render::{CHANNELS, QUANTUM},
};
use rtrb::{Consumer, Producer, RingBuffer};

pub use musetric_dsp::calibration::{Notice, Outcome, Peak, Verdict};

#[cfg(feature = "measure")]
use crate::{
    messenger::Clock,
    tap::{Tap, Tapping},
};
use crate::{messenger::Page, output::SAMPLE_RATE, pages::Data};

const HEARD_QUANTA: usize = 512;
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

struct Heard {
    at: f64,
    samples: Option<Samples>,
}

pub(crate) struct Listening {
    clicks: Option<Clicks>,
    started: bool,
    heard: Producer<Heard>,
    sound: Samples,
    #[cfg(feature = "measure")]
    tapping: Option<Tapping>,
}

impl Listening {
    #[cfg(feature = "measure")]
    pub(crate) fn tap(&mut self, frame: f64, samples: Option<&Samples>) {
        if let Some(tapping) = &mut self.tapping {
            tapping.tap(frame, samples);
        }
    }

    pub(crate) fn hear(&mut self, at: f64, samples: Option<&Samples>) {
        if let Some(clicks) = &mut self.clicks
            && !mem::replace(&mut self.started, true)
        {
            clicks.start(at / RATE);
        }
        let heard = Heard {
            at,
            samples: samples.copied(),
        };
        self.heard.push(heard).ok();
    }

    pub(crate) fn play(&mut self, at: f64, quantum: &mut [f32]) {
        let Some(clicks) = &self.clicks else {
            return;
        };
        self.sound.fill(0.0);
        clicks.add(at, &mut self.sound);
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
    Calibrate {
        search_offset: f64,
    },
    Stop,
    #[cfg(feature = "measure")]
    Tap,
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
}

impl Calibrating {
    fn hear(&mut self, heard: &Heard, page: &dyn Page) -> bool {
        let expected = self.next.replace(heard.at + QUANTUM_FRAMES);
        match expected {
            None => self.session.start(heard.at / RATE, self.search_offset),
            Some(next) if heard.at > next => {
                page.calibrated(&Notice::Failed);
                return true;
            }
            Some(_) => {}
        }
        let samples = heard.samples.as_ref().map(Samples::as_slice);
        self.session.process(heard.at, samples, &mut [0.0; QUANTUM]);
        let mut over = false;
        self.session.drain(|notice| {
            over |= matches!(notice, Notice::Done { .. } | Notice::Failed);
            page.calibrated(notice);
        });
        over
    }
}

pub(crate) struct Listener {
    orders: Receiver<ListenOrder>,
    data: Arc<Mutex<Data>>,
    page: Arc<dyn Page>,
    heard: Option<Consumer<Heard>>,
    level: Option<Level>,
    calibrating: Option<Calibrating>,
    #[cfg(feature = "measure")]
    tapped: bool,
    #[cfg(feature = "measure")]
    tap: Option<Tap>,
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
            #[cfg(feature = "measure")]
            tapped: false,
            #[cfg(feature = "measure")]
            tap: None,
        }
    }

    #[cfg(feature = "measure")]
    pub(crate) fn step_tap(&mut self, clock: Option<&Clock>) {
        if let Some(tap) = &mut self.tap {
            tap.step(clock, &*self.page);
        }
    }

    pub(crate) fn step(&mut self) {
        while let Ok(order) = self.orders.try_recv() {
            self.follow(&order);
        }
        while let Some(heard) = self.heard.as_mut().and_then(|ring| ring.pop().ok()) {
            self.hear(&heard);
        }
    }

    pub(crate) fn fail(&mut self) {
        if self.calibrating.is_some() {
            self.page.calibrated(&Notice::Failed);
            self.stop();
        }
    }

    fn follow(&mut self, order: &ListenOrder) {
        match *order {
            ListenOrder::Level(watched) => {
                self.level = watched.then(Level::default);
                if self.calibrating.is_none() {
                    self.listen();
                }
            }
            ListenOrder::Calibrate { search_offset } => {
                self.calibrating = Some(Calibrating {
                    session: Session::new(RATE),
                    search_offset,
                    next: None,
                });
                self.listen();
            }
            ListenOrder::Stop => self.stop(),
            #[cfg(feature = "measure")]
            ListenOrder::Tap => {
                self.tapped = true;
                self.listen();
            }
        }
    }

    fn stop(&mut self) {
        if self.calibrating.take().is_some() {
            self.listen();
        }
    }

    fn hear(&mut self, heard: &Heard) {
        let level = self.level.as_mut();
        if let Some(found) = level.and_then(|known| known.hear(heard.samples.as_ref())) {
            self.page.input_level(found);
        }
        let calibrating = self.calibrating.as_mut();
        if calibrating.is_some_and(|running| running.hear(heard, &*self.page)) {
            self.stop();
        }
    }

    #[cfg(feature = "measure")]
    fn open_tap(&mut self) -> Option<Tapping> {
        self.tap = None;
        self.tapped.then(|| {
            let (tap, tapping) = Tap::open();
            self.tap = Some(tap);
            tapping
        })
    }

    fn listen(&mut self) {
        let clicks = self.calibrating.is_some().then(|| Clicks::new(RATE));
        self.heard = None;
        #[cfg(feature = "measure")]
        let tapping = self.open_tap();
        #[cfg(feature = "measure")]
        let tapped = tapping.is_some();
        #[cfg(not(feature = "measure"))]
        let tapped = false;
        let listening = (self.level.is_some() || clicks.is_some() || tapped).then(|| {
            let (sender, receiver) = RingBuffer::new(HEARD_QUANTA);
            self.heard = Some(receiver);
            Box::new(Listening {
                clicks,
                started: false,
                heard: sender,
                sound: [0.0; QUANTUM],
                #[cfg(feature = "measure")]
                tapping,
            })
        });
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
    use std::sync::Mutex;

    use musetric_dsp::{
        calibration::{Notice, Session},
        render::QUANTUM,
    };

    use super::{Calibrating, Heard, LEVEL_QUANTA, Level, QUANTUM_FRAMES, RATE};
    use crate::messenger::{Clock, Page};

    #[derive(Default)]
    struct Seen(Mutex<Vec<Notice>>);

    impl Page for Seen {
        fn events(&self, _: &[f64]) {}

        fn failed(&self, _: &str) {}

        fn reopened(&self, _: &str) {}

        fn closed(&self, _: &str) {}

        fn clock(&self, _: &Clock) {}

        fn ask(&self, _: u64) {}

        fn input_level(&self, _: f64) {}

        fn calibrated(&self, notice: &Notice) {
            self.0
                .lock()
                .expect("nothing panicked")
                .push(notice.clone());
        }
    }

    fn hear_each(quanta: [f64; 3]) -> (Vec<bool>, Vec<Notice>) {
        let page = Seen::default();
        let mut calibrating = Calibrating {
            session: Session::new(RATE),
            search_offset: 0.0,
            next: None,
        };
        let over = quanta.map(|quantum| {
            let heard = Heard {
                at: 4_800.0 + quantum * QUANTUM_FRAMES,
                samples: Some([0.0; QUANTUM]),
            };
            calibrating.hear(&heard, &page)
        });
        let told = page.0.into_inner().expect("nothing panicked");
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
        assert_eq!(hear_each([0.0, 1.0, 2.0]), (vec![false; 3], Vec::new()));
        assert_eq!(
            hear_each([0.0, 1.0, 3.0]),
            (vec![false, false, true], vec![Notice::Failed])
        );
    }
}
