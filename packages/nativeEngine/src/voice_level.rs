use std::{
    panic::resume_unwind,
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    thread,
    time::Duration,
};

use musetric_dsp::{
    cancel::{Take, Workers, take_out_song},
    render::{CHANNELS, QUANTUM},
    voice_level::VoiceLevelMeter,
};

pub use musetric_dsp::voice_level::VoiceHeard;

use crate::{calibration::Sounded, output::SAMPLE_RATE};

const PATIENCE: Duration = Duration::from_secs(2);
const LONGEST_SECONDS: usize = 60;
const MOST_FRAMES: usize = LONGEST_SECONDS * SAMPLE_RATE as usize;
const UNASKED: &str = "the voice was not being measured";
const UNANSWERED: &str = "the engine did not finish the measure of the voice in time";
const OVERRAN: &str = "the voice was heard for longer than its measure lasts";

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

pub(crate) enum VoiceOrder {
    Start { takes_out_song: bool },
    Sing,
    Finish(SyncSender<Result<VoiceListening, String>>),
}

pub struct VoiceFinish(Receiver<Result<VoiceListening, String>>);

impl VoiceFinish {
    pub(crate) fn asked() -> (SyncSender<Result<VoiceListening, String>>, Self) {
        let (sender, receiver) = sync_channel(1);
        (sender, Self(receiver))
    }

    pub fn wait(self, workers: &dyn Workers) -> Result<VoiceHeard, String> {
        let listening = self
            .0
            .recv_timeout(PATIENCE)
            .map_err(|_| UNANSWERED.to_owned())??;
        thread::scope(|scope| {
            scope
                .spawn(move || {
                    workers.begin();
                    listening.finish(workers)
                })
                .join()
        })
        .unwrap_or_else(|panic| resume_unwind(panic))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Heard,
    Lost(usize),
    Sing,
}

pub(crate) struct VoiceListening {
    sung: Vec<f32>,
    played: Option<Vec<[f32; CHANNELS]>>,
    steps: Vec<Step>,
    next: Option<f64>,
    overran: bool,
}

impl VoiceListening {
    pub(crate) fn start(takes_out_song: bool) -> Self {
        Self {
            sung: Vec::new(),
            played: takes_out_song.then(Vec::new),
            steps: Vec::new(),
            next: None,
            overran: false,
        }
    }

    pub(crate) const fn takes_out_song(&self) -> bool {
        self.played.is_some()
    }

    pub(crate) fn sing(&mut self) {
        self.steps.push(Step::Sing);
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a gap of quanta is a whole, positive count of frames far below usize::MAX"
    )]
    pub(crate) fn hear(
        &mut self,
        at: f64,
        samples: Option<&[f32; QUANTUM]>,
        played: Option<&Sounded>,
    ) {
        if let Some(next) = self.next.replace(at + QUANTUM_FRAMES)
            && at > next
        {
            self.lose((at - next).round() as usize);
        }
        let beside = match (&self.played, played) {
            (None, _) => Some(None),
            (Some(_), Some(sounded)) => Some(Some(sounded)),
            (Some(_), None) => None,
        };
        let (Some(heard), Some(sounded)) = (samples, beside) else {
            self.lose(QUANTUM);
            return;
        };
        if self.room_for(QUANTUM) {
            self.sung.extend_from_slice(heard);
            if let (Some(kept), Some([left, right])) = (&mut self.played, sounded) {
                kept.extend(
                    left.iter()
                        .zip(right)
                        .map(|(&first, &second)| [first, second]),
                );
            }
            self.steps.push(Step::Heard);
        }
    }

    fn lose(&mut self, frames: usize) {
        if self.room_for(frames) {
            self.sung.resize(self.sung.len() + frames, 0.0);
            if let Some(kept) = &mut self.played {
                kept.resize(kept.len() + frames, [0.0; CHANNELS]);
            }
            self.steps.push(Step::Lost(frames));
        }
    }

    fn room_for(&mut self, frames: usize) -> bool {
        self.overran |= self.sung.len() + frames > MOST_FRAMES;
        !self.overran
    }

    pub(crate) fn finish(self, workers: &dyn Workers) -> Result<VoiceHeard, String> {
        if self.overran {
            return Err(OVERRAN.to_owned());
        }
        let cleaned = self.played.as_ref().map(|played| {
            let take = Take {
                sung: &self.sung,
                played,
                sample_rate: SAMPLE_RATE,
                hint: None,
            };
            take_out_song(&take, workers).take
        });
        let heard = cleaned.as_deref().unwrap_or(&self.sung);
        let mut meter = VoiceLevelMeter::create(SAMPLE_RATE).map_err(|error| error.to_string())?;
        let mut from = 0;
        for step in self.steps {
            match step {
                Step::Heard => {
                    meter.hear(&heard[from..from + QUANTUM]);
                    from += QUANTUM;
                }
                Step::Lost(frames) => {
                    meter.lose(frames as u64);
                    from += frames;
                }
                Step::Sing => meter.begin_singing(),
            }
        }
        meter.finish().map_err(|error| error.to_string())
    }
}

