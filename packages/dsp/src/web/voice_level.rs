use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

use crate::{BoxedError, voice_level::VoiceLevelMeter};

type Slot = Option<Result<VoiceLevelMeter, BoxedError>>;

thread_local! {
    static METERS: RefCell<Vec<Slot>> = const { RefCell::new(Vec::new()) };
}

fn with_meter(handle: usize, act: impl FnOnce(&mut VoiceLevelMeter)) {
    METERS.with_borrow_mut(|meters| {
        if let Some(Some(Ok(meter))) = meters.get_mut(handle) {
            act(meter);
        }
    });
}

#[wasm_bindgen(js_name = openVoiceLevel)]
#[must_use]
pub fn open_voice_level(sample_rate: u32) -> usize {
    let meter = VoiceLevelMeter::create(sample_rate);
    METERS.with_borrow_mut(|meters| {
        if let Some(index) = meters.iter().position(Option::is_none) {
            meters[index] = Some(meter);
            return index;
        }
        meters.push(Some(meter));
        meters.len() - 1
    })
}

#[wasm_bindgen(js_name = hearVoiceLevel)]
pub fn hear_voice_level(handle: usize, samples: &[f32]) {
    with_meter(handle, |meter| meter.hear(samples));
}

#[wasm_bindgen(js_name = loseVoiceLevel)]
pub fn lose_voice_level(handle: usize, frames: u32) {
    with_meter(handle, |meter| meter.lose(u64::from(frames)));
}

#[wasm_bindgen(js_name = singVoiceLevel)]
pub fn sing_voice_level(handle: usize) {
    with_meter(handle, VoiceLevelMeter::begin_singing);
}

#[wasm_bindgen(js_name = finishVoiceLevel)]
#[must_use]
pub fn finish_voice_level(handle: usize) -> Vec<f64> {
    let taken = METERS.with_borrow_mut(|meters| meters.get_mut(handle).and_then(Option::take));
    let Some(Ok(meter)) = taken else {
        return Vec::new();
    };
    meter.finish().map_or_else(
        |_| Vec::new(),
        |heard| {
            vec![
                heard.floor_db,
                heard.loudness_db.unwrap_or(f64::NAN),
                heard.over_floor_db.unwrap_or(f64::NAN),
                heard.sung_seconds,
                heard.singing_seconds,
                heard.lost_seconds,
            ]
        },
    )
}
