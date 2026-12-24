use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

mod kinds;

use self::kinds::CalibrationEventKind;
use crate::calibration::{
    CLICK_COUNT, Notice, Outcome, Peak, Session, Verdict, frames::to_f64, seconds,
};

#[derive(Default)]
struct Calibration {
    session: Option<Session>,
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

fn event_kind(kind: CalibrationEventKind) -> f64 {
    f64::from(kind as u8)
}

fn push_peak(words: &mut Vec<f64>, peak: &Peak) {
    words.extend_from_slice(&[
        peak.click_frame,
        peak.onset_frame,
        peak.peak_value,
        peak.noise_value,
    ]);
}

fn push_click(words: &mut Vec<f64>, kind: CalibrationEventKind, click: (usize, &Peak, Verdict)) {
    let (click_index, peak, verdict) = click;
    words.extend_from_slice(&[event_kind(kind), to_f64(click_index)]);
    push_peak(words, peak);
    words.push(to_f64(verdict.code()));
}

fn push_done(words: &mut Vec<f64>, verdicts: &[Verdict], outcome: &Outcome) {
    words.extend_from_slice(&[
        event_kind(CalibrationEventKind::Done),
        to_f64(verdicts.len()),
    ]);
    words.extend(verdicts.iter().map(|verdict| to_f64(verdict.code())));
    words.push(to_f64(outcome.code()));
    if let Outcome::Measured {
        frame_counts,
        latency,
    } = outcome
    {
        words.extend_from_slice(&[*latency, to_f64(frame_counts.len())]);
        words.extend_from_slice(frame_counts);
    }
}

fn push_notice(words: &mut Vec<f64>, notice: &Notice) {
    match notice {
        Notice::Level {
            click_index,
            level,
            quiet,
        } => words.extend_from_slice(&[
            event_kind(CalibrationEventKind::Level),
            click_index.map_or(-1.0, to_f64),
            *level,
            quiet.unwrap_or(f64::NAN),
        ]),
        Notice::Heard {
            click_index,
            peak,
            verdict,
        } => push_click(
            words,
            CalibrationEventKind::Heard,
            (*click_index, peak, *verdict),
        ),
        Notice::Closed {
            click_index,
            peak,
            verdict,
        } => push_click(
            words,
            CalibrationEventKind::Closed,
            (*click_index, peak, *verdict),
        ),
        Notice::Done { verdicts, outcome } => push_done(words, verdicts, outcome),
        Notice::Failed { .. } => words.push(event_kind(CalibrationEventKind::Failed)),
    }
}

#[wasm_bindgen(js_name = calibrationNames)]
#[must_use]
pub fn calibration_names() -> Vec<u8> {
    [Verdict::NAMES.join(","), Outcome::NAMES.join(",")]
        .join(";")
        .into_bytes()
}

#[wasm_bindgen(js_name = calibrationClickCount)]
#[must_use]
pub fn calibration_click_count() -> usize {
    CLICK_COUNT
}

#[wasm_bindgen(js_name = calibrationSeconds)]
#[must_use]
pub fn calibration_seconds() -> f64 {
    seconds()
}

#[wasm_bindgen(js_name = openCalibration)]
#[must_use]
pub fn open_calibration(sample_rate: f64) -> usize {
    CALIBRATIONS.with_borrow_mut(|calibrations| {
        let opened = Calibration {
            session: Some(Session::new(sample_rate)),
            ..Calibration::default()
        };
        if let Some(index) = calibrations
            .iter()
            .position(|calibration| calibration.session.is_none())
        {
            calibrations[index] = opened;
            return index;
        }
        calibrations.push(opened);
        calibrations.len() - 1
    })
}

#[wasm_bindgen(js_name = startCalibration)]
pub fn start_calibration(handle: usize, now: f64, search_offset: f64) {
    with_calibration(handle, |calibration| {
        if let Some(session) = calibration.session.as_mut() {
            session.start(now, search_offset);
        }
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
pub fn process_calibration(handle: usize, frame: f64, has_input: bool) {
    with_calibration(handle, |calibration| {
        let Calibration {
            session,
            input,
            output,
            ..
        } = calibration;
        if let Some(found) = session.as_mut() {
            found.process(frame, has_input.then_some(input.as_slice()), output);
        }
    });
}

#[wasm_bindgen(js_name = takeCalibrationEvents)]
#[must_use]
pub fn take_calibration_events(handle: usize) -> usize {
    with_calibration(handle, |calibration| {
        let Calibration { session, words, .. } = calibration;
        words.clear();
        if let Some(found) = session.as_mut() {
            found.drain(|notice| push_notice(words, notice));
        }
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
