use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

use crate::calibration::{CLICK_COUNT, Measured, Notice, Outcome, Peak, Session, Verdict};

const LEVEL: f64 = 1.0;
const HEARD: f64 = 2.0;
const CLOSED: f64 = 3.0;
const DONE: f64 = 4.0;

#[derive(Default)]
struct Calibration {
    session: Session,
    input: Vec<f32>,
    output: Vec<f32>,
    words: Vec<f64>,
}

thread_local! {
    static CALIBRATIONS: RefCell<Vec<Calibration>> = const { RefCell::new(Vec::new()) };
}

fn with_calibration<Value>(handle: usize, act: impl FnOnce(&mut Calibration) -> Value) -> Value {
    CALIBRATIONS.with_borrow_mut(|calibrations| act(&mut calibrations[handle]))
}

#[expect(
    clippy::cast_precision_loss,
    reason = "a click's index and the count of clicks are small"
)]
const fn to_f64(value: usize) -> f64 {
    value as f64
}

const fn verdict_word(verdict: Verdict) -> f64 {
    match verdict {
        Verdict::Clear => 0.0,
        Verdict::Faint => 1.0,
        Verdict::Stray => 2.0,
        Verdict::Missed => 3.0,
    }
}

fn push_peak(words: &mut Vec<f64>, peak: &Peak) {
    words.extend_from_slice(&[
        peak.click_frame,
        peak.onset_frame,
        peak.peak_value,
        peak.noise_value,
    ]);
}

fn push_outcome(words: &mut Vec<f64>, outcome: &Outcome, latency: Option<f64>) {
    let (kind, frame_counts): (f64, &[f64]) = match outcome {
        Outcome::Measured(frame_counts) => (0.0, frame_counts),
        Outcome::Quiet => (1.0, &[]),
        Outcome::Unsteady => (2.0, &[]),
        Outcome::Noisy => (3.0, &[]),
        Outcome::Silent => (4.0, &[]),
    };
    words.extend_from_slice(&[kind, latency.unwrap_or(0.0), to_f64(frame_counts.len())]);
    words.extend_from_slice(frame_counts);
}

fn push_done(words: &mut Vec<f64>, measured: &Measured) {
    words.extend_from_slice(&[DONE, to_f64(measured.peaks.len())]);
    for peak in &measured.peaks {
        push_peak(words, peak);
    }
    words.extend(measured.verdicts.iter().copied().map(verdict_word));
    push_outcome(words, &measured.outcome, measured.latency);
}

fn push_notice(words: &mut Vec<f64>, notice: &Notice) {
    match notice {
        Notice::Level {
            click_index,
            level,
            quiet,
        } => words.extend_from_slice(&[LEVEL, click_index.map_or(-1.0, to_f64), *level, *quiet]),
        Notice::Heard {
            click_index,
            peak,
            verdict,
        } => {
            words.extend_from_slice(&[HEARD, to_f64(*click_index)]);
            push_peak(words, peak);
            words.push(verdict_word(*verdict));
        }
        Notice::Closed {
            click_index,
            peak,
            verdict,
        } => {
            words.extend_from_slice(&[CLOSED, to_f64(*click_index)]);
            push_peak(words, peak);
            words.push(verdict_word(*verdict));
        }
        Notice::Done(measured) => push_done(words, measured),
    }
}

#[wasm_bindgen(js_name = calibrationClickCount)]
#[must_use]
pub fn calibration_click_count() -> usize {
    CLICK_COUNT
}

#[wasm_bindgen(js_name = openCalibration)]
#[must_use]
pub fn open_calibration() -> usize {
    CALIBRATIONS.with_borrow_mut(|calibrations| {
        calibrations.push(Calibration::default());
        calibrations.len() - 1
    })
}

#[wasm_bindgen(js_name = startCalibration)]
pub fn start_calibration(handle: usize, now: f64, sample_rate: f64, search_offset: f64) {
    with_calibration(handle, |calibration| {
        calibration.session.start(now, sample_rate, search_offset);
    });
}

#[wasm_bindgen(js_name = calibrationInput)]
#[must_use]
pub fn calibration_input(handle: usize, frames: usize) -> usize {
    with_calibration(handle, |calibration| {
        calibration.input.resize(frames, 0.0);
        calibration.input.as_ptr().addr()
    })
}

#[wasm_bindgen(js_name = calibrationOutput)]
#[must_use]
pub fn calibration_output(handle: usize, frames: usize) -> usize {
    with_calibration(handle, |calibration| {
        calibration.output.resize(frames, 0.0);
        calibration.output.as_ptr().addr()
    })
}

#[wasm_bindgen(js_name = processCalibration)]
pub fn process_calibration(handle: usize, frame: f64, heard: bool) {
    with_calibration(handle, |calibration| {
        let Calibration {
            session,
            input,
            output,
            ..
        } = calibration;
        session.process(frame, heard.then_some(input.as_slice()), output);
    });
}

#[wasm_bindgen(js_name = takeCalibrationEvents)]
#[must_use]
pub fn take_calibration_events(handle: usize) -> usize {
    with_calibration(handle, |calibration| {
        let Calibration { session, words, .. } = calibration;
        words.clear();
        session.drain(|notice| push_notice(words, notice));
        words.len()
    })
}

#[wasm_bindgen(js_name = calibrationEvents)]
#[must_use]
pub fn calibration_events(handle: usize) -> usize {
    with_calibration(handle, |calibration| calibration.words.as_ptr().addr())
}

#[wasm_bindgen(js_name = closeCalibration)]
pub fn close_calibration(handle: usize) {
    with_calibration(handle, |calibration| *calibration = Calibration::default());
}
