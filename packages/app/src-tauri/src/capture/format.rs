use std::{
    thread,
    time::{Duration, Instant},
};

const SAME_RATE: f64 = 0.04;
const SETTLE_WAIT: Duration = Duration::from_millis(100);
const SETTLE_POLL: Duration = Duration::from_millis(5);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Format {
    pub(crate) sample_rate: u32,
    pub(crate) latency_ms: f64,
}

pub(crate) type FormatReader = Box<dyn FnMut() -> Result<Format, String> + Send>;

pub(crate) struct FormatFollower {
    format: Format,
    read: FormatReader,
    waits: bool,
}

impl FormatFollower {
    pub(crate) fn new(format: Format, read: FormatReader) -> Self {
        Self {
            format,
            read,
            waits: true,
        }
    }

    pub(crate) fn follow(&mut self, cycle_rate: Option<f64>) -> Format {
        if self.fits(cycle_rate) {
            return self.format;
        }
        let started = Instant::now();
        let mut read = self.refresh();
        while self.waits && cycle_rate.is_some() && !self.fits(cycle_rate) {
            if started.elapsed() < SETTLE_WAIT {
                thread::sleep(SETTLE_POLL);
                read = self.refresh();
            } else {
                self.waits = false;
                let known = self.format.sample_rate;
                match &read {
                    Ok(()) => log::warn!(
                        "the microphone's samples do not come at the {known} Hz its device names"
                    ),
                    Err(error) => log::warn!(
                        "the microphone's samples do not come at {known} Hz, and the rate of its device cannot be read: {error}"
                    ),
                }
            }
        }
        self.format
    }

    fn fits(&self, cycle_rate: Option<f64>) -> bool {
        let named = f64::from(self.format.sample_rate);
        cycle_rate.is_some_and(|rate| (rate / named - 1.0).abs() < SAME_RATE)
    }

    fn refresh(&mut self) -> Result<(), String> {
        let format = (self.read)()?;
        if format != self.format {
            log::info!(
                "the microphone went from {} to {} Hz",
                self.format.sample_rate,
                format.sample_rate
            );
            self.format = format;
            self.waits = true;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::{Format, FormatFollower};

    const OPENED: u32 = 48_000;
    const SEVERAL_READS: usize = 2;

    struct Cycle {
        ran_at: Option<f64>,
        named_by_device: &'static [u32],
        followed: u32,
        reads: usize,
    }

    const fn cycle(
        ran_at: Option<f64>,
        named_by_device: &'static [u32],
        followed: u32,
        reads: usize,
    ) -> Cycle {
        Cycle {
            ran_at,
            named_by_device,
            followed,
            reads,
        }
    }

    const TAKES: &[(&str, &[Cycle])] = &[
        (
            "keeps its rate",
            &[
                cycle(Some(48_001.0), &[48_000], 48_000, 0),
                cycle(Some(47_200.0), &[48_000], 48_000, 0),
                cycle(Some(49_000.0), &[48_000], 48_000, 0),
            ],
        ),
        (
            "changes while cycles of the old rate wait",
            &[
                cycle(Some(47_999.0), &[44_100], 48_000, 0),
                cycle(Some(44_102.0), &[44_100], 44_100, 1),
                cycle(Some(44_098.0), &[44_100], 44_100, 0),
            ],
        ),
        (
            "changed before the first cycle",
            &[cycle(Some(15_999.0), &[16_000], 16_000, 1)],
        ),
        (
            "changes twice",
            &[
                cycle(Some(44_100.0), &[44_100], 44_100, 1),
                cycle(Some(48_000.0), &[48_000], 48_000, 1),
            ],
        ),
        (
            "names the new rate late",
            &[cycle(
                Some(24_001.0),
                &[48_000, 48_000, 96_000, 24_000],
                24_000,
                SEVERAL_READS,
            )],
        ),
        (
            "never names the rate of its cycles",
            &[
                cycle(Some(16_000.0), &[48_000], 48_000, SEVERAL_READS),
                cycle(Some(24_000.0), &[48_000], 48_000, 1),
                cycle(Some(16_000.0), &[48_000], 48_000, 1),
            ],
        ),
        (
            "keeps its rate and stamps some cycles wrong",
            &[
                cycle(Some(51_000.0), &[48_000], 48_000, SEVERAL_READS),
                cycle(Some(48_000.0), &[48_000], 48_000, 0),
                cycle(Some(45_000.0), &[48_000], 48_000, 1),
            ],
        ),
        (
            "names a rate too late, then another one late",
            &[
                cycle(Some(16_000.0), &[48_000], 48_000, SEVERAL_READS),
                cycle(Some(16_000.0), &[16_000], 16_000, 1),
                cycle(
                    Some(44_100.0),
                    &[16_000, 16_000, 44_100],
                    44_100,
                    SEVERAL_READS,
                ),
            ],
        ),
        (
            "stamps no rate",
            &[
                cycle(None, &[48_000], 48_000, 1),
                cycle(None, &[16_000], 16_000, 1),
            ],
        ),
    ];

    #[derive(Default)]
    struct Device {
        named: &'static [u32],
        reads: usize,
    }

    fn format(sample_rate: u32) -> Format {
        Format {
            sample_rate,
            latency_ms: 0.0,
        }
    }

    fn read_next(device: &mut Device) -> Format {
        let (first, rest) = device.named.split_first().unwrap();
        if !rest.is_empty() {
            device.named = rest;
        }
        device.reads += 1;
        format(*first)
    }

    #[test]
    fn follows_the_rate_the_cycles_run_at() {
        for (take, cycles) in TAKES {
            let device = Arc::new(Mutex::new(Device::default()));
            let asked = Arc::clone(&device);
            let read = move || Ok(read_next(&mut asked.lock().unwrap()));
            let mut formats = FormatFollower::new(format(OPENED), Box::new(read));
            for cycle in *cycles {
                *device.lock().unwrap() = Device {
                    named: cycle.named_by_device,
                    reads: 0,
                };
                let followed = formats.follow(cycle.ran_at).sample_rate;
                let reads = device.lock().unwrap().reads.min(SEVERAL_READS);
                assert_eq!((followed, reads), (cycle.followed, cycle.reads), "{take}");
            }
        }
    }
}
