use std::io::{self, Write};

use log::{LevelFilter, Log, Metadata, Record};

const LEVEL: LevelFilter = LevelFilter::Info;
const OUR_CRATES: &str = "musetric";

struct SystemLog;

impl Log for SystemLog {
    fn enabled(&self, metadata: &Metadata<'_>) -> bool {
        metadata.level() <= LEVEL && metadata.target().starts_with(OUR_CRATES)
    }

    fn log(&self, record: &Record<'_>) {
        if self.enabled(record.metadata()) {
            let line = format!("{}: {}\n", record.level(), record.args());
            let _ = io::stderr().write_all(line.as_bytes());
        }
    }

    fn flush(&self) {}
}

pub(crate) fn init() {
    if log::set_logger(&SystemLog).is_ok() {
        log::set_max_level(LEVEL);
    }
}
