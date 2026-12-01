mod cut_fade;
mod metronome;

pub use cut_fade::CutFade;
pub use metronome::{Metronome, Span};

use crate::render::{CHANNELS, QUANTUM, Quantum, Renderer};

pub struct Player {
    renderer: Renderer,
    fade: CutFade,
    metronome: Metronome,
    output: Vec<f32>,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a song frame is far below i64::MAX, and the renderer reads whole frames"
)]
const fn whole_frame(frame: f64) -> i64 {
    frame as i64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "the frames of a quantum are far below the f64 mantissa"
)]
const fn frames_to_f64(frames: usize) -> f64 {
    frames as f64
}

impl Player {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        Self {
            renderer: Renderer::new(sample_rate),
            fade: CutFade::new(),
            metronome: Metronome::new(sample_rate),
            output: Vec::with_capacity(CHANNELS * QUANTUM),
        }
    }

    pub const fn renderer(&mut self) -> &mut Renderer {
        &mut self.renderer
    }

    pub const fn fade(&mut self) -> &mut CutFade {
        &mut self.fade
    }

    pub const fn metronome(&mut self) -> &mut Metronome {
        &mut self.metronome
    }

    pub fn process(&mut self, frame: f64, take_frame: Option<f64>, frames: usize) -> usize {
        self.output.resize(CHANNELS * frames, 0.0);
        let quantum = Quantum {
            frame: whole_frame(frame),
            take_frame,
        };
        let processed = self.renderer.render(quantum, &mut self.output);
        self.fade.apply(&mut self.output);
        let span = Span {
            from: frame,
            to: frame + frames_to_f64(processed),
            range: self.renderer.range(),
        };
        self.metronome.process(&span, &mut self.output);
        processed
    }

    #[must_use]
    pub fn output(&self) -> &[f32] {
        &self.output
    }
}
