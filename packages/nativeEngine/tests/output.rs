#[cfg(test)]
mod tests {
    use std::{
        cell::RefCell,
        marker::PhantomData,
        sync::{
            Arc, Mutex, MutexGuard,
            atomic::{AtomicI32, AtomicI64, Ordering},
        },
        thread,
        time::{Duration, Instant},
    };

    use musetric_dsp::BoxedError;
    use musetric_native_engine::{
        messenger::{Clock, Page},
        native::Native,
        output::{AudioThread, Failure, Granted, Output, Position},
        pages::{Blob, Masters},
    };

    const BURST: i32 = 96;
    const BURST_SAMPLES: usize = 192;
    const CAPACITY: i32 = 4 * BURST;
    const PATIENCE: Duration = Duration::from_secs(5);
    const SETTLED: Duration = Duration::from_millis(250);
    const LOST: i32 = -7;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Way {
        Refused,
        Lost,
        Unplaced,
        Played,
    }

    #[derive(Default)]
    struct Stage {
        log: Mutex<Vec<String>>,
        failure: Mutex<Option<Failure>>,
        underruns: AtomicI32,
        rendered: AtomicI64,
        held_at: AtomicI64,
    }

    impl Stage {
        const fn new() -> Self {
            Self {
                log: Mutex::new(Vec::new()),
                failure: Mutex::new(None),
                underruns: AtomicI32::new(0),
                rendered: AtomicI64::new(0),
                held_at: AtomicI64::new(i64::MAX),
            }
        }

        fn note(&self, what: &str) {
            locked(&self.log).push(what.to_owned());
        }

        fn lose(&self) {
            locked(&self.failure)
                .as_ref()
                .expect("an output is open")
                .report(LOST);
        }
    }

