use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

use crate::take_shift::{Ear, Stretch, TakeShift};

thread_local! {
    static COMPARED: RefCell<Vec<Option<TakeShift>>> = const { RefCell::new(Vec::new()) };
}

fn hear(
    handle: usize,
    ear: impl FnOnce(&mut TakeShift) -> &mut Ear,
    song_frame: f64,
    samples: &[f32],
) {
    COMPARED.with_borrow_mut(|open| {
        if let Some(Some(shift)) = open.get_mut(handle) {
            ear(shift).hear(song_frame, samples.iter().map(|sample| f64::from(*sample)));
        }
    });
}

#[wasm_bindgen(js_name = openTakeShift)]
#[must_use]
pub fn open_take_shift(start_frame: f64, frame_count: f64, tempo: f64, sample_rate: u32) -> usize {
    let shift = TakeShift::new(Stretch {
        start_frame,
        frame_count,
        tempo,
        sample_rate: f64::from(sample_rate),
    });
    COMPARED.with_borrow_mut(|open| {
        if let Some(index) = open.iter().position(Option::is_none) {
            open[index] = Some(shift);
            return index;
        }
        open.push(Some(shift));
        open.len() - 1
    })
}

#[wasm_bindgen(js_name = hearTakeSinger)]
pub fn hear_take_singer(handle: usize, song_frame: f64, samples: &[f32]) {
    hear(handle, |shift| &mut shift.singer, song_frame, samples);
}

#[wasm_bindgen(js_name = hearTakeVoice)]
pub fn hear_take_voice(handle: usize, song_frame: f64, samples: &[f32]) {
    hear(handle, |shift| &mut shift.voice, song_frame, samples);
}

#[wasm_bindgen(js_name = finishTakeShift)]
#[must_use]
pub fn finish_take_shift(handle: usize) -> Option<f64> {
    COMPARED
        .with_borrow_mut(|open| open.get_mut(handle).and_then(Option::take))
        .and_then(|shift| shift.late_seconds())
}
