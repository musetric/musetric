#[cfg(test)]
mod tests {
    use std::{
        marker::PhantomData,
        num::NonZeroI32,
        sync::{
            Arc, Mutex, MutexGuard,
            atomic::{AtomicBool, AtomicI32, AtomicI64, Ordering},
        },
        thread::{self, JoinHandle},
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
    const CAPACITY: i32 = 4 * BURST;
    const CALLBACK_FRAMES: [usize; 2] = [117, 118];
    const HELD_SAMPLES: usize = 8_000_000;
    const PATIENCE: Duration = Duration::from_secs(5);
    const ONCE: Duration = Duration::from_millis(250);
    const LOST: NonZeroI32 = NonZeroI32::MIN;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Attempt {
        Refused,
        Lost,
        Unplaced,
        Played,
    }

    struct Stage {
        log: Mutex<Vec<&'static str>>,
        audio: Mutex<Option<AudioThread>>,
        failure: Mutex<Option<Failure>>,
        underruns: AtomicI32,
        rendered: AtomicI64,
        paused: AtomicBool,
        stuck: AtomicBool,
        loud: AtomicBool,
    }

    impl Stage {
        const fn new() -> Self {
            Self {
                log: Mutex::new(Vec::new()),
                audio: Mutex::new(None),
                failure: Mutex::new(None),
                underruns: AtomicI32::new(0),
                rendered: AtomicI64::new(0),
                paused: AtomicBool::new(false),
                stuck: AtomicBool::new(false),
                loud: AtomicBool::new(false),
            }
        }

        fn note(&self, what: &'static str) {
            locked(&self.log).push(what);
        }

        fn log(&self) -> Vec<&'static str> {
            locked(&self.log).clone()
        }

        fn rendered(&self) -> i64 {
            self.rendered.load(Ordering::SeqCst)
        }

        fn lose(&self) {
            let failure = locked(&self.failure);
            failure.as_ref().expect("an output is open").report(LOST);
        }
    }

