#![expect(
    clippy::float_cmp,
    reason = "wasm_bindgen reads a kind from a number of JavaScript by comparing it with each one"
)]

use wasm_bindgen::prelude::wasm_bindgen;

#[wasm_bindgen]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CalibrationEventKind {
    Level = 1,
    Heard = 2,
    Closed = 3,
    Done = 4,
    Failed = 5,
    RoundBegan = 6,
    RoundOver = 7,
}
