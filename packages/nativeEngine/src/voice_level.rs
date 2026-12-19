use std::{
    sync::mpsc::{Receiver, SyncSender, sync_channel},
    time::Duration,
};

use musetric_dsp::{render::QUANTUM, voice_level::VoiceLevelMeter};

pub use musetric_dsp::voice_level::VoiceHeard;

use crate::output::SAMPLE_RATE;

const PATIENCE: Duration = Duration::from_secs(2);
const UNASKED: &str = "the voice was not being measured";
const UNANSWERED: &str = "the engine did not finish the measure of the voice in time";

#[expect(
    clippy::cast_precision_loss,
    reason = "a quantum is 128 frames, far below the f64 mantissa"
)]
const QUANTUM_FRAMES: f64 = QUANTUM as f64;

pub(crate) enum VoiceOrder {
    Start,
    Sing,
    Finish(SyncSender<Result<VoiceHeard, String>>),
}

pub struct VoiceFinish(Receiver<Result<VoiceHeard, String>>);

impl VoiceFinish {
    pub(crate) fn asked() -> (SyncSender<Result<VoiceHeard, String>>, Self) {
        let (sender, receiver) = sync_channel(1);
        (sender, Self(receiver))
    }

    pub fn wait(self) -> Result<VoiceHeard, String> {
        self.0
            .recv_timeout(PATIENCE)
            .map_err(|_| UNANSWERED.to_owned())?
    }
}

pub(crate) struct VoiceListening {
    meter: Result<VoiceLevelMeter, String>,
    next: Option<f64>,
}

impl VoiceListening {
    pub(crate) fn start() -> Self {
        Self {
            meter: VoiceLevelMeter::create(SAMPLE_RATE).map_err(|error| error.to_string()),
            next: None,
        }
    }

    pub(crate) fn sing(&mut self) {
        if let Ok(meter) = &mut self.meter {
            meter.begin_singing();
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "a gap of quanta is a whole, positive count of frames far below u64::MAX"
    )]
    pub(crate) fn hear(&mut self, at: f64, samples: Option<&[f32; QUANTUM]>) {
        let Ok(meter) = &mut self.meter else {
            return;
        };
        if let Some(next) = self.next.replace(at + QUANTUM_FRAMES)
            && at > next
        {
            meter.lose((at - next).round() as u64);
        }
        match samples {
            Some(heard) => meter.hear(heard),
            None => meter.lose(QUANTUM as u64),
        }
    }

    pub(crate) fn finish(self) -> Result<VoiceHeard, String> {
        self.meter?.finish().map_err(|error| error.to_string())
    }
}

pub(crate) fn answer_unasked(answer: &SyncSender<Result<VoiceHeard, String>>) {
    answer.try_send(Err(UNASKED.to_owned())).ok();
}