pub(crate) fn answer_unasked(answer: &SyncSender<Result<VoiceListening, String>>) {
    answer.try_send(Err(UNASKED.to_owned())).ok();
}

#[cfg(test)]
mod tests {
    use std::{
        f32::consts::TAU,
        sync::Mutex,
        thread::{self, ThreadId},
    };

    use musetric_dsp::{
        cancel::Workers,
        render::{CHANNELS, QUANTUM},
    };

    use super::{MOST_FRAMES, OVERRAN, QUANTUM_FRAMES, VoiceFinish, VoiceHeard, VoiceListening};

    const ROOM: f32 = 0.001;
    const SUNG: f32 = 0.1;

    fn at(quantum: usize) -> f64 {
        4_800.0 + f64::from(u32::try_from(quantum).expect("few quanta")) * QUANTUM_FRAMES
    }

    fn tone(quantum: usize, level: f32) -> [f32; QUANTUM] {
        let first = quantum * QUANTUM;
        std::array::from_fn(|index| {
            let frame = u16::try_from((first + index) % 48_000).expect("a frame within a second");
            level * libm::sinf(TAU * 440.0 * f32::from(frame) / 48_000.0)
        })
    }

    fn quanta(listening: &mut VoiceListening, quanta: std::ops::Range<usize>, level: f32) {
        let played = [[0.0; QUANTUM]; CHANNELS];
        for quantum in quanta {
            listening.hear(at(quantum), Some(&tone(quantum, level)), Some(&played));
        }
    }

    fn measured(takes_out_song: bool) -> VoiceHeard {
        let mut listening = VoiceListening::start(takes_out_song);
        quanta(&mut listening, 0..400, ROOM);
        listening.sing();
        quanta(&mut listening, 400..800, SUNG);
        quanta(&mut listening, 850..1_250, SUNG);
        listening.finish(&1_usize).expect("the voice is measured")
    }

    #[test]
    fn measures_the_same_voice_whether_or_not_a_silent_song_is_taken_out_of_it() {
        let kept = measured(false);
        let cleaned = measured(true);
        let lost = 50.0 * QUANTUM_FRAMES / 48_000.0;
        assert!((kept.lost_seconds - lost).abs() < 1e-9, "{kept:?}");
        let (Some(raw), Some(taken)) = (kept.loudness_db, cleaned.loudness_db) else {
            panic!("both are sung: {kept:?} {cleaned:?}");
        };
        assert!((raw - taken).abs() < 0.1, "{kept:?} {cleaned:?}");
        assert!(
            (kept.floor_db - cleaned.floor_db).abs() < 0.1,
            "{kept:?} {cleaned:?}"
        );
        assert!(kept.sung_seconds > 1.5, "{kept:?}");
        assert!(
            (kept.sung_seconds - cleaned.sung_seconds).abs() < 0.15,
            "{kept:?} {cleaned:?}"
        );
    }

    #[test]
    fn counts_a_quantum_heard_without_its_song_as_lost_when_the_song_is_taken_out() {
        let mut listening = VoiceListening::start(true);
        quanta(&mut listening, 0..400, ROOM);
        listening.sing();
        listening.hear(at(400), Some(&tone(400, SUNG)), None);
        let heard = listening.finish(&1_usize).expect("the voice is measured");
        assert!(
            (heard.lost_seconds - QUANTUM_FRAMES / 48_000.0).abs() < 1e-9,
            "{heard:?}"
        );
    }

    struct Lowered(Mutex<Vec<ThreadId>>);

    impl Workers for Lowered {
        fn count(&self) -> usize {
            1
        }

        fn begin(&self) {
            self.0
                .lock()
                .expect("the threads are listed")
                .push(thread::current().id());
        }
    }

    #[test]
    fn takes_the_song_out_on_a_thread_of_its_own() {
        let mut listening = VoiceListening::start(true);
        quanta(&mut listening, 0..400, ROOM);
        listening.sing();
        quanta(&mut listening, 400..800, SUNG);
        let (asked, finish) = VoiceFinish::asked();
        asked.send(Ok(listening)).expect("the finish waits");
        let lowered = Lowered(Mutex::new(Vec::new()));
        finish.wait(&lowered).expect("the voice is measured");
        let threads = lowered.0.into_inner().expect("the threads are listed");
        let caller = thread::current().id();
        assert!(
            !threads.is_empty() && !threads.contains(&caller),
            "{threads:?} {caller:?}"
        );
    }

    #[test]
    fn refuses_a_measure_heard_for_longer_than_a_minute() {
        let mut listening = VoiceListening::start(false);
        quanta(&mut listening, 0..MOST_FRAMES / QUANTUM + 1, ROOM);
        let refused = listening.finish(&1_usize).expect_err("the measure overran");
        assert_eq!(refused, OVERRAN);
    }
}
