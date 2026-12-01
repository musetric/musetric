mod metronome;

pub use metronome::{Metronome, Span};

use crate::render::{CHANNELS, QUANTUM, Quantum, Renderer};

pub struct Player {
    renderer: Renderer,
    metronome: Metronome,
    output: Vec<f32>,
}

impl Player {
    #[must_use]
    pub fn new(sample_rate: u32) -> Self {
        Self {
            renderer: Renderer::new(sample_rate),
            metronome: Metronome::new(sample_rate),
            output: Vec::with_capacity(CHANNELS * QUANTUM),
        }
    }

    pub const fn renderer(&mut self) -> &mut Renderer {
        &mut self.renderer
    }

    pub const fn metronome(&mut self) -> &mut Metronome {
        &mut self.metronome
    }

    pub fn render(&mut self, quantum: Quantum, frames: usize) -> usize {
        self.output.resize(CHANNELS * frames, 0.0);
        self.renderer.render(quantum, &mut self.output)
    }

    pub fn click(&mut self, from: f64, to: f64) {
        let span = Span {
            from,
            to,
            range: self.renderer.range(),
        };
        self.metronome.process(&span, &mut self.output);
    }

    #[must_use]
    pub fn output(&self) -> &[f32] {
        &self.output
    }
}
