#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        marker::PhantomData,
        num::NonZeroI32,
        sync::{
            Arc, Mutex, MutexGuard, OnceLock,
            atomic::{AtomicBool, Ordering},
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };

    use musetric_dsp::{
        BoxedError,
        player::{PlayerCommandKind, PlayerEventKind, words},
    };
    use musetric_native_engine::{
        messenger::{Clock, Page},
        native::{Mount, Native, Piece, StemLayout, Take},
        output::{AudioThread, Failure, Granted, Output, Position},
        pages::{Blob, Masters},
    };

    const FRAMES_PER_MS: f64 = 48.0;
    const BURST: usize = 96;
    const DELAY: f64 = 960.0;
    const AHEAD: f64 = 192.0;
    const SONG: usize = 48_000 * 60;
    const PAGE: usize = 19_200;
    const TURN: usize = 20_000;
    const FLOOR: usize = 5_000;
    const LOST: NonZeroI32 = NonZeroI32::MIN;
    const PATIENCE: Duration = Duration::from_secs(9);
    const CLOSE: f64 = 15.0 * FRAMES_PER_MS;
    const BACK: f64 = 5.0 * FRAMES_PER_MS;

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Kind {
        Placed,
        Placeless,
        Brief,
        Dies,
    }

    fn locked<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
        held.lock().expect("no thread of the test panicked")
    }

    fn now_nanos() -> i64 {
        static START: OnceLock<Instant> = OnceLock::new();
        let passed = START.get_or_init(Instant::now).elapsed();
        i64::try_from(passed.as_nanos()).expect("a test is short")
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the nanoseconds and the frames of a test are far below the f64 mantissa"
    )]
    const fn float(count: i64) -> f64 {
        count as f64
    }

    fn frames(count: usize) -> f64 {
        float(i64::try_from(count).expect("the frames of a test fit i64"))
    }

    fn now_ms() -> f64 {
        float(now_nanos()) / 1_000_000.0
    }

    struct Heard {
        kind: Kind,
        delay: f64,
        opened: f64,
        lost: f64,
        samples: Vec<f32>,
    }

    impl Heard {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a negative frame is not heard, and the others are few"
        )]
        fn at(&self, time: f64) -> Option<f32> {
            let frame = (time - self.opened) * FRAMES_PER_MS - self.delay;
            let sounds = frame >= 0.0 && time < self.lost;
            sounds
                .then(|| self.samples.get(frame as usize).copied())
                .flatten()
        }
    }

    struct Stage {
        script: Mutex<VecDeque<Kind>>,
        rest: Mutex<Kind>,
        delay: Mutex<f64>,
        failure: Mutex<Option<Failure>>,
        streams: Mutex<Vec<Arc<Mutex<Heard>>>>,
    }

    impl Stage {
        const fn new() -> Self {
            Self {
                script: Mutex::new(VecDeque::new()),
                rest: Mutex::new(Kind::Placed),
                delay: Mutex::new(DELAY),
                failure: Mutex::new(None),
                streams: Mutex::new(Vec::new()),
            }
        }

        fn opened(&self) -> usize {
            locked(&self.streams).len()
        }

        fn lose(&self) {
            let last = locked(&self.streams).last().map(Arc::clone);
            let stream = last.expect("an output is open");
            locked(&stream).lost = now_ms();
            let failure = locked(&self.failure);
            failure.as_ref().expect("an output is open").report(LOST);
        }

        fn at(&self, time: f64) -> f32 {
            let streams = locked(&self.streams);
            let mut sounding = streams.iter().filter_map(|stream| locked(stream).at(time));
            sounding.find(|sample| *sample != 0.0).unwrap_or(0.0)
        }

        fn wait_sound(&self) {
            wait_until("the song sounds", || self.at(now_ms()) != 0.0);
        }
    }

    fn wait_until(what: &str, happened: impl Fn() -> bool) {
        let started = Instant::now();
        while !happened() {
            assert!(started.elapsed() < PATIENCE, "not in time: {what}");
            thread::sleep(Duration::from_millis(1));
        }
    }

    trait Scene: 'static {
        const REST: Option<Duration>;

        fn stage() -> &'static Stage;
    }

    struct Fake<S: Scene> {
        heard: Arc<Mutex<Heard>>,
        granted: Granted,
        stopped: Arc<AtomicBool>,
        player: Option<JoinHandle<()>>,
        scene: PhantomData<S>,
    }

    fn play_to_the_end(audio: &AudioThread, heard: &Mutex<Heard>, stopped: &AtomicBool) {
        let opened = locked(heard).opened;
        while !stopped.load(Ordering::SeqCst) {
            while frames(locked(heard).samples.len()) < (now_ms() - opened) * FRAMES_PER_MS + AHEAD
            {
                let mut samples = [1.0; 2 * BURST];
                audio.render(&mut samples);
                let left = samples.chunks(2).map(|frame| frame[0]);
                locked(heard).samples.extend(left);
            }
            thread::sleep(Duration::from_millis(1));
        }
    }

    fn die_soon(failure: Failure) {
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            failure.report(LOST);
        });
    }

    impl<S: Scene> Output for Fake<S> {
        type Attempt = usize;

        const ATTEMPTS: &'static [usize] = &[0, 1];

        const REST: Option<Duration> = S::REST;

        fn clock_nanos() -> i64 {
            now_nanos()
        }

        fn open(
            _: usize,
            _: Option<&str>,
            audio: AudioThread,
            failure: Failure,
        ) -> Result<Self, String> {
            let stage = S::stage();
            thread::sleep(Duration::from_millis(60));
            let next = locked(&stage.script).pop_front();
            let kind = next.unwrap_or_else(|| *locked(&stage.rest));
            let heard = Arc::new(Mutex::new(Heard {
                kind,
                delay: *locked(&stage.delay),
                opened: now_ms(),
                lost: f64::INFINITY,
                samples: Vec::new(),
            }));
            locked(&stage.streams).push(Arc::clone(&heard));
            if kind == Kind::Dies {
                locked(&heard).lost = 0.0;
                failure.report(LOST);
            }
            if kind == Kind::Brief {
                die_soon(failure.clone());
            }
            *locked(&stage.failure) = Some(failure);
            let stopped = Arc::new(AtomicBool::new(false));
            let (played, stop) = (Arc::clone(&heard), Arc::clone(&stopped));
            Ok(Self {
                heard,
                granted: Granted {
                    path: "fake".to_owned(),
                    device_id: "0".to_owned(),
                    burst_frames: 96,
                    buffer_frames: 192,
                    capacity_frames: 960,
                },
                stopped,
                player: Some(thread::spawn(move || {
                    play_to_the_end(&audio, &played, &stop);
                })),
                scene: PhantomData,
            })
        }

        fn describe_failure(code: NonZeroI32) -> String {
            format!("lost with {code}")
        }

        fn granted(&self) -> &Granted {
            &self.granted
        }

        #[expect(
            clippy::cast_possible_truncation,
            reason = "the frames of a test are few"
        )]
        fn position(&self) -> Option<Position> {
            let heard = locked(&self.heard);
            let nanos = now_nanos();
            let opened = heard.opened * 1_000_000.0;
            let frame = (float(nanos) - opened) / 1_000_000.0 * FRAMES_PER_MS - heard.delay;
            let written = i64::try_from(heard.samples.len()).ok()?;
            let placed = matches!(heard.kind, Kind::Placed | Kind::Brief);
            (placed && frame >= 0.0).then_some(Position {
                frame: frame as i64,
                nanos,
                written,
                written_nanos: nanos,
            })
        }

        fn underruns(&self) -> i32 {
            0
        }

        fn widen(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    impl<S: Scene> Drop for Fake<S> {
        fn drop(&mut self) {
            self.stopped.store(true, Ordering::SeqCst);
            if let Some(player) = self.player.take() {
                player.join().ok();
            }
            let mut heard = locked(&self.heard);
            heard.lost = heard.lost.min(now_ms());
        }
    }

    struct Saw;

    impl Masters for Saw {
        fn read(&self, _: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
            let until = to.ok_or("a page of a take has an end")?;
            let [first, last] = [from, until].map(|byte| (byte - 44) / 2);
            let turn = u64::try_from(TURN)?;
            let floor = u64::try_from(FLOOR)?;
            let samples: Result<Vec<i16>, _> = (first..last)
                .map(|frame| i16::try_from(floor + frame % turn))
                .collect();
            Ok(samples?.into_iter().flat_map(i16::to_le_bytes).collect())
        }
    }

    #[derive(Clone, Copy)]
    struct Line {
        frame: f64,
        output_frame: f64,
        start_output_frame: f64,
        rate: f64,
        end_frame: f64,
    }

    impl Line {
        fn read(found: &[f64]) -> Option<Self> {
            let playhead = f64::from(PlayerEventKind::Playhead as u8);
            let [
                kind,
                _,
                frame,
                _,
                output_frame,
                start_output_frame,
                rate,
                end_frame,
                ..,
            ] = found
            else {
                return None;
            };
            kind.total_cmp(&playhead).is_eq().then_some(Self {
                frame: *frame,
                output_frame: *output_frame,
                start_output_frame: *start_output_frame,
                rate: *rate,
                end_frame: *end_frame,
            })
        }
    }

    #[derive(Default)]
    struct Seen {
        failures: Mutex<Vec<String>>,
        reports: Mutex<Vec<String>>,
        closures: Mutex<Vec<String>>,
        lines: Mutex<Vec<(f64, Line)>>,
        clocks: Mutex<Vec<(f64, Clock)>>,
    }

    impl Page for Seen {
        fn events(&self, posted: &[f64]) {
            let mut left = posted;
            while let Some(length) = words::event_length(left) {
                let (event, rest) = left.split_at(length);
                let line = Line::read(event).map(|line| (now_ms(), line));
                locked(&self.lines).extend(line);
                left = rest;
            }
        }

        fn failed(&self, reason: &str) {
            locked(&self.failures).push(reason.to_owned());
        }

        fn clock(&self, clock: &Clock) {
            locked(&self.clocks).push((now_ms(), *clock));
        }

        fn reopened(&self, report: &str) {
            locked(&self.reports).push(report.to_owned());
        }

        fn closed(&self, reason: &str) {
            locked(&self.closures).push(reason.to_owned());
        }
    }

    fn last_before<T: Copy>(told: &[(f64, T)], time: f64) -> Option<T> {
        let count = told.partition_point(|(at, _)| *at <= time);
        told[..count].last().map(|(_, found)| *found)
    }

    impl Seen {
        fn cursor(&self, time: f64) -> Option<f64> {
            let line = last_before(&locked(&self.lines), time)?;
            let clock = last_before(&locked(&self.clocks), time)?;
            let since = time - float(clock.nanos) / 1_000_000.0;
            let heard = clock.frame + since * FRAMES_PER_MS;
            let passed = heard.max(line.start_output_frame) - line.output_frame;
            let extrapolated = if line.output_frame > line.start_output_frame {
                passed.clamp(-250.0 * FRAMES_PER_MS, 250.0 * FRAMES_PER_MS)
            } else {
                0.0
            };
            Some((line.frame + extrapolated * line.rate).min(line.end_frame))
        }

        fn wait_reopened(&self) {
            wait_until("the sound is back", || !locked(&self.reports).is_empty());
        }
    }

    fn start<S: Scene>(delay: f64) -> (Native, Arc<Seen>) {
        *locked(&S::stage().delay) = delay;
        let seen = Arc::new(Seen::default());
        let page = Arc::clone(&seen) as Arc<dyn Page>;
        let native =
            Native::start::<Fake<S>>(Arc::new(Saw), page, None, None).expect("an attempt plays");
        let empty = || StemLayout {
            frame_count: 0,
            page_starts: Vec::new(),
        };
        let length = i64::try_from(SONG).expect("the song fits i64");
        native
            .mount(Mount {
                project: 1,
                frame_count: frames(SONG),
                stems: vec![empty(), empty(), empty()],
                takes: vec![Take {
                    track: 3,
                    blob: "saw".to_owned(),
                    layout: StemLayout {
                        frame_count: length,
                        page_starts: (0..length).step_by(PAGE).collect(),
                    },
                    piece: Piece {
                        song_start: 0.0,
                        tempo: 1.0,
                        transpose: 0,
                        octave: 0,
                        track: 3,
                        frame_count: SONG,
                    },
                    sounding: true,
                }],
                resident_pages: 200,
            })
            .expect("the song is mounted");
        thread::sleep(Duration::from_millis(100));
        let opened = usize::from(S::REST.is_none());
        assert_eq!(S::stage().opened(), opened, "a rest opens nothing");
        let play = f64::from(PlayerCommandKind::Play as u8);
        native
            .command(&[play, 1.0, 1.0, delay + AHEAD, 0.0, 0.0])
            .expect("the play is sent");
        S::stage().wait_sound();
        thread::sleep(Duration::from_millis(300));
        (native, seen)
    }

    fn nearest_turn(sample: f32, near: f64) -> f64 {
        let turn = frames(TURN);
        let place = f64::from(sample) * 32_768.0 - frames(FLOOR);
        place + ((near - place) / turn).round() * turn
    }

    macro_rules! scene {
        ($name:ident) => {
            scene!($name, None);
        };
        ($name:ident, $rest:expr) => {
            struct $name;

            impl Scene for $name {
                const REST: Option<Duration> = $rest;

                fn stage() -> &'static Stage {
                    static STAGE: Stage = Stage::new();
                    &STAGE
                }
            }
        };
    }

    fn follow_the_cursor<S: Scene>(delay: f64, next_delay: f64) -> f64 {
        let stage = S::stage();
        let (native, seen) = start::<S>(delay);
        *locked(&stage.delay) = next_delay;
        let from = now_ms() - 100.0;
        let lost = now_ms();
        stage.lose();
        seen.wait_reopened();
        thread::sleep(Duration::from_millis(500));
        let until = now_ms() - 50.0;
        drop(native);

        let times = || {
            let milliseconds = (0..).map(f64::from);
            milliseconds
                .map(move |passed| from + passed)
                .take_while(move |time| *time < until)
        };
        let back = times()
            .find(|time| *time > lost + 1.0 && stage.at(*time) != 0.0)
            .expect("the sound is back");
        let mut before = 0.0;
        for time in times() {
            let cursor = seen.cursor(time).expect("the page knows the place");
            let into = time - lost;
            assert!(
                cursor >= before - BACK,
                "back at {into}: {before} to {cursor}"
            );
            before = cursor.max(before);
            let sample = stage.at(time);
            let fades = time > lost && time < back + 8.0;
            let place = if sample == 0.0 || fades {
                let first = back + 8.0;
                nearest_turn(stage.at(first), cursor) - 8.0 * FRAMES_PER_MS
            } else {
                nearest_turn(sample, cursor)
            };
            let error = (cursor - place) / FRAMES_PER_MS;
            assert!(
                (cursor - place).abs() < CLOSE + delay + AHEAD,
                "{into} ms: {error}"
            );
            if sample != 0.0 && !fades {
                assert!((cursor - place).abs() < CLOSE, "{into} ms: {error}");
            }
        }
        back - lost
    }

    scene!(Passing);

    #[test]
    fn keeps_the_cursor_with_the_sound_over_a_loss_and_an_attempt_passed_over() {
        locked(&Passing::stage().script).extend([Kind::Placed, Kind::Placeless, Kind::Placed]);
        let silent = follow_the_cursor::<Passing>(DELAY, DELAY);
        assert!(silent > 500.0, "the first attempt waits for a position");
    }

    scene!(Later);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_of_a_greater_delay() {
        follow_the_cursor::<Later>(DELAY, 9.0 * DELAY);
    }

    scene!(Sooner);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_of_a_smaller_delay() {
        follow_the_cursor::<Sooner>(9.0 * DELAY, DELAY);
    }

    scene!(Resting, Some(Duration::ZERO));

    #[test]
    fn closes_the_output_after_its_last_sound_and_keeps_the_cursor_with_the_next() {
        let stage = Resting::stage();
        let (native, seen) = start::<Resting>(DELAY);
        let remote = native.remote();
        let from = now_ms();
        remote.pause().expect("the pause is sent");
        let first = Arc::clone(&locked(&stage.streams)[0]);
        wait_until("the output is closed", || locked(&first).lost.is_finite());
        let closed = now_ms();
        thread::sleep(Duration::from_millis(300));
        assert_eq!(stage.opened(), 1);
        remote.play().expect("the play is sent");
        wait_until("the output opens", || stage.opened() == 2);
        stage.wait_sound();
        let back = now_ms();
        thread::sleep(Duration::from_millis(400));
        let until = now_ms() - 50.0;
        drop(native);

        let held = locked(&first);
        let last = held.samples.iter().rposition(|sample| *sample != 0.0);
        let sounded = frames(last.expect("the song sounded")) + DELAY;
        assert!(held.opened + sounded / FRAMES_PER_MS < held.lost, "cut off");
        drop(held);
        let mut before = 0.0;
        for time in (0..).map(|passed| from + f64::from(passed)) {
            if time >= until {
                break;
            }
            let cursor = seen.cursor(time).expect("the page knows the place");
            assert!(
                cursor >= before - BACK,
                "back at {}: {before} to {cursor}",
                time - closed
            );
            before = cursor.max(before);
            let sample = stage.at(time);
            if sample != 0.0 && time > back + 20.0 {
                let error = (cursor - nearest_turn(sample, cursor)) / FRAMES_PER_MS;
                assert!(error.abs() < 15.0, "{} ms: {error}", time - back);
            }
        }
    }

    scene!(Stopped);

    #[test]
    fn sounds_nothing_on_the_new_stream_after_a_stop_while_the_old_one_was_lost() {
        let stage = Stopped::stage();
        let (native, seen) = start::<Stopped>(DELAY);
        let remote = native.remote();
        stage.lose();
        thread::sleep(Duration::from_millis(20));
        let opened = stage.opened();
        remote.pause().expect("the pause is sent");
        seen.wait_reopened();
        thread::sleep(Duration::from_millis(100));
        drop(native);
        for stream in &locked(&stage.streams)[opened..] {
            assert!(locked(stream).samples.iter().all(|sample| *sample == 0.0));
        }
    }

    fn lose_every_stream<S: Scene>(kind: Kind) -> [f64; 2] {
        let stage = S::stage();
        let (native, seen) = start::<S>(DELAY);
        let opened = stage.opened();
        *locked(&stage.rest) = kind;
        let lost = now_ms();
        stage.lose();
        wait_until("the page is told", || !locked(&seen.closures).is_empty());
        let took = now_ms() - lost;
        assert!(stage.opened() - opened < 60, "a pause between the attempts");
        assert_eq!(
            *locked(&seen.closures),
            [format!("lost with {LOST}, and then lost with {LOST}")]
        );
        assert!(locked(&seen.failures).is_empty());

        *locked(&stage.rest) = Kind::Placed;
        let remote = native.remote();
        remote.play().expect("the play is sent");
        stage.wait_sound();
        let back = now_ms();
        thread::sleep(Duration::from_millis(100));
        drop(native);
        let places = [lost - 1.0, back + 8.0].map(|time| f64::from(stage.at(time)) * 32_768.0);
        let passed = (places[1] - places[0]).rem_euclid(frames(TURN)) / FRAMES_PER_MS;
        [took, passed]
    }

    scene!(Dying);

    #[test]
    fn goes_on_from_its_place_by_a_play_after_every_stream_opened_and_died_at_once() {
        let [took, passed] = lose_every_stream::<Dying>(Kind::Dies);
        assert!((2_000.0..4_000.0).contains(&took), "{took} ms");
        assert!(
            (0.0..40.0).contains(&passed),
            "{passed} ms of the song passed"
        );
    }

    scene!(Brief);

    #[test]
    fn closes_after_every_stream_sounded_for_a_moment_and_died() {
        let [took, _] = lose_every_stream::<Brief>(Kind::Brief);
        assert!((2_000.0..7_000.0).contains(&took), "{took} ms");
    }
}