    fn locked<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
        held.lock().expect("no thread of the test panicked")
    }

    fn wait_until(what: &str, happened: impl Fn() -> bool) {
        let started = Instant::now();
        while !happened() {
            assert!(started.elapsed() < PATIENCE, "not in time: {what}");
            thread::yield_now();
        }
    }

    fn took(act: impl FnOnce()) -> Duration {
        let started = Instant::now();
        act();
        started.elapsed()
    }

    trait Scene: 'static {
        const ATTEMPTS: &'static [Attempt];

        fn stage() -> &'static Stage;
    }

    struct Player {
        stage: &'static Stage,
        audio: AudioThread,
        written: Arc<AtomicI64>,
        stopped: Arc<AtomicBool>,
    }

    impl Player {
        fn run(&self) {
            let mut sizes = CALLBACK_FRAMES.into_iter().cycle();
            while !self.stopped.load(Ordering::SeqCst) {
                self.call(sizes.next().unwrap_or_default());
                thread::sleep(Duration::from_millis(1));
            }
        }

        fn call(&self, frames: usize) {
            if self.stage.paused.load(Ordering::SeqCst) {
                return;
            }
            let mut samples = vec![1.0; 2 * frames];
            self.audio.render(&mut samples);
            let loud = samples.iter().any(|sample| *sample != 0.0);
            self.stage.loud.fetch_or(loud, Ordering::SeqCst);
            let count = i64::try_from(frames).expect("a short callback");
            self.written.fetch_add(count, Ordering::SeqCst);
            self.stage.rendered.fetch_add(count, Ordering::SeqCst);
        }
    }

    struct Fake<S: Scene> {
        attempt: Attempt,
        granted: Granted,
        written: Arc<AtomicI64>,
        stopped: Arc<AtomicBool>,
        player: Option<JoinHandle<()>>,
        scene: PhantomData<S>,
    }

    impl<S: Scene> Output for Fake<S> {
        type Attempt = Attempt;

        const ATTEMPTS: &'static [Attempt] = S::ATTEMPTS;

        fn clock_nanos() -> i64 {
            0
        }

        fn open(attempt: Attempt, audio: AudioThread, failure: Failure) -> Result<Self, String> {
            let stage = S::stage();
            stage.note("open");
            if attempt == Attempt::Refused {
                return Err("refused".to_owned());
            }
            if attempt == Attempt::Lost {
                failure.report(LOST);
            }
            *locked(&stage.failure) = Some(failure);
            *locked(&stage.audio) = Some(audio.clone());
            let written = Arc::new(AtomicI64::new(0));
            let stopped = Arc::new(AtomicBool::new(false));
            let player = Player {
                stage,
                audio,
                written: Arc::clone(&written),
                stopped: Arc::clone(&stopped),
            };
            Ok(Self {
                attempt,
                granted: Granted {
                    path: "fake".to_owned(),
                    device_id: "0".to_owned(),
                    burst_frames: BURST,
                    buffer_frames: 2 * BURST,
                    capacity_frames: CAPACITY,
                },
                written,
                stopped,
                player: Some(thread::spawn(move || player.run())),
                scene: PhantomData,
            })
        }

        fn describe_failure(code: NonZeroI32) -> String {
            format!("lost with {code}")
        }

        fn granted(&self) -> &Granted {
            &self.granted
        }

        fn position(&self) -> Option<Position> {
            let written = self.written.load(Ordering::SeqCst);
            (self.attempt == Attempt::Played).then_some(Position {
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
            if S::stage().stuck.load(Ordering::SeqCst) {
                return Err("stuck".to_owned());
            }
            if let Some(wider) = self.granted.wider_buffer() {
                self.granted.buffer_frames = wider;
            }
            Ok(())
        }
    }

    impl<S: Scene> Drop for Fake<S> {
        fn drop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
            if let Some(player) = self.player.take() {
                player.join().ok();
            }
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
        fn clock_is(&self, wanted: impl Fn(&Clock) -> bool) -> bool {
            locked(&self.clock).as_ref().is_some_and(wanted)
        }

        fn buffer_after(&self, underruns: i32) -> Option<i32> {
            locked(&self.clock)
                .filter(|clock| clock.xruns == underruns)
                .map(|clock| clock.buffer_frames)
        }

        fn failures(&self) -> Vec<String> {
            locked(&self.failures).clone()
        }
    }

    fn start<S: Scene>() -> (Native, Arc<Seen>) {
        let seen = Arc::new(Seen::default());
        let page = Arc::clone(&seen) as Arc<dyn Page>;
        let native = Native::start::<Fake<S>>(Arc::new(NoMasters), page).expect("an attempt plays");
        (native, seen)
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the frames of a test are far below the f64 mantissa"
    )]
    fn at(frames: f64, count: i64) -> bool {
        (frames - count as f64).abs() < 0.5
    }

    macro_rules! scene {
        ($name:ident, $attempts:expr) => {
            struct $name;

            impl Scene for $name {
                const ATTEMPTS: &'static [Attempt] = $attempts;

                fn stage() -> &'static Stage {
                    static STAGE: Stage = Stage::new();
                    &STAGE
                }
            }
        };
    }

    scene!(
        Passing,
        &[
            Attempt::Refused,
            Attempt::Unplaced,
            Attempt::Lost,
            Attempt::Played
        ]
    );

    #[test]
    fn opens_the_attempts_in_order_one_at_a_time_and_counts_the_frames_of_all() {
        let stage = Passing::stage();
        let (native, seen) = start::<Passing>();
        assert_eq!(
            stage.log(),
            ["open", "open", "close", "open", "close", "open"]
        );
        assert_eq!(
            native.passed,
            [
                "refused".to_owned(),
                "fake gave no position within 500 ms".to_owned(),
                format!("fake: lost with {LOST}"),
            ]
        );

        stage.paused.store(true, Ordering::SeqCst);
        wait_until("a clock of every frame rendered", || {
            let rendered = stage.rendered();
            seen.clock_is(|clock| {
                at(clock.written, rendered) && at(clock.frame, rendered - i64::from(BURST))
            })
        });
        assert!(stage.rendered() > i64::from(BURST), "the attempts played");
        assert_eq!(
            seen.failures(),
            Vec::<String>::new(),
            "the loss of an attempt passed over is not the engine's"
        );
        assert!(!stage.loud.load(Ordering::SeqCst), "silence plays");
        drop(native);
        assert_eq!(stage.log().last(), Some(&"close"));
    }

    scene!(Unstamped, &[Attempt::Unplaced]);

    #[test]
    fn keeps_the_last_attempt_without_a_position() {
        let (native, seen) = start::<Unstamped>();
        thread::sleep(ONCE);
        assert_eq!(Unstamped::stage().log(), ["open"]);
        assert!(!seen.clock_is(|_| true), "no clock without a position");
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Starved, &[Attempt::Played]);

    #[test]
    fn widens_the_buffer_once_after_the_underruns_grow() {
        let stage = Starved::stage();
        let (native, seen) = start::<Starved>();
        for (underruns, bursts) in [(1, 3), (5, 4), (6, 4)] {
            stage.underruns.store(underruns, Ordering::SeqCst);
            wait_until("a clock of the wider buffer", || {
                seen.buffer_after(underruns) == Some(bursts * BURST)
            });
            thread::sleep(ONCE);
        }
        assert_eq!(stage.log(), ["open", "widen", "widen", "widen"]);

        stage.stuck.store(true, Ordering::SeqCst);
        stage.underruns.store(7, Ordering::SeqCst);
        wait_until("the page is told", || seen.failures() == ["stuck"]);
        drop(native);
    }

    scene!(Torn, &[Attempt::Played]);

    #[test]
    fn tells_the_page_of_a_lost_stream_once_and_closes_it() {
        let stage = Torn::stage();
        let (native, seen) = start::<Torn>();
        stage.lose();
        wait_until("the stream is closed", || stage.log() == ["open", "close"]);
        thread::sleep(ONCE);
        assert_eq!(seen.failures(), [format!("lost with {LOST}")]);
        drop(native);
        assert_eq!(stage.log(), ["open", "close"]);
    }

    scene!(Held, &[Attempt::Played]);

    #[test]
    fn plays_silence_at_once_while_the_callback_is_held() {
        let stage = Held::stage();
        let (native, _seen) = start::<Held>();
        stage.paused.store(true, Ordering::SeqCst);
        let audio = locked(&stage.audio).clone().expect("an output is open");
        let holder = audio.clone();
        let holding = Arc::new(AtomicBool::new(false));
        let held = Arc::clone(&holding);
        let mut long = vec![1.0; HELD_SAMPLES];
        let holder_thread = thread::spawn(move || {
            holding.store(true, Ordering::SeqCst);
            took(|| holder.render(&mut long))
        });
        wait_until("the callback is held", || held.load(Ordering::SeqCst));
        thread::sleep(Duration::from_millis(5));

        let mut short = [1.0; 2 * 117];
        let short_took = took(|| audio.render(&mut short));
        let long_took = holder_thread.join().expect("the callback renders");
        assert!(
            short_took < long_took / 2,
            "the audio thread waits for nobody: {short_took:?} of {long_took:?}"
        );
        assert!(short.iter().all(|sample| *sample == 0.0), "silence plays");
        drop(native);
    }
}
