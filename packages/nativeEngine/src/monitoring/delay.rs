use super::Refusal;
use crate::output::SAMPLE_RATE;

pub(super) fn cushion_of(path: &str, sample_rate: u32, burst_frames: i32) -> Result<usize, String> {
    if sample_rate != SAMPLE_RATE {
        return Err(format!(
            "the microphone gives {sample_rate} Hz, not the {SAMPLE_RATE} Hz of the output"
        ));
    }
    usize::try_from(burst_frames)
        .ok()
        .filter(|frames| *frames > 0)
        .ok_or_else(|| format!("{path} gives a burst of {burst_frames}"))
}

#[derive(Clone, Copy)]
pub(super) struct Delay {
    pub(super) input: f64,
    pub(super) cushion: usize,
    pub(super) output: f64,
}

impl Delay {
    #[expect(
        clippy::cast_precision_loss,
        reason = "a cushion is a few bursts, far below the f64 mantissa"
    )]
    pub(super) fn within(self, most_frames: f64) -> Result<f64, Refusal> {
        let latency_frames = self.input + self.cushion as f64 + self.output;
        if latency_frames > most_frames {
            return Err(Refusal::Late {
                latency_frames,
                most_frames,
            });
        }
        Ok(latency_frames)
    }
}

#[cfg(test)]
mod tests {
    use super::{Delay, Refusal};

    const MOST_FRAMES: f64 = 1_440.0;

    const fn delay(input: f64) -> Delay {
        Delay {
            input,
            cushion: 128,
            output: 682.0,
        }
    }

    #[test]
    fn lets_in_a_voice_that_is_exactly_as_late_as_the_rule() {
        assert_eq!(delay(630.0).within(MOST_FRAMES), Ok(1_440.0));
        assert_eq!(
            delay(631.0).within(MOST_FRAMES),
            Err(Refusal::Late {
                latency_frames: 1_441.0,
                most_frames: MOST_FRAMES,
            })
        );
    }
}