    fn locked<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
        held.lock().expect("no thread of the test panicked")
    }

    trait Scene: 'static {
        const WAYS: &'static [Way];

        fn stage() -> &'static Stage;
    }

    struct Fake<S: Scene> {
        way: Way,
        audio: AudioThread,
        written: RefCell<i64>,
        granted: Granted,
        scene: PhantomData<S>,
    }

    impl<S: Scene> Output for Fake<S> {
        type Attempt = Way;

        const ATTEMPTS: &'static [Way] = S::WAYS;

        fn open(way: Way, audio: AudioThread, failure: Failure) -> Result<Self, String> {
            S::stage().note("open");
            if way == Way::Refused {
                return Err("refused".to_owned());
            }
            if way == Way::Lost {
                failure.report(LOST);
            }
            *locked(&S::stage().failure) = Some(failure);
            Ok(Self {
                way,
                audio,
                written: RefCell::new(0),
                granted: Granted {
                    path: "fake".to_owned(),
                    device_id: "0".to_owned(),
                    burst_frames: BURST,
                    buffer_frames: 2 * BURST,
                    capacity_frames: CAPACITY,
                },
                scene: PhantomData,
            })
        }

        fn describe_failure(code: i32) -> String {
            format!("lost with {code}")
        }

        fn granted(&self) -> &Granted {
            &self.granted
        }

        fn position(&self) -> Option<Position> {
            let stage = S::stage();
            if stage.rendered.load(Ordering::SeqCst) < stage.held_at.load(Ordering::SeqCst) {
                let mut burst = [1.0; BURST_SAMPLES];
                self.audio.render(&mut burst);
                assert!(burst.iter().all(|sample| *sample == 0.0), "silence plays");
                *self.written.borrow_mut() += i64::from(BURST);
                stage.rendered.fetch_add(i64::from(BURST), Ordering::SeqCst);
            }
            let written = *self.written.borrow();
            (self.way == Way::Played).then_some(Position {
                frame: written - i64::from(BURST),
                nanos: 1,
                written,
                written_nanos: 2,
            })
        }

        fn underruns(&self) -> i32 {
            S::stage().underruns.load(Ordering::SeqCst)
        }

        fn widen(&mut self) -> Result<(), String> {
            S::stage().note("widen");
            self.granted.buffer_frames += BURST;
            Ok(())
        }
    }

    impl<S: Scene> Drop for Fake<S> {
        fn drop(&mut self) {
            S::stage().note("close");
        }
    }

    struct NoMasters;

    impl Masters for NoMasters {
        fn read(&self, _blob: &Blob, _from: u64, _to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
            Err("nothing is mounted".into())
        }
    }

    #[derive(Default)]
    struct Seen {
        failures: Mutex<Vec<String>>,
        clock: Mutex<Option<Clock>>,
    }

    impl Page for Seen {
        fn events(&self, _words: &[f64]) {}

        fn failed(&self, reason: &str) {
            locked(&self.failures).push(reason.to_owned());
        }

        fn clock(&self, clock: &Clock) {
            *locked(&self.clock) = Some(*clock);
        }
    }

    impl Seen {
        fn last_clock(&self) -> Option<Clock> {
            *locked(&self.clock)
        }

        fn wait_clock(&self, wanted: impl Fn(&Clock) -> bool) -> Clock {
            let started = Instant::now();
            while !self.last_clock().as_ref().is_some_and(&wanted) && started.elapsed() < PATIENCE {
                thread::yield_now();
            }
            let last = self.last_clock();
            last.filter(&wanted)
                .unwrap_or_else(|| panic!("the last clock is {last:?}"))
        }
    }

    fn start<S: Scene>() -> (Native, Arc<Seen>) {
        let seen = Arc::new(Seen::default());
        let page = Arc::clone(&seen) as Arc<dyn Page>;
        let native = Native::start::<Fake<S>>(Arc::new(NoMasters), page).expect("a way plays");
        (native, seen)
    }

    fn log(stage: &Stage) -> Vec<String> {
        locked(&stage.log).clone()
    }

    macro_rules! scene {
        ($name:ident, $ways:expr) => {
            struct $name;

            impl Scene for $name {
                const WAYS: &'static [Way] = $ways;

                fn stage() -> &'static Stage {
                    static STAGE: Stage = Stage::new();
                    &STAGE
                }
            }
        };
    }

    scene!(
        Passing,
        &[Way::Refused, Way::Unplaced, Way::Lost, Way::Played]
    );

    #[test]
    fn opens_the_ways_in_order_one_at_a_time_and_counts_the_frames_of_all() {
        let stage = Passing::stage();
        let (native, seen) = start::<Passing>();
        assert_eq!(
            log(stage),
            ["open", "open", "close", "open", "close", "open"]
        );
        assert_eq!(
            native.passed,
            [
                "refused",
                "fake gave no position within 500 ms",
                "fake gave no position within 500 ms",
            ]
        );

        stage.held_at.store(0, Ordering::SeqCst);
        thread::sleep(SETTLED);
        let rendered = i32::try_from(stage.rendered.load(Ordering::SeqCst)).expect("a short run");
        assert!(rendered > 2 * BURST, "the ways passed over played");
        let clock = seen.wait_clock(|found| found.written >= f64::from(rendered));
        assert!((clock.written - f64::from(rendered)).abs() < 0.5);
        assert!((clock.frame - f64::from(rendered - BURST)).abs() < 0.5);

        thread::sleep(SETTLED);
        assert!(
            locked(&seen.failures).is_empty(),
            "the loss of a way passed over is not the engine's"
        );
        drop(native);
        assert_eq!(log(stage).last().map(String::as_str), Some("close"));
    }

    scene!(Unstamped, &[Way::Unplaced]);

    #[test]
    fn keeps_the_last_way_without_a_position() {
        let (native, seen) = start::<Unstamped>();
        thread::sleep(SETTLED);
        assert_eq!(log(Unstamped::stage()), ["open"]);
        assert!(locked(&seen.clock).is_none(), "no clock without a position");
        assert!(locked(&seen.failures).is_empty());
        drop(native);
    }

    scene!(Starved, &[Way::Played]);

    #[test]
    fn widens_the_buffer_once_after_the_underruns_grow() {
        let stage = Starved::stage();
        let (native, seen) = start::<Starved>();
        for (underruns, bursts) in [(1, 3), (5, 4)] {
            stage.underruns.store(underruns, Ordering::SeqCst);
            let clock = seen.wait_clock(|found| found.xruns == underruns);
            assert_eq!(clock.buffer_frames, bursts * BURST);
            thread::sleep(SETTLED);
        }
        assert_eq!(log(stage), ["open", "widen", "widen"]);
        drop(native);
    }

    scene!(Torn, &[Way::Played]);

    #[test]
    fn tells_the_page_of_a_lost_stream_once_and_closes_it() {
        let stage = Torn::stage();
        let (native, seen) = start::<Torn>();
        seen.wait_clock(|_| true);
        stage.lose();
        thread::sleep(SETTLED);
        assert_eq!(*locked(&seen.failures), ["lost with -7"]);
        assert_eq!(log(stage), ["open", "close"]);
        drop(native);
        assert_eq!(log(stage), ["open", "close"]);
    }

    scene!(Barred, &[Way::Refused, Way::Refused]);

    #[test]
    fn says_why_no_way_opened() {
        let page = Arc::new(Seen::default());
        let refused = Native::start::<Fake<Barred>>(Arc::new(NoMasters), page)
            .err()
            .expect("no way plays");
        assert_eq!(refused, "refused; refused");
    }
}
