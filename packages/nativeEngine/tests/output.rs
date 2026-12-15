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

    use musetric_dsp::{
        BoxedError,
        player::{PlayerCommandKind, PlayerEventKind, words},
    };
    use musetric_native_engine::{
        calibration::Notice,
        messenger::{Clock, Page},
        native::{Mount, Native, StemLayout},
        output::{AudioThread, Failure, Granted, Output, OutputChange, Position},
        pages::{Blob, Masters},
        remote::{Card, NowPlaying},
    };

    const BURST: i32 = 96;
    const CAPACITY: i32 = 4 * BURST;
    const CALLBACK_FRAMES: [usize; 2] = [117, 118];
    const HELD_SAMPLES: usize = 8_000_000;
    const PATIENCE: Duration = Duration::from_secs(8);
    const MOST_COUNTED: Duration = Duration::from_millis(100);
    const ONCE: Duration = Duration::from_millis(250);
    const REST: Duration = Duration::from_millis(200);
    const LOST: NonZeroI32 = NonZeroI32::MIN;
    const GONE: NonZeroI32 = NonZeroI32::new(-900).unwrap();
    const SONG_FRAMES: i32 = 48_000 * 60;
    const BEAT_FRAMES: usize = 2_400;
    const ALL_PAUSES: f64 = 1_000.0;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Attempt {
        Refused,
        Lost,
        Unplaced,
        Played,
    }

    struct Readings {
        count: u32,
        last: Option<Instant>,
        uncounted: Duration,
    }

    struct Stage {
        log: Mutex<Vec<&'static str>>,
        readings: Mutex<Readings>,
        audio: Mutex<Option<AudioThread>>,
        failure: Mutex<Option<Failure>>,
        underruns: AtomicI32,
        paused: AtomicBool,
        stuck: AtomicBool,
        loud: AtomicBool,
        refusing: AtomicBool,
        placeless: AtomicBool,
        listed: AtomicBool,
        devices: Mutex<Vec<Option<String>>>,
        now: AtomicI64,
        rests: AtomicI32,
        opening_held: AtomicBool,
    }

    impl Stage {
        const fn new() -> Self {
            Self {
                log: Mutex::new(Vec::new()),
                readings: Mutex::new(Readings {
                    count: 0,
                    last: None,
                    uncounted: Duration::ZERO,
                }),
                audio: Mutex::new(None),
                failure: Mutex::new(None),
                underruns: AtomicI32::new(0),
                paused: AtomicBool::new(false),
                stuck: AtomicBool::new(false),
                loud: AtomicBool::new(false),
                refusing: AtomicBool::new(false),
                placeless: AtomicBool::new(false),
                listed: AtomicBool::new(true),
                devices: Mutex::new(Vec::new()),
                now: AtomicI64::new(0),
                rests: AtomicI32::new(0),
                opening_held: AtomicBool::new(false),
            }
        }

        fn note(&self, what: &'static str) {
            locked(&self.log).push(what);
        }

        fn log(&self) -> Vec<&'static str> {
            locked(&self.log).clone()
        }

        fn read(&self) {
            let mut readings = locked(&self.readings);
            let now = Instant::now();
            if let Some(last) = readings.last {
                readings.uncounted += now.duration_since(last).saturating_sub(MOST_COUNTED);
            }
            readings.last = Some(now);
            readings.count += 1;
        }

        fn reads(&self) -> u32 {
            locked(&self.readings).count
        }

        fn uncounted(&self) -> Duration {
            locked(&self.readings).uncounted
        }

        fn devices(&self) -> Vec<Option<String>> {
            locked(&self.devices).clone()
        }

        fn lose(&self) {
            self.lose_by(LOST);
        }

        fn lose_by(&self, code: NonZeroI32) {
            let failure = locked(&self.failure);
            failure.as_ref().expect("an output is open").report(code);
        }

        fn rests(&self) -> i32 {
            self.rests.load(Ordering::SeqCst)
        }

        fn sounds_for(&self, time: Duration) -> bool {
            self.loud.store(false, Ordering::SeqCst);
            thread::sleep(time);
            self.loud.load(Ordering::SeqCst)
        }

        fn wait_sound(&self) {
            self.loud.store(false, Ordering::SeqCst);
            wait_until("the song sounds", || self.loud.load(Ordering::SeqCst));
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

    fn wait_counted(stage: &Stage, what: &str, happened: impl Fn() -> bool) {
        let started = Instant::now();
        let before = stage.uncounted();
        while !happened() {
            let uncounted = stage.uncounted().saturating_sub(before);
            assert!(
                started.elapsed() < PATIENCE + uncounted,
                "not in time: {what}, though {uncounted:?} of the wait was not counted"
            );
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
        const REST: Option<Duration>;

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

        const REST: Option<Duration> = S::REST;

        fn clock_nanos() -> i64 {
            S::stage().now.load(Ordering::SeqCst)
        }

        fn open(
            attempt: Attempt,
            device_id: Option<&str>,
            audio: AudioThread,
            failure: Failure,
        ) -> Result<Self, String> {
            let stage = S::stage();
            stage.note("open");
            locked(&stage.devices).push(device_id.map(str::to_owned));
            while stage.opening_held.load(Ordering::SeqCst) {
                thread::sleep(Duration::from_millis(1));
            }
            if attempt == Attempt::Refused || stage.refusing.load(Ordering::SeqCst) {
                return Err("refused".to_owned());
            }
            if attempt == Attempt::Lost {
                failure.report(LOST);
            }
            stage.paused.store(false, Ordering::SeqCst);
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
                    device_id: None,
                    burst_frames: BURST,
                    buffer_frames: 2 * BURST,
                    capacity_frames: CAPACITY,
                    processed: false,
                },
                written,
                stopped,
                player: Some(thread::spawn(move || player.run())),
                scene: PhantomData,
            })
        }

        fn has_device(_device_id: &str) -> bool {
            S::stage().listed.load(Ordering::SeqCst)
        }

        fn describe_failure(code: NonZeroI32) -> String {
            format!("lost with {code}")
        }

        fn change(&self, code: NonZeroI32) -> OutputChange {
            if code == GONE {
                OutputChange::Gone
            } else {
                OutputChange::Unknown
            }
        }

        fn rest(self) {
            S::stage().rests.fetch_add(1, Ordering::SeqCst);
        }

        fn granted(&self) -> &Granted {
            &self.granted
        }

        fn position(&self) -> Option<Position> {
            S::stage().read();
            let written = self.written.load(Ordering::SeqCst);
            let placed =
                self.attempt == Attempt::Played && !S::stage().placeless.load(Ordering::SeqCst);
            placed.then_some(Position {
                frame: written - i64::from(BURST),
                nanos: Self::clock_nanos(),
                written,
                written_nanos: Self::clock_nanos(),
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
        words: Mutex<Vec<f64>>,
        failures: Mutex<Vec<String>>,
        clock: Mutex<Option<Clock>>,
        reports: Mutex<Vec<String>>,
        closures: Mutex<Vec<String>>,
        cards: Mutex<Vec<Option<NowPlaying>>>,
    }

    impl Page for Seen {
        fn events(&self, posted: &[f64]) {
            locked(&self.words).extend_from_slice(posted);
        }

        fn failed(&self, reason: &str) {
            locked(&self.failures).push(reason.to_owned());
        }

        fn clock(&self, clock: &Clock) {
            *locked(&self.clock) = Some(*clock);
        }

        fn reopened(&self, report: &str) {
            locked(&self.reports).push(report.to_owned());
        }

        fn ask(&self, _number: u64) {}

        fn input_level(&self, _level: f64) {}

        fn calibrated(&self, _notice: &Notice, _: Option<f64>) {}

        fn closed(&self, reason: &str) {
            locked(&self.closures).push(reason.to_owned());
        }
    }

    impl Card for Seen {
        fn show(&self, now: &NowPlaying) {
            locked(&self.cards).push(Some(*now));
        }

        fn clear(&self) {
            locked(&self.cards).push(None);
        }
    }

    impl Seen {
        fn acks(&self) -> Vec<Vec<f64>> {
            let posted = locked(&self.words).clone();
            let mut rest = &posted[..];
            let mut found: Vec<Vec<f64>> = Vec::new();
            while let Some(length) = words::event_length(rest) {
                let (event, after) = rest.split_at(length);
                found.push(event.to_vec());
                rest = after;
            }
            found.retain(|event| {
                event[0]
                    .total_cmp(&f64::from(PlayerEventKind::Ack as u8))
                    .is_eq()
            });
            found
        }

        fn wait_pauses(&self, count: f64) {
            wait_until("the page hears of the pause", || {
                let acks = self.acks();
                acks.last().is_some_and(|ack| at(ack[8] - count, 0))
            });
        }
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

        fn reopened(&self) -> Vec<String> {
            locked(&self.reports).clone()
        }

        fn closures(&self) -> Vec<String> {
            locked(&self.closures).clone()
        }

        fn card(&self) -> NowPlaying {
            let last = locked(&self.cards).last().copied();
            last.flatten().unwrap_or_default()
        }

        fn wait_reopened(&self, times: usize) {
            wait_until("the sound is back", || self.reopened().len() == times);
        }
    }

    fn start<S: Scene>() -> (Native, Arc<Seen>) {
        start_on::<S>(None)
    }

    fn start_on<S: Scene>(device_id: Option<&str>) -> (Native, Arc<Seen>) {
        let seen = Arc::new(Seen::default());
        let page = Arc::clone(&seen) as Arc<dyn Page>;
        let card = Arc::clone(&seen) as Arc<dyn Card>;
        let native = Native::start::<Fake<S>>(
            Arc::new(NoMasters),
            page,
            Some(card),
            device_id.map(str::to_owned),
        )
        .expect("an attempt plays");
        (native, seen)
    }

    fn mount_clicks(native: &Native) {
        let empty = || StemLayout {
            frame_count: 0,
            page_starts: Vec::new(),
        };
        let beats: Vec<i32> = (0..SONG_FRAMES).step_by(BEAT_FRAMES).collect();
        let downbeats = vec![0; beats.len()];
        native
            .set_metronome((beats, downbeats), true, 1.0)
            .expect("the beats are sent");
        native
            .mount(Mount {
                project: 1,
                frame_count: f64::from(SONG_FRAMES),
                stems: vec![empty(), empty(), empty()],
                takes: Vec::new(),
                resident_pages: 0,
            })
            .expect("the song is mounted");
    }

    fn play(native: &Native, command: f64) {
        let kind = f64::from(PlayerCommandKind::Play as u8);
        native
            .command(&[kind, command, 0.0, 0.0, 0.0, ALL_PAUSES])
            .expect("the play is sent");
    }

    fn stop(native: &Native, command: f64) {
        let kind = f64::from(PlayerCommandKind::Stop as u8);
        native
            .command(&[kind, command, 0.0, 0.0])
            .expect("the stop is sent");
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
            scene!($name, $attempts, None);
        };
        ($name:ident, $attempts:expr, $rest:expr) => {
            struct $name;

            impl Scene for $name {
                const ATTEMPTS: &'static [Attempt] = $attempts;
                const REST: Option<Duration> = $rest;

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
    fn opens_the_attempts_in_order_one_at_a_time() {
        let stage = Passing::stage();
        let (native, seen) = start::<Passing>();
        assert_eq!(
            stage.log(),
            ["open", "open", "close", "open", "close", "open"]
        );
        assert_eq!(
            native.started().expect("an output started").passed,
            [
                "refused".to_owned(),
                "fake gave no position within 500 ms".to_owned(),
                format!("fake: lost with {LOST}"),
            ]
        );

        wait_until("a clock of the output that plays", || {
            seen.clock_is(|clock| at(clock.written - clock.frame, i64::from(BURST)))
        });
        assert_eq!(
            seen.failures(),
            Vec::<String>::new(),
            "the loss of an attempt passed over is not the engine's"
        );
        assert!(!stage.loud.load(Ordering::SeqCst), "silence plays");
        drop(native);
        assert_eq!(stage.log().last(), Some(&"close"));
    }

    scene!(Told, &[Attempt::Played]);

    #[test]
    fn tells_the_first_clock_at_once() {
        let stage = Told::stage();
        let (native, seen) = start::<Told>();
        wait_until("the second reading of the position", || stage.reads() >= 2);
        stop(&native, 1.0);
        wait_until("the answer to the stop", || !seen.acks().is_empty());
        assert!(
            seen.clock_is(|_| true),
            "the page heard the answer before the clock"
        );
        drop(native);
    }

    scene!(Unstamped, &[Attempt::Unplaced]);

    #[test]
    fn gives_the_last_attempt_longer_for_its_position_and_then_waits_for_play() {
        let stage = Unstamped::stage();
        let (native, seen) = start::<Unstamped>();
        mount_clicks(&native);
        play(&native, 1.0);
        thread::sleep(Duration::from_secs(1));
        assert_eq!(stage.log(), ["open"]);
        assert!(!seen.clock_is(|_| true), "no clock without a position");
        assert_eq!(seen.closures(), Vec::<String>::new());

        wait_counted(stage, "the page is told", || !seen.closures().is_empty());
        let reason = "fake gave no position within 2000 ms";
        assert_eq!(seen.closures(), [format!("{reason}, and then {reason}")]);
        assert_eq!(seen.failures(), Vec::<String>::new());
        assert_eq!(stage.log(), ["open", "close"].repeat(3));
        assert_eq!(seen.reopened(), Vec::<String>::new());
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

        drop(native);
    }

    scene!(Refused, &[Attempt::Played]);

    #[test]
    fn plays_on_with_its_buffer_after_a_wider_one_is_refused() {
        let stage = Refused::stage();
        let (native, seen) = start::<Refused>();
        stage.stuck.store(true, Ordering::SeqCst);
        for underruns in [1, 2] {
            stage.underruns.store(underruns, Ordering::SeqCst);
            wait_until("a clock of the same buffer", || {
                seen.buffer_after(underruns) == Some(2 * BURST)
            });
        }
        assert_eq!(stage.log(), ["open", "widen"]);
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Torn, &[Attempt::Played]);

    #[test]
    fn opens_a_lost_stream_again_where_the_song_stopped() {
        let stage = Torn::stage();
        let (native, seen) = start::<Torn>();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();
        stage.underruns.store(1, Ordering::SeqCst);
        wait_until("a clock of the wider buffer", || {
            seen.buffer_after(1) == Some(3 * BURST)
        });

        stage.underruns.store(0, Ordering::SeqCst);
        stage.lose();
        seen.wait_reopened(1);
        stage.wait_sound();
        assert_eq!(stage.log(), ["open", "widen", "close", "open"]);
        let report = seen.reopened().concat();
        assert!(
            report.starts_with(&format!("lost with {LOST}, and the sound came back in ")),
            "{report}"
        );
        assert_eq!(
            native
                .started()
                .expect("an output started")
                .granted
                .buffer_frames,
            2 * BURST,
            "the output of now is described"
        );
        stage.underruns.store(2, Ordering::SeqCst);
        wait_until("the underruns of both streams", || {
            seen.buffer_after(3) == Some(3 * BURST)
        });
        assert_eq!(
            native
                .started()
                .expect("an output started")
                .granted
                .buffer_frames,
            3 * BURST
        );

        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Quiet, &[Attempt::Played]);

    #[test]
    fn says_that_the_output_opened_again_for_a_stream_lost_while_nothing_plays() {
        let stage = Quiet::stage();
        let (native, seen) = start::<Quiet>();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();
        stop(&native, 2.0);
        thread::sleep(Duration::from_millis(100));
        stage.lose();
        seen.wait_reopened(1);
        let report = seen.reopened().concat();
        assert!(
            report.starts_with(&format!(
                "lost with {LOST}, and the output opened again in "
            )),
            "{report}"
        );
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Still, &[Attempt::Played]);

    #[test]
    fn opens_a_stream_again_that_stood_still_and_takes_what_came_meanwhile() {
        let stage = Still::stage();
        let (native, seen) = start::<Still>();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();

        stage.paused.store(true, Ordering::SeqCst);
        stop(&native, 2.0);
        play(&native, 3.0);
        seen.wait_reopened(1);
        stage.wait_sound();
        assert_eq!(stage.log(), ["open", "close", "open"]);
        let report = seen.reopened().concat();
        assert!(
            report.starts_with("fake stood still for 500 ms, and the sound came back in "),
            "{report}"
        );

        stage.paused.store(true, Ordering::SeqCst);
        stop(&native, 4.0);
        seen.wait_reopened(2);
        assert!(!stage.sounds_for(ONCE), "the stop was taken");
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Away, &[Attempt::Played, Attempt::Played]);

    #[test]
    fn waits_for_an_output_and_then_for_a_play() {
        let stage = Away::stage();
        let (native, seen) = start::<Away>();
        let remote = native.remote();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();
        stage.refusing.store(true, Ordering::SeqCst);
        stage.lose();
        thread::sleep(ONCE);
        assert_eq!(seen.closures(), Vec::<String>::new());
        stage.refusing.store(false, Ordering::SeqCst);
        seen.wait_reopened(1);
        stage.wait_sound();

        stage.refusing.store(true, Ordering::SeqCst);
        stage.lose();
        wait_until("the page is told", || !seen.closures().is_empty());
        let reason = format!("lost with {LOST}, and then refused; refused");
        assert_eq!(seen.closures(), [reason]);
        wait_until("the card shows a pause", || !seen.card().playing);
        stage.refusing.store(false, Ordering::SeqCst);
        let tried = stage.log().len();
        assert!(!stage.sounds_for(ONCE), "nothing plays by itself");
        assert_eq!(stage.log().len(), tried, "nothing is opened for a pause");

        remote.play().expect("the play is sent");
        seen.wait_reopened(2);
        stage.wait_sound();
        wait_until("the card shows the song", || seen.card().playing);

        remote.pause().expect("the pause is sent");
        wait_until("the song stops", || !stage.sounds_for(ONCE));
        stage.refusing.store(true, Ordering::SeqCst);
        stage.lose();
        thread::sleep(Duration::from_millis(2_500));
        stage.refusing.store(false, Ordering::SeqCst);
        let told = seen.closures().len();
        assert_eq!(told, 1, "a song at rest loses nothing without an output");
        play(&native, 3.0);
        stage.wait_sound();
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Resting, &[Attempt::Played], Some(REST));

    #[test]
    fn closes_the_output_at_rest_and_opens_it_for_the_next_play() {
        let stage = Resting::stage();
        let (native, seen) = start::<Resting>();
        let remote = native.remote();
        let closed = |times: usize| {
            wait_until("the output is closed", || {
                stage.log() == ["open", "close"].repeat(times)
            });
        };
        closed(1);
        mount_clicks(&native);
        thread::sleep(ONCE);
        assert_eq!(stage.log().len(), 2, "only a Play opens the output");

        play(&native, 1.0);
        stage.wait_sound();
        thread::sleep(2 * REST);
        assert_eq!(stage.log().len(), 3, "a song that plays keeps it open");
        remote.pause().expect("the pause is sent");
        closed(2);

        let before = locked(&seen.clock).expect("the output gave a clock").frame;
        stage.now.fetch_add(600_000_000_000, Ordering::SeqCst);
        play(&native, 2.0);
        stage.wait_sound();
        wait_until("the output's time went on in its sleep", || {
            seen.clock_is(|clock| (0.0..96_000.0).contains(&(clock.frame - before - 28_800_000.0)))
        });
        stage.lose();
        remote.pause().expect("the pause is sent");
        closed(4);
        assert_eq!(seen.closures(), Vec::<String>::new());

        stage.refusing.store(true, Ordering::SeqCst);
        remote.play().expect("the play is sent");
        wait_until("the page is told", || !seen.closures().is_empty());
        assert_eq!(seen.closures(), ["the output was closed, and then refused"]);
        stage.refusing.store(false, Ordering::SeqCst);
        assert!(!stage.sounds_for(ONCE), "nothing plays by itself");
        remote.play().expect("the play is sent");
        stage.wait_sound();
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    fn choose(native: &Native, device_id: Option<&str>) -> Result<(), String> {
        native
            .choose_output(device_id.map(str::to_owned))
            .expect("the choice is sent")
            .recv_timeout(PATIENCE)
            .expect("the output thread answers")
    }

    fn named(devices: &[Option<&str>]) -> Vec<Option<String>> {
        devices
            .iter()
            .map(|device| device.map(str::to_owned))
            .collect()
    }

    scene!(Chosen, &[Attempt::Played]);

    #[test]
    fn plays_on_the_chosen_output_and_on_the_default_without_one() {
        let stage = Chosen::stage();
        let (native, seen) = start_on::<Chosen>(Some("headset"));
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();

        assert_eq!(choose(&native, Some("speakers")), Ok(()));
        seen.wait_reopened(1);
        stage.wait_sound();
        let report = seen.reopened().concat();
        assert!(
            report.starts_with("another output was chosen, and the sound came back in "),
            "{report}"
        );
        assert_eq!(choose(&native, Some("speakers")), Ok(()));
        assert_eq!(choose(&native, None), Ok(()));
        seen.wait_reopened(2);
        stage.wait_sound();

        assert_eq!(
            stage.devices(),
            named(&[Some("headset"), Some("speakers"), None]),
            "the same choice again opens nothing"
        );
        assert_eq!(stage.log(), ["open", "close", "open", "close", "open"]);
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Unlisted, &[Attempt::Played]);

    #[test]
    fn plays_on_the_default_while_the_chosen_output_is_gone() {
        let stage = Unlisted::stage();
        let (native, seen) = start_on::<Unlisted>(Some("headset"));
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();

        stage.listed.store(false, Ordering::SeqCst);
        stage.lose();
        seen.wait_reopened(1);
        stage.wait_sound();
        stage.listed.store(true, Ordering::SeqCst);
        stage.lose();
        seen.wait_reopened(2);
        stage.wait_sound();

        assert_eq!(
            stage.devices(),
            named(&[Some("headset"), None, Some("headset")]),
            "each opening takes the chosen output while the system has it"
        );
        assert_eq!(seen.closures(), Vec::<String>::new());
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Unopened, &[Attempt::Played]);

    #[test]
    fn goes_back_to_the_output_before_when_the_chosen_one_does_not_open() {
        let stage = Unopened::stage();
        let (native, seen) = start::<Unopened>();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();

        stage.refusing.store(true, Ordering::SeqCst);
        assert_eq!(choose(&native, Some("broken")), Err("refused".to_owned()));
        stage.refusing.store(false, Ordering::SeqCst);
        seen.wait_reopened(1);
        stage.wait_sound();

        let devices = stage.devices();
        assert_eq!(devices[..2], named(&[None, Some("broken")]));
        assert!(
            devices[2..].iter().all(Option::is_none),
            "the output before is opened again: {devices:?}"
        );
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Kept, &[Attempt::Played], Some(REST));

    #[test]
    fn keeps_a_choice_made_at_rest_for_the_next_play() {
        let stage = Kept::stage();
        let (native, seen) = start::<Kept>();
        wait_until("the output is closed", || stage.log() == ["open", "close"]);

        assert_eq!(choose(&native, Some("headset")), Ok(()));
        thread::sleep(ONCE);
        assert_eq!(stage.log().len(), 2, "a choice at rest opens nothing");
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();

        assert_eq!(stage.devices(), named(&[None, Some("headset")]));
        assert_eq!(seen.failures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Yielding, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn opens_nothing_for_a_song_that_was_paused_behind_other_commands() {
        let stage = Yielding::stage();
        let (native, seen) = start::<Yielding>();
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();
        stage.paused.store(true, Ordering::SeqCst);
        for command in 2..41 {
            play(&native, f64::from(command));
        }
        native.remote().pause().expect("the pause is sent");
        stage.lose();
        wait_until("the output is closed", || stage.log() == ["open", "close"]);
        thread::sleep(ONCE);
        assert_eq!(stage.log(), ["open", "close"]);
        play(&native, 41.0);
        stage.wait_sound();
        assert_eq!(seen.closures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Interrupted, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn opens_nothing_for_a_song_that_was_paused_after_its_output_stood() {
        let stage = Interrupted::stage();
        let (native, seen) = start::<Interrupted>();
        mount_clicks(&native);
        for (command, late) in [(1.0, Duration::ZERO), (2.0, ONCE)] {
            let before = stage.log();
            play(&native, command);
            stage.wait_sound();
            stage.paused.store(true, Ordering::SeqCst);
            thread::sleep(late);
            native.remote().pause().expect("the pause is sent");
            let after = [before, vec!["open", "close"]].concat();
            wait_until("the output is closed", || stage.log() == after);
            thread::sleep(ONCE);
            assert_eq!(stage.log(), after);
        }
        assert_eq!(seen.closures(), Vec::<String>::new());
        drop(native);
    }

    scene!(Shown, &[Attempt::Played]);

    #[test]
    fn tells_the_card_what_changes() {
        let stage = Shown::stage();
        let (native, seen) = start::<Shown>();
        let remote = native.remote();
        assert!(remote.play().is_err(), "no song is loaded");
        mount_clicks(&native);
        thread::sleep(ONCE);
        assert!(locked(&seen.cards).is_empty(), "no card before a Play");
        remote.toggle().expect("the toggle is sent");
        stage.wait_sound();
        wait_until("the card shows the song", || {
            let card = seen.card();
            card.playing && (card.speed - 1.0).abs() < 0.01
        });
        assert!((seen.card().duration - 60.0).abs() < 0.01);
        remote.seek(30.0).expect("the seek is sent");
        wait_until("the card shows the seek", || {
            (30.0..30.6).contains(&seen.card().seconds)
        });
        remote.toggle().expect("the toggle is sent");
        wait_until("the card shows the pause", || !seen.card().playing);
        assert!((30.0..40.0).contains(&seen.card().seconds));
        let told = locked(&seen.cards).len();
        thread::sleep(ONCE);
        assert_eq!(locked(&seen.cards).len(), told, "a song at rest tells once");
        native.unmount().expect("the song is unmounted");
        wait_until("the card goes", || locked(&seen.cards).ends_with(&[None]));
        mount_clicks(&native);
        remote.play().expect("the play is sent");
        wait_until("the card is back", || seen.card().playing);
        drop(native);
        assert!(locked(&seen.cards).ends_with(&[None]), "no card stays");
        assert!(remote.play().is_err(), "the engine is closed");
    }

    scene!(Grasped, &[Attempt::Played]);

    #[test]
    fn holds_the_card_while_a_finger_holds_the_song() {
        let stage = Grasped::stage();
        let (native, seen) = start::<Grasped>();
        let goes = || (seen.card().speed - 1.0).abs() < 0.01;
        let freeze = |command: f64, frozen: f64| {
            let kind = f64::from(PlayerCommandKind::SetFrozen as u8);
            native
                .command(&[kind, command, frozen])
                .expect("the hold is sent");
        };
        mount_clicks(&native);
        play(&native, 1.0);
        stage.wait_sound();
        wait_until("the card goes with the song", goes);
        freeze(2.0, 1.0);
        wait_until("the card stands", || seen.card().speed.abs() < 0.01);
        let told = locked(&seen.cards).len();
        thread::sleep(3 * ONCE);
        assert_eq!(locked(&seen.cards).len(), told, "a held song tells once");
        assert!(seen.card().playing, "a held song still plays");
        freeze(3.0, 0.0);
        wait_until("the card goes on", goes);
        drop(native);
    }

    scene!(Late, &[Attempt::Played, Attempt::Played]);

    #[test]
    fn tries_again_after_a_late_return_and_a_loss_right_after_it() {
        let stage = Late::stage();
        let (native, seen) = start::<Late>();
        stage.refusing.store(true, Ordering::SeqCst);
        stage.lose();
        thread::sleep(Duration::from_millis(1_800));
        stage.placeless.store(true, Ordering::SeqCst);
        stage.refusing.store(false, Ordering::SeqCst);
        thread::sleep(2 * ONCE);
        stage.placeless.store(false, Ordering::SeqCst);
        seen.wait_reopened(1);
        stage.lose();
        seen.wait_reopened(2);
        let report = seen.reopened().pop().unwrap_or_default();
        assert!(report.contains(" ms in all through "), "{report}");
        assert_eq!(seen.failures(), Vec::<String>::new());
        assert_eq!(seen.closures(), Vec::<String>::new());
        drop(native);
    }

    scene!(
        Leaving,
        &[Attempt::Played, Attempt::Played, Attempt::Played]
    );

    #[test]
    fn closes_at_once_while_a_stream_waits_for_its_position() {
        let stage = Leaving::stage();
        let (native, seen) = start::<Leaving>();
        stage.placeless.store(true, Ordering::SeqCst);
        stage.lose();
        wait_until("the stream opens again", || {
            stage.log() == ["open", "close", "open"]
        });
        let took_to_close = took(|| drop(native));
        assert!(took_to_close < ONCE, "{took_to_close:?}");
        assert_eq!(stage.log(), ["open", "close", "open", "close"]);
        assert_eq!(seen.failures(), Vec::<String>::new());
    }

    scene!(Called, &[Attempt::Played]);

    #[test]
    fn stays_silent_after_the_system_stopped_it_whatever_the_stream_does() {
        let stage = Called::stage();
        let (native, seen) = start::<Called>();
        let remote = native.remote();
        mount_clicks(&native);
        let interrupt = || remote.pause().expect("the pause is sent");
        for (command, lost_first) in [(1.0, false), (2.0, true)] {
            play(&native, command);
            stage.wait_sound();
            if lost_first {
                stage.lose();
                interrupt();
            } else {
                interrupt();
                stage.lose();
            }
            wait_until("the song stops", || !stage.sounds_for(ONCE));
            assert_eq!(seen.reopened().len(), if lost_first { 2 } else { 1 });
            assert!(!stage.sounds_for(ONCE), "nothing plays by itself");
        }
        drop(native);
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

    fn press(native: &Native, command: f64, pauses: f64) {
        let kind = f64::from(PlayerCommandKind::Play as u8);
        native
            .command(&[kind, command, 0.0, 0.0, 0.0, pauses])
            .expect("the play is sent");
    }

    fn come_to_rest<S: Scene>(native: &Native, seen: &Seen) -> Vec<f64> {
        let stage = S::stage();
        mount_clicks(native);
        press(native, 1.0, 0.0);
        stage.wait_sound();
        stop(native, 2.0);
        wait_until("the output rests", || stage.log() == ["open", "close"]);
        assert_eq!(stage.rests(), 1, "a pause lets the output rest");
        thread::sleep(ONCE);
        seen.acks()
            .last()
            .expect("the page hears of the stop")
            .clone()
    }

    fn plays_only_for_a_press_that_knows_of_the_pause(
        native: &Native,
        stage: &Stage,
        seen: &Seen,
        log: &[&'static str],
    ) {
        press(native, 3.0, 0.0);
        assert!(
            !stage.sounds_for(ONCE),
            "an older Play sounds on the next output"
        );
        assert_eq!(stage.log(), log, "nothing opens for an older Play");
        press(native, 4.0, 1.0);
        stage.wait_sound();
        assert_eq!(stage.log(), [log, &["open"]].concat(), "one opening");
        assert_eq!(seen.closures(), Vec::<String>::new());
        assert_eq!(seen.failures(), Vec::<String>::new());
    }

    scene!(GoneAtRest, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn counts_a_pause_for_an_output_that_goes_while_it_rests() {
        let stage = GoneAtRest::stage();
        let (native, seen) = start::<GoneAtRest>();
        let stood = come_to_rest::<GoneAtRest>(&native, &seen);
        let reports = seen.reopened();
        let before = seen.acks().len();
        native.remote().pause_for_the_system();
        seen.wait_pauses(1.0);
        thread::sleep(ONCE);
        for ack in &seen.acks()[before..] {
            assert_eq!(ack[..6], stood[..6], "the page sees no change");
        }
        assert_eq!(seen.reopened(), reports, "nothing is told of the output");
        plays_only_for_a_press_that_knows_of_the_pause(&native, stage, &seen, &["open", "close"]);
        assert_eq!(stage.rests(), 1);
        drop(native);
    }

    scene!(KnownPauses, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn plays_from_a_rest_for_a_press_that_knows_of_every_pause() {
        let stage = KnownPauses::stage();
        let (native, seen) = start::<KnownPauses>();
        come_to_rest::<KnownPauses>(&native, &seen);
        press(&native, 3.0, 0.0);
        stage.wait_sound();
        assert_eq!(stage.log(), ["open", "close", "open"]);
        drop(native);
    }

    scene!(GoneInOpening, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn stands_for_an_output_that_goes_while_the_play_opens_from_the_rest() {
        let stage = GoneInOpening::stage();
        let (native, seen) = start::<GoneInOpening>();
        come_to_rest::<GoneInOpening>(&native, &seen);
        stage.opening_held.store(true, Ordering::SeqCst);
        press(&native, 3.0, 0.0);
        wait_until("the opening", || stage.log() == ["open", "close", "open"]);
        native.remote().pause_for_the_system();
        stage.loud.store(false, Ordering::SeqCst);
        stage.opening_held.store(false, Ordering::SeqCst);
        seen.wait_pauses(1.0);
        wait_until("the output is let go", || stage.log().len() == 4);
        assert!(
            !stage.loud.load(Ordering::SeqCst),
            "the song sounded on the next output"
        );
        assert!(!stage.sounds_for(ONCE), "nothing plays by itself");
        press(&native, 4.0, 1.0);
        stage.wait_sound();
        assert_eq!(seen.closures(), Vec::<String>::new());
        drop(native);
    }

    scene!(GoneBeforeRest, &[Attempt::Played], Some(Duration::ZERO));

    #[test]
    fn counts_a_pause_for_an_output_that_goes_before_it_rests_and_keeps_none_of_it() {
        let stage = GoneBeforeRest::stage();
        let (native, seen) = start::<GoneBeforeRest>();
        mount_clicks(&native);
        press(&native, 1.0, 0.0);
        stage.wait_sound();
        stage.paused.store(true, Ordering::SeqCst);
        stop(&native, 2.0);
        stage.lose_by(GONE);
        seen.wait_pauses(1.0);
        wait_until("the output is closed", || {
            stage.log().last() == Some(&"close")
        });
        thread::sleep(ONCE);
        let log = stage.log();
        assert_eq!(
            stage.rests(),
            0,
            "a gone output is kept for the next Play: {log:?}"
        );
        plays_only_for_a_press_that_knows_of_the_pause(&native, stage, &seen, &log);
        drop(native);
    }
}
