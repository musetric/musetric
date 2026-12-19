use std::f64::consts::TAU;

use rustfft::num_complex::{Complex32, Complex64};

use super::{
    path::{EQUATIONS, Path, UNKNOWNS},
    spectrum::{BINS, SIZE},
};

const VALUE_BYTES: usize = 4;
const BYTES: usize = VALUE_BYTES + BINS * UNKNOWNS * 2 * VALUE_BYTES;

pub struct SpeakerPath {
    late: f32,
    taps: Vec<Complex32>,
}

fn widen(value: Complex32) -> Complex64 {
    Complex64::new(f64::from(value.re), f64::from(value.im))
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "the path is kept as f32 like the spectra it was fitted on"
)]
fn narrow(value: Complex64) -> Complex32 {
    Complex32::new(value.re as f32, value.im as f32)
}

impl SpeakerPath {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "the path's place is a few samples"
    )]
    pub(super) fn solved(equations: &[Complex64], late: f64) -> Self {
        let mut path = Path::new();
        let mut taps = vec![Complex32::default(); BINS * UNKNOWNS];
        for (line, bin) in taps.chunks_mut(UNKNOWNS).zip(equations.chunks(EQUATIONS)) {
            let solved = path.solved(bin).unwrap_or_default();
            for (tap, value) in line.iter_mut().zip(solved) {
                *tap = narrow(*value);
            }
        }
        Self {
            late: late as f32,
            taps,
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "bins are far below the f64 mantissa"
    )]
    pub(super) fn turned(&self, late: f64) -> Vec<Complex64> {
        let later = late - f64::from(self.late);
        let mut turned = Vec::with_capacity(self.taps.len());
        for (bin, line) in self.taps.chunks(UNKNOWNS).enumerate() {
            let phase = -TAU * bin as f64 * later / SIZE as f64;
            let turn = Complex64::new(libm::cos(phase), libm::sin(phase));
            turned.extend(line.iter().map(|tap| widen(*tap) * turn));
        }
        turned
    }

    #[must_use]
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(BYTES);
        bytes.extend_from_slice(&self.late.to_le_bytes());
        for tap in &self.taps {
            bytes.extend_from_slice(&tap.re.to_le_bytes());
            bytes.extend_from_slice(&tap.im.to_le_bytes());
        }
        bytes
    }

    #[must_use]
    pub fn from_bytes(bytes: &[u8]) -> Option<Self> {
        if bytes.len() != BYTES {
            return None;
        }
        let values: Vec<f32> = bytes
            .as_chunks::<VALUE_BYTES>()
            .0
            .iter()
            .map(|value| f32::from_le_bytes(*value))
            .collect();
        let (late, parts) = values.split_first()?;
        let taps = parts
            .as_chunks::<2>()
            .0
            .iter()
            .map(|[re, im]| Complex32::new(*re, *im))
            .collect();
        Some(Self { late: *late, taps })
    }
}
