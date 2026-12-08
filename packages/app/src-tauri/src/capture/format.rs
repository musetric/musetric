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

#[derive(Clone, Copy)]
struct Unfit {
    since: Instant,
    read_at: Option<Instant>,
}

pub(crate) struct FormatFollower {
    format: Format,
    read: FormatReader,
    waits: bool,
    unfit: Option<Unfit>,
}

impl FormatFollower {
    pub(crate) fn new(format: Format, read: FormatReader) -> Self {
        Self {
            format,
            read,
            waits: true,
            unfit: None,
        }
    }

    pub(crate) fn follow(&mut self, cycle_rate: Option<f64>) -> Format {
        if self.fits(cycle_rate) {
            self.unfit = None;
            return self.format;
        }
        let unfit = *self.unfit.get_or_insert(Unfit {
            since: Instant::now(),
            read_at: None,
        });
        let settling = unfit.since.elapsed() < SETTLE_WAIT;
        let read_lately = unfit
            .read_at
            .is_some_and(|read_at| read_at.elapsed() < SETTLE_WAIT);
        if !settling && read_lately {
            return self.format;
        }
        let mut read = self.refresh();
        while self.waits && cycle_rate.is_some() && !self.fits(cycle_rate) {
            if unfit.since.elapsed() < SETTLE_WAIT {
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
        self.unfit = (!self.fits(cycle_rate)).then_some(Unfit {
            since: unfit.since,
            read_at: Some(Instant::now()),
        });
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
    use std::{
        sync::{Arc, Mutex},
        thread,
        time::{Duration, Instant},
    };

    use super::{Format, FormatFollower, SETTLE_WAIT};

    const OPENED: u32 = 48_000;
    const SEVERAL_READS: usize = 2;
    const CYCLE: Duration = Duration::from_millis(10);

    #[derive(Clone, Copy)]
    struct Cycle {
        after: Duration,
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
            after: Duration::ZERO,
            ran_at,
            named_by_device,
            followed,
            reads,
        }
    }

    const fn later(cycle: Cycle) -> Cycle {
        Cycle {
            after: SETTLE_WAIT,
            ..cycle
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
                cycle(Some(24_000.0), &[48_000], 48_000, 0),
                later(cycle(Some(16_000.0), &[48_000], 48_000, 1)),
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
                cycle(Some(16_000.0), &[16_000], 48_000, 0),
                later(cycle(Some(16_000.0), &[16_000], 16_000, 1)),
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

    fn follow_device(named: &'static [u32]) -> (Arc<Mutex<Device>>, FormatFollower) {
        let device = Arc::new(Mutex::new(Device { named, reads: 0 }));
        let asked = Arc::clone(&device);
        let read = move || Ok(read_next(&mut asked.lock().unwrap()));
        (device, FormatFollower::new(format(OPENED), Box::new(read)))
    }

    fn reads_of(device: &Mutex<Device>) -> usize {
        device.lock().unwrap().reads
    }

    #[test]
    fn follows_the_rate_the_cycles_run_at() {
        for (take, cycles) in TAKES {
            let (device, mut formats) = follow_device(&[OPENED]);
            for cycle in *cycles {
                thread::sleep(cycle.after);
                *device.lock().unwrap() = Device {
                    named: cycle.named_by_device,
                    reads: 0,
                };
                let followed = formats.follow(cycle.ran_at).sample_rate;
                let reads = reads_of(&device).min(SEVERAL_READS);
                assert_eq!((followed, reads), (cycle.followed, cycle.reads), "{take}");
            }
        }
    }

    fn run_cycles(formats: &mut FormatFollower, ran_at: Option<f64>, lasting: Duration) {
        let started = Instant::now();
        while started.elapsed() < lasting {
            formats.follow(ran_at);
            thread::sleep(CYCLE);
        }
    }

    #[test]
    fn reads_a_device_whose_cycles_stamp_no_rate_on_each_for_a_while_then_once_an_interval() {
        let (device, mut formats) = follow_device(&[OPENED]);
        run_cycles(&mut formats, None, SETTLE_WAIT);
        let settling = reads_of(&device);
        assert!(settling >= 2, "{settling} reads in the first interval");
        run_cycles(&mut formats, None, SETTLE_WAIT * 4);
        let later = reads_of(&device) - settling;
        assert!(
            (2..=6).contains(&later),
            "{later} reads in four intervals after it"
        );
        device.lock().unwrap().named = &[16_000];
        let named = Instant::now();
        while formats.follow(None).sample_rate != 16_000 {
            assert!(
                named.elapsed() < SETTLE_WAIT * 2,
                "the named rate is not followed"
            );
            thread::sleep(CYCLE);
        }
    }

    #[test]
    fn waits_once_for_a_device_whose_cycles_are_stamped_off_then_reads_it_once_an_interval() {
        let (device, mut formats) = follow_device(&[OPENED]);
        let started = Instant::now();
        assert_eq!(formats.follow(Some(51_000.0)).sample_rate, OPENED);
        assert!(
            started.elapsed() >= SETTLE_WAIT,
            "the first cycle did not wait"
        );
        let waited = reads_of(&device);
        let cycles_started = Instant::now();
        let mut cycles = 0;
        while cycles_started.elapsed() < SETTLE_WAIT * 4 {
            let asked_at = Instant::now();
            formats.follow(Some(51_000.0));
            assert!(asked_at.elapsed() < SETTLE_WAIT / 2, "a later cycle waited");
            cycles += 1;
            thread::sleep(CYCLE);
        }
        let later = reads_of(&device) - waited;
        assert!(
            later <= 6 && later < cycles / 2,
            "{later} reads in {cycles} cycles"
        );
        assert_eq!(formats.follow(Some(48_000.0)).sample_rate, OPENED);
        assert_eq!(formats.follow(Some(45_000.0)).sample_rate, OPENED);
        assert_eq!(reads_of(&device) - waited - later, 1);
    }

    #[test]
    fn follows_a_change_its_device_names_late_after_a_wrong_stamp() {
        let named_from = Arc::new(Mutex::new(None::<Instant>));
        let switch = Arc::clone(&named_from);
        let read = move || {
            let switched = switch
                .lock()
                .unwrap()
                .is_some_and(|at| Instant::now() >= at);
            Ok(format(if switched { 44_100 } else { OPENED }))
        };
        let mut formats = FormatFollower::new(format(OPENED), Box::new(read));
        formats.follow(Some(51_000.0));
        run_cycles(&mut formats, Some(48_000.0), CYCLE * 3);
        *named_from.lock().unwrap() = Some(Instant::now() + CYCLE * 2);
        let mut cycles_of_the_old_rate = 0;
        while formats.follow(Some(44_100.0)).sample_rate == OPENED {
            cycles_of_the_old_rate += 1;
            thread::sleep(CYCLE);
        }
        assert!(
            cycles_of_the_old_rate <= 4,
            "{cycles_of_the_old_rate} cycles named 48 kHz"
        );
    }
}
