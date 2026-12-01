#[expect(
    clippy::cast_precision_loss,
    reason = "the frames and the counts of a calibration are far below the f64 mantissa"
)]
pub(crate) const fn to_f64(value: usize) -> f64 {
    value as f64
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "an offset of a calibration is whole and lies between 0 and the frames it holds"
)]
pub(crate) const fn to_index(value: f64) -> usize {
    value as usize
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "a level of a click's window and a sample of the click are f32, as the worklet and an AudioBuffer kept them"
)]
pub(crate) const fn to_sample(value: f64) -> f32 {
    value as f32
}
