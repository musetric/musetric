#![cfg(test)]
#![expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    reason = "a test lasts seconds, so its frames are exact in every number type"
)]

mod calibration;
mod covered;
mod fake;
mod loop_tries;
mod microphone;
mod monitoring;
mod past_take;
mod route;
mod run_up;
mod take;
