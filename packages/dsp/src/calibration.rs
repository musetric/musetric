mod analysis;
mod clicks;
mod detector;
pub(crate) mod frames;
mod schedule;
mod session;

pub use analysis::{Outcome, Peak, Verdict, median, outcome, verdict, verdicts};
pub use clicks::Clicks;
pub use detector::{Detector, Event};
pub use schedule::{
    CLICK_COUNT, CLICK_FREQUENCY, Schedule, click, longest_window, schedule, seconds,
};
pub use session::{Notice, Session};
