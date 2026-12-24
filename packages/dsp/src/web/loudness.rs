use std::cell::RefCell;

use wasm_bindgen::prelude::wasm_bindgen;

use crate::{BoxedError, loudness_blocks::LoudnessBlocks};

struct Heard {
    blocks: Result<LoudnessBlocks, BoxedError>,
    pairs: Vec<f32>,
}

thread_local! {
    static HEARD: RefCell<Vec<Option<Heard>>> = const { RefCell::new(Vec::new()) };
}

#[wasm_bindgen(js_name = openLoudness)]
#[must_use]
pub fn open_loudness(sample_rate: u32) -> usize {
    let heard = Heard {
        blocks: LoudnessBlocks::create(sample_rate),
        pairs: Vec::new(),
    };
    HEARD.with_borrow_mut(|open| {
        if let Some(index) = open.iter().position(Option::is_none) {
            open[index] = Some(heard);
            return index;
        }
        open.push(Some(heard));
        open.len() - 1
    })
}

#[wasm_bindgen(js_name = hearLoudness)]
pub fn hear_loudness(handle: usize, samples: &[f32]) {
    HEARD.with_borrow_mut(|open| {
        if let Some(Some(Heard {
            blocks: Ok(blocks),
            pairs,
        })) = open.get_mut(handle)
        {
            pairs.clear();
            pairs.extend(samples.iter().flat_map(|&sample| [sample, sample]));
            blocks.push(pairs);
        }
    });
}

#[wasm_bindgen(js_name = readLoudness)]
#[must_use]
pub fn read_loudness(handle: usize, from: usize) -> Vec<f64> {
    HEARD.with_borrow(|open| match open.get(handle) {
        Some(Some(Heard {
            blocks: Ok(blocks), ..
        })) => blocks.measured().iter().skip(from).copied().collect(),
        _ => Vec::new(),
    })
}

#[wasm_bindgen(js_name = finishLoudness)]
#[must_use]
pub fn finish_loudness(handle: usize) -> Option<Vec<f64>> {
    let heard = HEARD.with_borrow_mut(|open| open.get_mut(handle).and_then(Option::take))?;
    heard.blocks.and_then(LoudnessBlocks::finish).ok()
}
