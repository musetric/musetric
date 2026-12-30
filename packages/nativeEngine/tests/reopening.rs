#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        marker::PhantomData,
        num::NonZeroI32,
        ops::{Deref, Range},
        sync::{
            Arc, Condvar, Mutex, MutexGuard,
            atomic::{AtomicBool, AtomicU64, Ordering},
            mpsc,
        },
        thread::{self, ScopedJoinHandle, Thread},
        time::{Duration, Instant},
    };

    use musetric_dsp::{
        BoxedError,
        player::{PlayerCommandKind, PlayerEventKind, words},
        render::QUANTUM,
    };
    use musetric_native_engine::{
        calibration::Notice,
        messenger::{Clock, Page},
        native::{Mount, Native, Piece, StemLayout, Take},
        output::{AudioThread, Failure, Granted, Output, Position},
        pages::{Blob, Masters, Sound},
        route::{DeviceChange, RouteChange},
    };

    const FRAMES_PER_MS: f64 = 48.0;
    const BURST: usize = 96;
    const MEANWHILE: usize = 8;
    const DELAY: f64 = 960.0;
    const AHEAD: f64 = 192.0;
    const SONG: usize = 48_000 * 60;
    const PAGE: usize = 19_200;
    const TURN: usize = 20_000;
    const FADE: usize = 400;
    const FLOOR: usize = 5_000;
    const LOST: NonZeroI32 = NonZeroI32::MIN;
    const GONE: NonZeroI32 = NonZeroI32::MAX;
    const LOADED_BYTES: u64 = 5 * 48_000 * 2;
    const BEGINNING_NANOS: i64 = 1_000_000_000;
    const STEP_NANOS: i64 = 1_000_000;
    const OUTPUT_TURN_NANOS: i64 = 20_000_000;
    const MESSENGER_TURN_NANOS: i64 = 10_000_000;
    const PATIENCE: Duration = Duration::from_secs(9);
    const STUCK: Duration = Duration::from_secs(60);
    const WAKE_AGAIN: Duration = Duration::from_millis(20);
    const OPENS_IN: Duration = Duration::from_millis(60);
    const UNTOLD: Duration = Duration::from_millis(250);
    const STAND_SEEN_MS: f64 = 10.0;
    const TOLD_IN_MS: f64 = 50.0;
    const CLOSE: f64 = 15.0 * FRAMES_PER_MS;
    const BACK: f64 = 2.0 * FRAMES_PER_MS;
    const CLOCK_PERIOD_MS: f64 = 100.0;
    const STARTS_EARLY_MS: f64 = 35.0;
    const EARLY: f64 = 21.0 * FRAMES_PER_MS;
    const BLUETOOTH_DELAY: f64 = 235.0 * FRAMES_PER_MS;
    const MIXER_DELAY: f64 = 11.0 * FRAMES_PER_MS;
    const MIXER_TOLD: f64 = 220.0 * FRAMES_PER_MS;
    const MESSAGES_LATE: [f64; 6] = [0.0, 5.0, 10.0, 20.0, 40.0, 80.0];

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Kind {
        Placed,
        Placeless,
        Brief,
        Dies,
        Vanishes,
        Fails,
    }

    fn locked<T>(held: &Mutex<T>) -> MutexGuard<'_, T> {
        held.lock().expect("no thread of the test panicked")
    }

    fn nanos(time: Duration) -> i64 {
        i64::try_from(time.as_nanos()).expect("a test is short")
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

    fn milliseconds_of(nanos: i64) -> f64 {
        float(nanos) / 1_000_000.0
    }

    struct Turns {
        now: i64,
        output_by: i64,
        messenger_by: i64,
        output: Option<Thread>,
        output_kept: bool,
        over: bool,
    }

    impl Turns {
        fn expect_the_output(&mut self) {
            if !self.output_kept {
                self.output_by = self.output_by.min(self.now + STEP_NANOS);
            }
        }

        fn wait(&self) -> bool {
            self.now >= self.output_by.min(self.messenger_by)
        }

        fn wake_the_output(&self) {
            if let Some(output) = &self.output
                && !self.output_kept
                && self.now >= self.output_by
            {
                output.unpark();
            }
        }
    }

    struct Time {
        turns: Mutex<Turns>,
        changed: Condvar,
    }

    impl Time {
        const fn new() -> Self {
            Self {
                turns: Mutex::new(Turns {
                    now: BEGINNING_NANOS,
                    output_by: BEGINNING_NANOS,
                    messenger_by: i64::MAX,
                    output: None,
                    output_kept: false,
                    over: false,
                }),
                changed: Condvar::new(),
            }
        }

        fn now(&self) -> i64 {
            locked(&self.turns).now
        }

        fn change(&self, change: impl FnOnce(&mut Turns)) {
            change(&mut locked(&self.turns));
            self.changed.notify_all();
        }

        fn read_by_the_engine(&self) -> i64 {
            let now = self.now();
            match thread::current().name() {
                Some("musetric-output") => {
                    self.change(|turns| turns.output_by = now + OUTPUT_TURN_NANOS);
                }
                Some("musetric-messenger") => {
                    self.change(|turns| turns.messenger_by = now + MESSENGER_TURN_NANOS);
                }
                _ => {}
            }
            now
        }

        fn keep_the_output(&self, kept: Duration) {
            let until = self.now() + nanos(kept);
            self.change(|turns| {
                turns.output = Some(thread::current());
                turns.output_kept = true;
                turns.output_by = until;
            });
            let passes = |turns: &mut Turns| turns.now < until && !turns.over;
            let waited = self.changed.wait_while(locked(&self.turns), passes);
            waited.expect("no thread of the test panicked").output_kept = false;
        }

        fn wait_for_the_engine(&self) {
            let began = Instant::now();
            let mut turns = locked(&self.turns);
            while turns.wait() && began.elapsed() < STUCK {
                turns.wake_the_output();
                let waited = self.changed.wait_timeout(turns, WAKE_AGAIN);
                turns = waited.expect("no thread of the test panicked").0;
            }
            let stuck = turns.wait();
            drop(turns);
            assert!(!stuck, "a thread of the engine is stuck");
        }
    }

    struct Heard {
        audio: AudioThread,
        kind: Kind,
        delay: f64,
        ahead: f64,
        opened: f64,
        lost: f64,
        stood: Option<i64>,
        held: bool,
        rested: bool,
        moved: bool,
        samples: Vec<f32>,
        written: Vec<f64>,
    }

    impl Heard {
        #[expect(
            clippy::cast_possible_truncation,
            clippy::cast_sign_loss,
            reason = "a negative frame is not heard, and the others are few"
        )]
        fn slot(&self, time: f64) -> Option<usize> {
            let frame = (time - self.opened) * FRAMES_PER_MS - self.delay;
            (frame >= 0.0 && time < self.lost).then_some(frame as usize)
        }

        fn meant(&self, time: f64) -> Option<f32> {
            self.samples.get(self.slot(time)?).copied()
        }

        fn at(&self, time: f64) -> Option<f32> {
            let index = self.slot(time)?;
            let written = *self.written.get(index / BURST)?;
            let read = time - self.delay / FRAMES_PER_MS;
            (written <= read)
                .then(|| self.samples.get(index).copied())
                .flatten()
        }

        fn wants(&self, time: f64) -> bool {
            let due = (time - self.opened) * FRAMES_PER_MS + self.ahead;
            !self.held && self.lost.is_infinite() && frames(self.samples.len()) < due
        }

        fn take_burst(&mut self, time: f64) {
            let mut samples = [1.0; 2 * BURST];
            self.audio.render(&mut samples);
            let left = samples.chunks(2).map(|frame| frame[0]);
            self.samples.extend(left);
            self.written.push(time);
        }

        fn catch_up_to(&mut self, time: f64) {
            while self.wants(time) {
                self.take_burst(time);
            }
        }

        fn is_silent(&self) -> bool {
            self.samples.iter().all(|sample| *sample == 0.0)
        }
    }

    struct Stage {
        time: Time,
        reports: Mutex<Vec<(i64, Failure)>>,
        script: Mutex<VecDeque<Kind>>,
        rest: Mutex<Kind>,
        delay: Mutex<f64>,
        early: Mutex<f64>,
        starts_early: Mutex<f64>,
        uneven: Mutex<f64>,
        bluetooth: AtomicBool,
        change: Mutex<DeviceChange>,
        failure: Mutex<Option<Failure>>,
        streams: Mutex<Vec<Arc<Mutex<Heard>>>>,
        plays_meanwhile: AtomicBool,
    }

    impl Stage {
        const fn new() -> Self {
            Self {
                time: Time::new(),
                reports: Mutex::new(Vec::new()),
                script: Mutex::new(VecDeque::new()),
                rest: Mutex::new(Kind::Placed),
                delay: Mutex::new(DELAY),
                early: Mutex::new(0.0),
                starts_early: Mutex::new(0.0),
                uneven: Mutex::new(0.0),
                bluetooth: AtomicBool::new(false),
                change: Mutex::new(DeviceChange::Unknown),
                failure: Mutex::new(None),
                streams: Mutex::new(Vec::new()),
                plays_meanwhile: AtomicBool::new(false),
            }
        }

        fn now_ms(&self) -> f64 {
            milliseconds_of(self.time.now())
        }

        fn step(&self) {
            self.time.wait_for_the_engine();
            let next = self.time.now() + STEP_NANOS;
            let streams = locked(&self.streams).clone();
            for stream in streams {
                locked(&stream).catch_up_to(milliseconds_of(next));
            }
            self.time.change(|turns| turns.now = next);
            for (_, failure) in locked(&self.reports).extract_if(.., |(at, _)| *at <= next) {
                self.report(&failure, LOST);
            }
        }

        fn pass(&self, time: Duration) {
            let until = self.time.now() + nanos(time);
            while self.time.now() < until {
                self.step();
            }
        }

        fn wait_until(&self, what: &str, happened: impl Fn() -> bool) {
            let until = self.time.now() + nanos(PATIENCE);
            while !happened() {
                assert!(self.time.now() < until, "not in time: {what}");
                self.step();
            }
        }

        fn pass_while<T>(&self, running: ScopedJoinHandle<'_, T>) -> T {
            while !running.is_finished() {
                self.step();
            }
            running.join().expect("no thread of the test panicked")
        }

        fn expect_the_messenger(&self) {
            self.time
                .change(|turns| turns.messenger_by = turns.now + MESSENGER_TURN_NANOS);
        }

        fn excuse_the_messenger(&self) {
            self.time.change(|turns| turns.messenger_by = i64::MAX);
        }

        fn report(&self, failure: &Failure, code: NonZeroI32) {
            self.time.change(Turns::expect_the_output);
            failure.report(code);
        }

        fn report_after(&self, wait: Duration, failure: Failure) {
            let at = self.time.now() + nanos(wait);
            locked(&self.reports).push((at, failure));
        }

        fn opened(&self) -> usize {
            locked(&self.streams).len()
        }

        fn failure(&self) -> Failure {
            let held = locked(&self.failure).clone();
            held.expect("an output is open")
        }

        fn lose(&self) -> f64 {
            self.lose_with(&[LOST])
        }

        fn lose_with(&self, codes: &[NonZeroI32]) -> f64 {
            let at = self.now_ms();
            locked(&self.last_stream()).lost = at;
            let failure = self.failure();
            for code in codes {
                self.report(&failure, *code);
            }
            at
        }

        fn move_output(&self) -> f64 {
            let stream = self.last_stream();
            locked(&stream).moved = true;
            self.wait_until("the moved output closes", || {
                locked(&stream).lost.is_finite()
            });
            locked(&stream).lost
        }

        fn last_stream(&self) -> Arc<Mutex<Heard>> {
            let last = locked(&self.streams).last().map(Arc::clone);
            last.expect("an output is open")
        }

        fn stand_untold(&self) -> f64 {
            let nanos = self.time.now();
            let at = milliseconds_of(nanos);
            let stream = self.last_stream();
            let mut heard = locked(&stream);
            heard.stood = Some(nanos);
            heard.lost = at;
            drop(heard);
            self.pass(UNTOLD);
            self.report(&self.failure(), LOST);
            at
        }

        fn stand_untold_late(&self, late: Duration) -> f64 {
            let stream = self.last_stream();
            locked(&stream).held = true;
            self.pass(late);
            locked(&stream).take_burst(self.now_ms());
            self.stand_untold()
        }

        fn find(&self, time: f64, read: fn(&Heard, f64) -> Option<f32>) -> f32 {
            let streams = locked(&self.streams);
            let mut sounding = streams
                .iter()
                .filter_map(|stream| read(&locked(stream), time));
            sounding.find(|sample| *sample != 0.0).unwrap_or(0.0)
        }

        fn at(&self, time: f64) -> f32 {
            self.find(time, Heard::at)
        }

        fn meant(&self, time: f64) -> f32 {
            self.find(time, Heard::meant)
        }

        fn wait_sound(&self) {
            self.wait_until("the song sounds", || self.at(self.now_ms()) != 0.0);
        }
    }

    trait Scene: 'static {
        const REST: Option<Duration>;

        const SETTLES: Duration;

        fn stage() -> &'static Stage;
    }

    struct Fake<S: Scene> {
        heard: Arc<Mutex<Heard>>,
        granted: Granted,
        scene: PhantomData<S>,
    }

    impl<S: Scene> Output for Fake<S> {
        type Attempt = usize;

        const ATTEMPTS: &'static [usize] = &[0, 1];

        const REST: Option<Duration> = S::REST;

        const SETTLES: Duration = S::SETTLES;

        fn clock_nanos() -> i64 {
            S::stage().time.read_by_the_engine()
        }

        fn open(
            _: usize,
            _: Option<&str>,
            audio: AudioThread,
            failure: Failure,
        ) -> Result<Self, String> {
            let stage = S::stage();
            stage.time.keep_the_output(OPENS_IN);
            let next = locked(&stage.script).pop_front();
            let kind = next.unwrap_or_else(|| *locked(&stage.rest));
            let heard = Arc::new(Mutex::new(Heard {
                audio,
                kind,
                delay: *locked(&stage.delay),
                ahead: AHEAD,
                opened: stage.now_ms(),
                lost: f64::INFINITY,
                stood: None,
                held: false,
                rested: false,
                moved: false,
                samples: Vec::new(),
                written: Vec::new(),
            }));
            locked(&stage.streams).push(Arc::clone(&heard));
            let dies_of = match kind {
                Kind::Dies => Some(LOST),
                Kind::Vanishes | Kind::Fails => Some(GONE),
                Kind::Placed | Kind::Placeless | Kind::Brief => None,
            };
            if let Some(code) = dies_of {
                locked(&heard).lost = 0.0;
                failure.report(code);
            }
            if kind == Kind::Fails {
                return Err("no device".to_owned());
            }
            if kind == Kind::Brief {
                stage.report_after(Duration::from_millis(60), failure.clone());
            }
            *locked(&stage.failure) = Some(failure);
            Ok(Self {
                heard,
                granted: Granted {
                    path: "fake".to_owned(),
                    device_id: None,
                    burst_frames: 96,
                    buffer_frames: 192,
                    capacity_frames: 960,
                    untold_frames: 0,
                    processed: false,
                },
                scene: PhantomData,
            })
        }

        fn describe_failure(code: NonZeroI32) -> String {
            format!("lost with {code}")
        }

        fn change(&self, code: NonZeroI32) -> DeviceChange {
            if code == GONE {
                return DeviceChange::Gone;
            }
            *locked(&S::stage().change)
        }

        fn change_unopened(code: NonZeroI32) -> DeviceChange {
            if code == GONE {
                DeviceChange::Gone
            } else {
                DeviceChange::Unknown
            }
        }

        fn moved(&self) -> Option<(String, DeviceChange)> {
            let moved = locked(&self.heard).moved;
            moved.then(|| ("moved".to_owned(), DeviceChange::TakenOver))
        }

        fn granted(&self) -> &Granted {
            &self.granted
        }

        fn is_bluetooth(&self) -> bool {
            S::stage().bluetooth.load(Ordering::SeqCst)
        }

        #[expect(
            clippy::cast_possible_truncation,
            reason = "the frames of a test are few"
        )]
        fn position(&self) -> Option<Position> {
            let mut heard = locked(&self.heard);
            let time = S::stage().time.now();
            let time_ms = milliseconds_of(time);
            let now = heard.stood.unwrap_or(time);
            let bluetooth = S::stage().bluetooth.load(Ordering::SeqCst);
            let ahead = S::REST
                .filter(|_| !bluetooth)
                .map_or(0.0, |_| heard.delay / FRAMES_PER_MS * 1_000_000.0);
            let nanos = now + ahead as i64;
            let opened = heard.opened * 1_000_000.0;
            let starts = time_ms - heard.opened < STARTS_EARLY_MS;
            let first = if starts {
                *locked(&S::stage().starts_early)
            } else {
                0.0
            };
            let uneven = *locked(&S::stage().uneven);
            let aside = if heard.stood.is_some() {
                uneven
            } else {
                -uneven
            };
            let early = first + aside + *locked(&S::stage().early) - heard.delay;
            let passed = (float(nanos) - opened) / 1_000_000.0 * FRAMES_PER_MS;
            let frame = if bluetooth {
                (passed - heard.delay).max(passed.min(MIXER_TOLD) - MIXER_DELAY)
            } else {
                passed + early
            };
            let written = i64::try_from(heard.samples.len()).ok()?;
            let placed = matches!(heard.kind, Kind::Placed | Kind::Brief) && frame >= 0.0;
            let meanwhile = S::stage().plays_meanwhile.load(Ordering::SeqCst);
            if placed && meanwhile && heard.is_silent() {
                (0..MEANWHILE).for_each(|_| heard.take_burst(time_ms));
            }
            placed.then_some(Position {
                frame: frame as i64,
                nanos,
                written,
                written_nanos: now,
            })
        }

        fn underruns(&self) -> i32 {
            0
        }

        fn widen(&mut self) -> Result<(), String> {
            Ok(())
        }

        fn rest(self) {
            locked(&self.heard).rested = true;
        }
    }

    impl<S: Scene> Drop for Fake<S> {
        fn drop(&mut self) {
            let now = S::stage().now_ms();
            let mut heard = locked(&self.heard);
            heard.lost = heard.lost.min(now);
        }
    }

    #[derive(Default)]
    struct Saw {
        read: AtomicU64,
    }

    impl Saw {
        fn wait_loaded(&self) {
            let began = Instant::now();
            while self.read.load(Ordering::SeqCst) < LOADED_BYTES {
                assert!(began.elapsed() < STUCK, "the song is not loaded");
                thread::sleep(Duration::from_millis(1));
            }
        }
    }

    impl Masters for Saw {
        fn read(&self, _: &Blob, from: u64, to: Option<u64>) -> Result<Vec<u8>, BoxedError> {
            let until = to.ok_or("a page of a take has an end")?;
            let [first, last] = [from, until].map(|byte| (byte - 44) / 2);
            let turn = u64::try_from(TURN)?;
            let floor = u64::try_from(FLOOR)?;
            let samples: Result<Vec<i16>, _> = (first..last)
                .map(|frame| i16::try_from(floor + frame % turn))
                .collect();
            self.read.fetch_max(until, Ordering::SeqCst);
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

    fn is_stop(event: &[f64]) -> bool {
        let ack = f64::from(PlayerEventKind::Ack as u8);
        matches!(event, [kind, _, playing, ..] if kind.total_cmp(&ack).is_eq() && *playing == 0.0)
    }

    struct Report {
        at: f64,
        clocks_before: usize,
    }

    struct Seen {
        stage: &'static Stage,
        failures: Mutex<Vec<String>>,
        reports: Mutex<Vec<Report>>,
        closures: Mutex<Vec<String>>,
        lines: Mutex<Vec<(f64, Line)>>,
        stops: Mutex<Vec<f64>>,
        clocks: Mutex<Vec<(f64, Clock)>>,
        held_clock: Mutex<Option<(mpsc::Sender<()>, mpsc::Receiver<()>)>>,
    }

    impl Seen {
        fn on(stage: &'static Stage) -> Self {
            Self {
                stage,
                failures: Mutex::default(),
                reports: Mutex::default(),
                closures: Mutex::default(),
                lines: Mutex::default(),
                stops: Mutex::default(),
                clocks: Mutex::default(),
                held_clock: Mutex::default(),
            }
        }
    }

    impl Page for Seen {
        fn events(&self, posted: &[f64]) {
            let mut left = posted;
            while let Some(length) = words::event_length(left) {
                let (event, rest) = left.split_at(length);
                let at = self.stage.now_ms();
                let line = Line::read(event).map(|line| (at, line));
                locked(&self.lines).extend(line);
                locked(&self.stops).extend(is_stop(event).then_some(at));
                left = rest;
            }
        }

        fn failed(&self, reason: &str) {
            locked(&self.failures).push(reason.to_owned());
        }

        fn clock(&self, clock: &Clock) {
            let held = locked(&self.held_clock).take();
            if let Some((holding, released)) = held {
                self.stage.excuse_the_messenger();
                holding.send(()).expect("the test waits for a clock");
                released.recv().expect("the test lets the clock go");
            }
            locked(&self.clocks).push((self.stage.now_ms(), *clock));
        }

        fn reopened(&self, _: &str) {
            locked(&self.reports).push(Report {
                at: self.stage.now_ms(),
                clocks_before: locked(&self.clocks).len(),
            });
        }

        fn closed(&self, reason: &str) {
            locked(&self.closures).push(reason.to_owned());
        }

        fn route_changed(&self, _change: RouteChange) {}

        fn ask(&self, _number: u64) {}

        fn input_level(&self, _level: f64) {}

        fn calibrated(&self, _notice: &Notice, _: Option<f64>) {}
    }

    fn last_before<T: Copy>(told: &[(f64, T)], time: f64) -> Option<T> {
        let count = told.partition_point(|(at, _)| *at <= time);
        told[..count].last().map(|(_, found)| *found)
    }

    fn read_ms(clock: &Clock) -> f64 {
        float(clock.nanos) / 1_000_000.0
    }

    impl Seen {
        fn cursor(&self, time: f64, late: f64) -> Option<f64> {
            let line = last_before(&locked(&self.lines), time + late)?;
            let clock = last_before(&locked(&self.clocks), time + late)?;
            let since = time - read_ms(&clock);
            let running = clock.frame + since * FRAMES_PER_MS;
            let heard = clock.stand.map_or(running, |stand| running.min(stand));
            let passed = heard.max(line.start_output_frame) - line.output_frame;
            let extrapolated = if line.output_frame > line.start_output_frame {
                passed.clamp(-250.0 * FRAMES_PER_MS, 250.0 * FRAMES_PER_MS)
            } else {
                0.0
            };
            Some((line.frame + extrapolated * line.rate).min(line.end_frame))
        }

        fn hears_of_the_return_first(&self, stage: &Stage) {
            let streams = locked(&stage.streams);
            let opened = locked(streams.last().expect("an output is open")).opened;
            let told = locked(&self.reports)[0].clocks_before;
            let clocks = locked(&self.clocks);
            let mut sides = clocks
                .iter()
                .enumerate()
                .map(|(index, (_, clock))| (read_ms(clock) > opened, index >= told));
            let parted = sides.all(|(next, later)| next == later);
            assert!(parted, "a clock on the wrong side of the return");
        }

        fn step_at_the_return(&self) -> f64 {
            let next = locked(&self.reports)[0].clocks_before;
            let clocks = locked(&self.clocks);
            let [old, new] = [next - 1, next].map(|index| clocks[index].1);
            new.frame - old.frame - (read_ms(&new) - read_ms(&old)) * FRAMES_PER_MS
        }

        fn told_since(&self, since: f64, tells: impl Fn(&Clock) -> bool) -> Option<f64> {
            let clocks = locked(&self.clocks);
            let read_since = |clock: &Clock| read_ms(clock) >= since;
            let told = clocks
                .iter()
                .find(|(at, clock)| *at >= since && read_since(clock) && tells(clock));
            told.map(|(at, _)| *at)
        }

        fn stand_told(&self, since: f64) -> Option<f64> {
            self.told_since(since, |clock| {
                clock.stand.is_some_and(|stand| stand <= clock.frame)
            })
        }

        fn describe_stand(&self, since: f64) -> String {
            self.stand_told(since).map_or_else(
                || "never told".to_owned(),
                |at| format!("told at {:.0} ms", at - since),
            )
        }

        fn describe_start(&self, stage: &Stage, play: Range<f64>, sound: f64) -> String {
            let moving = locked(&self.lines)
                .iter()
                .find(|(at, line)| {
                    play.contains(at)
                        && line.rate > 0.0
                        && line.output_frame > line.start_output_frame
                })
                .map_or_else(|| "none".to_owned(), |(at, _)| format!("{:.2}", at - sound));
            let offset = |clock: &Clock| clock.frame / FRAMES_PER_MS - read_ms(clock);
            let steps: Vec<_> = locked(&self.clocks)
                .array_windows()
                .filter(|[(before, old), (at, new)]| {
                    play.contains(before) && play.contains(at) && old.opening == new.opening
                })
                .map(|[(_, old), (at, new)]| (at - sound, offset(new) - offset(old)))
                .collect();
            let samples = || milliseconds(sound, sound + CLOCK_PERIOD_MS);
            let silent = samples().filter(|time| stage.meant(*time) == 0.0).count();
            let late = samples()
                .filter(|time| stage.meant(*time) != 0.0 && stage.at(*time) == 0.0)
                .count();
            format!(
                "first moving line {moving}, clock steps (arrival, shift) {steps:.2?} in ms from sound, \
                 first {CLOCK_PERIOD_MS} ms at 1 ms intervals, {silent} zero, {late} late"
            )
        }

        fn wait_reopened(&self) {
            self.stage
                .wait_until("the sound is back", || !locked(&self.reports).is_empty());
        }
    }

    struct Engine {
        native: Native,
        stage: &'static Stage,
    }

    impl Deref for Engine {
        type Target = Native;

        fn deref(&self) -> &Native {
            &self.native
        }
    }

    impl Drop for Engine {
        fn drop(&mut self) {
            self.stage.time.change(|turns| turns.over = true);
        }
    }

    fn start<S: Scene>(delay: f64) -> (Engine, Arc<Seen>) {
        let stage = S::stage();
        *locked(&stage.delay) = delay;
        let seen = Arc::new(Seen::on(stage));
        let page = Arc::clone(&seen) as Arc<dyn Page>;
        let before = stage.opened();
        let saw = Arc::new(Saw::default());
        let masters = Arc::clone(&saw) as Arc<dyn Masters>;
        let started = thread::scope(|scope| {
            let starting = scope.spawn(|| Native::start::<Fake<S>>(masters, page, None, None));
            stage.pass_while(starting)
        });
        let native = Engine {
            native: started.expect("an attempt plays"),
            stage,
        };
        stage.expect_the_messenger();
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
                    sound: Sound::Stored(Blob::Piece {
                        blob: "saw".to_owned(),
                    }),
                    layout: StemLayout {
                        frame_count: length,
                        page_starts: (0..length).step_by(PAGE).collect(),
                    },
                    piece: Piece {
                        song_start: 0.0,
                        tempo: 1.0,
                        transpose: 0,
                        octave: 0,
                        gain_db: 0.0,
                        correction_db: 0.0,
                        take: 0,
                        moved: 0.0,
                        track: 3,
                        frame_count: SONG,
                    },
                    sounding: true,
                }],
                resident_pages: 200,
            })
            .expect("the song is mounted");
        saw.wait_loaded();
        stage.pass(Duration::from_millis(100));
        let opened = stage.opened() - before;
        let rests = S::REST == Some(Duration::ZERO);
        let latency = if rests { 0.0 } else { delay + AHEAD };
        assert_eq!(opened == 0, rests, "a rest opens nothing");
        let play = f64::from(PlayerCommandKind::Play as u8);
        native
            .command(&[play, 1.0, 1.0, latency, 0.0, 0.0])
            .expect("the play is sent");
        stage.wait_sound();
        stage.pass(Duration::from_millis(300));
        (native, seen)
    }

    fn nearest_turn(sample: f32, near: f64) -> f64 {
        let turn = frames(TURN);
        let place = f64::from(sample) * 32_768.0 - frames(FLOOR);
        place + ((near - place) / turn).round() * turn
    }

    fn is_heard(sample: f32, cursor: f64) -> bool {
        is_heard_within(CLOSE, sample, cursor)
    }

    fn is_heard_within(close: f64, sample: f32, cursor: f64) -> bool {
        sample == 0.0 || (cursor - nearest_turn(sample, cursor)).abs() < close
    }

    macro_rules! scene {
        ($name:ident) => {
            scene!($name, None);
        };
        ($name:ident, $rest:expr) => {
            scene!($name, $rest, Duration::ZERO);
        };
        ($name:ident, $rest:expr, $settles:expr) => {
            struct $name;

            impl Scene for $name {
                const REST: Option<Duration> = $rest;

                const SETTLES: Duration = $settles;

                fn stage() -> &'static Stage {
                    static STAGE: Stage = Stage::new();
                    &STAGE
                }
            }
        };
    }

    struct Return {
        stage: &'static Stage,
        close: f64,
        delay: f64,
        lost: f64,
        back: f64,
    }

    impl Return {
        fn beside(&self, time: f64, cursor: f64) -> bool {
            let first = self.back + 8.0;
            let sample = self.stage.at(time);
            if time <= self.lost || time >= first {
                return is_heard_within(self.close, sample, cursor);
            }
            let start = nearest_turn(self.stage.meant(first), cursor) - 8.0 * FRAMES_PER_MS;
            (cursor - start).abs() < CLOSE + self.delay + AHEAD
        }
    }

    struct Cursors {
        times: Vec<f64>,
        late: Vec<Vec<f64>>,
    }

    impl Cursors {
        fn read(seen: &Seen, from: f64, until: f64) -> Self {
            let times: Vec<f64> = milliseconds(from, until).collect();
            let read = |late: f64| {
                let cursor = |time: &f64| seen.cursor(*time, late).unwrap_or(f64::NAN);
                times.iter().map(cursor).collect()
            };
            let late = MESSAGES_LATE.map(read).into();
            Self { times, late }
        }

        fn judge(&self, zero: f64, beside: impl Fn(f64, f64) -> bool) -> Result<(), String> {
            let steps = self
                .late
                .iter()
                .filter_map(|cursors| self.step_back(cursors));
            let back = steps
                .min_by(|(_, one), (_, other)| one.total_cmp(other))
                .filter(|(_, size)| *size > BACK)
                .map(|(time, size)| (size / FRAMES_PER_MS, time - zero));
            let follows = |index: usize, time: f64| {
                let mut cursors = self.late.iter().map(|found| found[index]);
                cursors.any(|cursor| beside(time, cursor))
            };
            let mut times = self.times.iter().copied().enumerate();
            let away = times
                .find(|(index, time)| !follows(*index, *time))
                .map(|(_, time)| time - zero);
            match (back, away) {
                (None, None) => Ok(()),
                (Some((size, at)), None) => Err(format!("{size:.1} ms back at {at:.0} ms")),
                (None, Some(at)) => Err(format!("away from the sound at {at:.0} ms")),
                (Some((size, at)), Some(from)) => Err(format!(
                    "{size:.1} ms back at {at:.0} ms, away from the sound at {from:.0} ms"
                )),
            }
        }

        fn step_back(&self, cursors: &[f64]) -> Option<(f64, f64)> {
            let mut highest = f64::NEG_INFINITY;
            let told = self.times.iter().zip(cursors);
            told.filter(|(_, cursor)| !cursor.is_nan())
                .map(|(time, cursor)| {
                    highest = highest.max(*cursor);
                    (*time, highest - cursor)
                })
                .max_by(|(_, one), (_, other)| one.total_cmp(other))
        }
    }

    fn milliseconds(from: f64, until: f64) -> impl Iterator<Item = f64> {
        let times = (0..).map(move |passed| from + f64::from(passed));
        times.take_while(move |time| *time < until)
    }

    fn follow_the_cursor<S: Scene>(delay: f64, next_delay: f64) -> f64 {
        follow_the_cursor_over::<S>(delay, next_delay, Stage::lose)
    }

    fn follow_the_cursor_over<S: Scene>(
        delay: f64,
        next_delay: f64,
        end_output: fn(&Stage) -> f64,
    ) -> f64 {
        follow_the_cursor_within::<S>(CLOSE, delay, next_delay, end_output)
    }

    fn follow_the_cursor_within<S: Scene>(
        close: f64,
        delay: f64,
        next_delay: f64,
        end_output: fn(&Stage) -> f64,
    ) -> f64 {
        let stage = S::stage();
        let (native, seen) = start::<S>(delay);
        *locked(&stage.delay) = next_delay;
        let lost = end_output(stage);
        seen.wait_reopened();
        stage.pass(Duration::from_millis(900));
        let until = stage.now_ms() - 100.0;
        drop(native);
        seen.hears_of_the_return_first(stage);

        let back = milliseconds(lost + 1.0, until)
            .find(|time| stage.meant(*time) != 0.0)
            .expect("the sound is back");
        let found = Return {
            stage,
            close,
            delay,
            lost,
            back,
        };
        let judged = Cursors::read(&seen, lost - 100.0, until)
            .judge(lost, |time, cursor| found.beside(time, cursor));
        assert_eq!(
            judged,
            Ok(()),
            "the loss at 0, the sound at {}, a stand {}\n{}",
            back - lost,
            seen.describe_stand(lost),
            seen.describe_start(stage, locked(&seen.reports)[0].at..until, back)
        );
        back - lost
    }

    scene!(Passing);

    #[test]
    fn keeps_the_cursor_with_the_sound_over_a_loss_and_an_attempt_passed_over() {
        locked(&Passing::stage().script).extend([Kind::Placed, Kind::Placeless, Kind::Placed]);
        let silent = follow_the_cursor::<Passing>(DELAY, DELAY);
        assert!(silent > 500.0, "the first attempt waits for a position");
    }

    scene!(Switched);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_that_took_over() {
        *locked(&Switched::stage().change) = DeviceChange::TakenOver;
        follow_the_cursor::<Switched>(DELAY, DELAY);
    }

    scene!(Later);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_of_a_greater_delay() {
        follow_the_cursor::<Later>(DELAY, 9.0 * DELAY);
    }

    fn connect_bluetooth(stage: &Stage) -> f64 {
        stage.bluetooth.store(true, Ordering::SeqCst);
        stage.lose()
    }

    scene!(
        Connected,
        Some(Duration::from_secs(1)),
        Duration::from_millis(200)
    );

    #[test]
    fn starts_the_cursor_once_with_the_sound_on_bluetooth_headphones_that_take_over() {
        *locked(&Connected::stage().change) = DeviceChange::TakenOver;
        follow_the_cursor_within::<Connected>(
            2.0 * CLOSE,
            DELAY,
            BLUETOOTH_DELAY,
            connect_bluetooth,
        );
    }

    scene!(
        Reconnected,
        Some(Duration::from_secs(1)),
        Duration::from_millis(200)
    );

    #[test]
    fn starts_the_cursor_by_the_delay_the_last_bluetooth_headphones_had() {
        let stage = Reconnected::stage();
        *locked(&stage.change) = DeviceChange::TakenOver;
        stage.bluetooth.store(true, Ordering::SeqCst);
        follow_the_cursor::<Reconnected>(BLUETOOTH_DELAY, BLUETOOTH_DELAY);
    }

    scene!(
        Quick,
        Some(Duration::from_secs(1)),
        Duration::from_millis(200)
    );

    #[test]
    fn follows_bluetooth_headphones_of_a_short_delay_in_the_end() {
        let stage = Quick::stage();
        let (native, seen) = start::<Quick>(DELAY);
        *locked(&stage.delay) = 2.0 * DELAY;
        connect_bluetooth(stage);
        seen.wait_reopened();
        stage.pass(Duration::from_millis(1_400));
        let until = stage.now_ms() - 100.0;
        drop(native);
        let from = until - 200.0;
        let sounds = milliseconds(from, until).any(|time| stage.at(time) != 0.0);
        assert!(sounds, "the song is silent on the headphones");
        let judged = Cursors::read(&seen, from, until)
            .judge(until, |time, cursor| is_heard(stage.at(time), cursor));
        assert_eq!(judged, Ok(()), "the song from -200");
    }

    scene!(Sooner);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_of_a_smaller_delay() {
        follow_the_cursor::<Sooner>(9.0 * DELAY, DELAY);
    }

    scene!(Untold);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_an_output_that_stood_untold_before_another_took_over() {
        *locked(&Untold::stage().change) = DeviceChange::TakenOver;
        follow_the_cursor_over::<Untold>(DELAY, 9.0 * DELAY, Stage::stand_untold);
    }

    scene!(Moved);

    #[test]
    fn keeps_the_cursor_with_the_sound_on_the_output_the_system_moved_the_stream_to() {
        follow_the_cursor_over::<Moved>(9.0 * DELAY, DELAY, Stage::move_output);
    }

    scene!(Overtaken);

    #[test]
    fn tells_no_clock_of_the_old_output_after_the_return() {
        let stage = Overtaken::stage();
        let (native, seen) = start::<Overtaken>(9.0 * DELAY);
        *locked(&stage.delay) = DELAY;
        let (holding, held) = mpsc::channel();
        let (letting, released) = mpsc::channel();
        *locked(&seen.held_clock) = Some((holding, released));
        stage.wait_until("a clock of the old output is held", || {
            held.try_recv().is_ok()
        });
        stage.lose();
        stage.wait_sound();
        stage.expect_the_messenger();
        letting.send(()).expect("the page still holds the clock");
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        drop(native);
        seen.hears_of_the_return_first(stage);
    }

    scene!(Stepping);

    #[test]
    fn tells_the_page_at_once_of_a_clock_that_left_its_line() {
        let stage = Stepping::stage();
        let (native, seen) = start::<Stepping>(DELAY);
        let line = |clock: &Clock| clock.frame - read_ms(clock) * FRAMES_PER_MS;
        let count = || locked(&seen.clocks).len();
        let comes_before_its_turn = |early: f64| {
            let regular = count();
            stage.wait_until("the next clock is told", || count() > regular);
            *locked(&stage.early) = early;
            let gap = || {
                locked(&seen.clocks)[regular..]
                    .windows(2)
                    .find(|pair| (line(&pair[1].1) - line(&pair[0].1)).abs() > FRAMES_PER_MS)
                    .map(|pair| pair[1].0 - pair[0].0)
            };
            stage.wait_until("the page has the moved clock", || gap().is_some());
            gap().is_some_and(|passed| passed < CLOCK_PERIOD_MS)
        };
        let mut told_at_once = [false; 2];
        for _ in 0..20 {
            if told_at_once == [true; 2] {
                break;
            }
            for (found, early) in told_at_once.iter_mut().zip([960.0, 0.0]) {
                *found |= comes_before_its_turn(early);
            }
        }
        drop(native);
        assert_eq!(
            told_at_once, [true; 2],
            "a clock that moved ahead or back comes only in its turn"
        );
    }

    scene!(Meanwhile);

    #[test]
    fn counts_the_silence_that_an_output_plays_while_it_is_asked_for_its_place() {
        let stage = Meanwhile::stage();
        let (native, seen) = start::<Meanwhile>(DELAY);
        stage.plays_meanwhile.store(true, Ordering::SeqCst);
        stage.lose();
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        drop(native);
        seen.hears_of_the_return_first(stage);
        let step = seen.step_at_the_return();
        assert!(step.abs() < BACK, "the song's clock steps by {step} frames");
    }

    fn rest_and_play<S: Scene>(delay: f64, starts_early: f64) {
        let stage = S::stage();
        let from = stage.now_ms();
        let (native, seen) = start::<S>(delay);
        let remote = native.remote();
        let paused = stage.now_ms();
        remote.pause().expect("the pause is sent");
        let first = Arc::clone(&locked(&stage.streams)[0]);
        stage.wait_until("the output is closed", || locked(&first).lost.is_finite());
        *locked(&stage.starts_early) = starts_early;
        stage.pass(Duration::from_millis(300));
        assert_eq!(stage.opened(), 1);
        let pressed = stage.now_ms();
        remote.play().expect("the play is sent");
        stage.wait_until("the output opens", || stage.opened() == 2);
        stage.wait_sound();
        let back = stage.now_ms();
        stage.pass(Duration::from_millis(400));
        let until = stage.now_ms() - 50.0;
        drop(native);

        let held = locked(&first);
        assert!(held.rested, "the output closed as a lost one");
        let last = held.samples.iter().rposition(|sample| *sample != 0.0);
        let sounded = frames(last.expect("the song sounded")) + delay;
        assert!(held.opened + sounded / FRAMES_PER_MS < held.lost, "cut off");
        drop(held);
        let began = milliseconds(from, paused)
            .find(|time| stage.meant(*time) != 0.0)
            .expect("the song sounded");
        let settled = |time: f64| (time > began + 20.0 && time < paused) || time > back + 20.0;
        let beside = |time: f64, cursor: f64| {
            if cursor.is_nan() {
                return time <= back + 20.0;
            }
            is_heard(stage.at(time), cursor) || !settled(time)
        };
        let judged = Cursors::read(&seen, from, until).judge(back, beside);
        assert_eq!(
            judged,
            Ok(()),
            "the song from {} to {}, the next from 0\nfirst play, {}",
            began - back,
            paused - back,
            seen.describe_start(stage, from..paused, began)
        );
        let sounds = milliseconds(pressed, until)
            .find(|time| stage.meant(*time) != 0.0)
            .expect("the next song sounded");
        let moved = |time: &f64| {
            let places = seen.cursor(*time, 0.0).zip(seen.cursor(pressed, 0.0));
            places.is_some_and(|(cursor, still)| cursor - still > BACK)
        };
        assert_eq!(
            milliseconds(pressed, sounds)
                .find(moved)
                .map(|time| sounds - time),
            None,
            "the cursor leaves before the sound"
        );
    }

    scene!(Distant, Some(Duration::ZERO));

    #[test]
    fn closes_the_output_after_its_last_sound_where_it_is_heard_much_later() {
        rest_and_play::<Distant>(9.0 * DELAY, 0.0);
    }

    scene!(
        Early,
        Some(Duration::from_secs(1)),
        Duration::from_millis(200)
    );

    #[test]
    fn starts_the_cursor_with_the_sound_though_the_first_positions_after_a_rest_are_early() {
        rest_and_play::<Early>(2.0 * DELAY, EARLY);
    }

    scene!(Nearer, None, Duration::from_millis(200));

    #[test]
    fn follows_an_output_whose_positions_stay_sooner_than_those_of_the_last_one() {
        let stage = Nearer::stage();
        let (native, seen) = start::<Nearer>(9.0 * DELAY);
        *locked(&stage.delay) = DELAY;
        stage.lose();
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        let until = stage.now_ms() - 100.0;
        drop(native);
        let from = until - 150.0;
        let sounds = milliseconds(from, until).any(|time| stage.at(time) != 0.0);
        assert!(sounds, "the song is silent after the return");
        let judged = Cursors::read(&seen, from, until)
            .judge(until, |time, cursor| is_heard(stage.at(time), cursor));
        assert_eq!(judged, Ok(()), "the song from -150");
    }

    scene!(Stopped);

    #[test]
    fn sounds_nothing_on_the_new_stream_after_a_stop_while_the_old_one_was_lost() {
        let stage = Stopped::stage();
        let (native, seen) = start::<Stopped>(DELAY);
        let remote = native.remote();
        stage.lose();
        stage.pass(Duration::from_millis(20));
        let opened = stage.opened();
        remote.pause().expect("the pause is sent");
        seen.wait_reopened();
        stage.pass(Duration::from_millis(100));
        drop(native);
        let lost = Arc::clone(&locked(&stage.streams)[opened - 1]);
        assert!(
            !locked(&lost).rested,
            "a lost output closed as a rested one"
        );
        for stream in &locked(&stage.streams)[opened..] {
            assert!(locked(stream).is_silent());
        }
    }

    fn within_a_turn(passed: f64) -> f64 {
        passed - (passed / frames(TURN)).round() * frames(TURN)
    }

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "the stream was heard for a few seconds"
    )]
    fn last_heard(heard: &Heard) -> f32 {
        let frame = (heard.lost - heard.opened) * FRAMES_PER_MS - heard.delay;
        let written = frames(heard.samples.len());
        heard.samples[frame.min(written) as usize - 1]
    }

    scene!(Unplugged);

    #[test]
    fn stops_where_it_was_heard_for_an_output_that_is_gone_and_plays_on_from_there() {
        let stage = Unplugged::stage();
        *locked(&stage.change) = DeviceChange::Gone;
        let (native, seen) = start::<Unplugged>(9.0 * DELAY);
        let opened = stage.opened();
        stage.lose();
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        let streams = locked(&stage.streams).clone();
        for stream in &streams[opened..] {
            assert!(locked(stream).is_silent());
        }
        let heard = last_heard(&locked(&streams[opened - 1]));
        let line = locked(&seen.lines).last().map(|(_, line)| *line);
        let stood = line.expect("the page sees the playhead");
        assert!(stood.rate == 0.0, "the playhead stands");
        let place = nearest_turn(heard, stood.frame);
        assert!(
            (stood.frame - place).abs() < CLOSE,
            "heard to {place}, stood at {}",
            stood.frame
        );
        assert!(locked(&seen.closures).is_empty());
        assert!(locked(&seen.failures).is_empty());

        native.remote().play().expect("the play is sent");
        stage.wait_sound();
        stage.pass(Duration::from_millis(100));
        drop(native);
        let next = locked(streams.last().expect("an output is open"));
        let sounds = |sample: &f32| *sample != 0.0;
        let first = next
            .samples
            .iter()
            .position(sounds)
            .expect("the song sounds")
            + FADE;
        let passed = f64::from(next.samples[first] - heard) * 32_768.0 - frames(FADE);
        let apart = within_a_turn(passed);
        assert!(apart.abs() < CLOSE, "{apart} frames apart");
    }

    scene!(Deeper);

    #[test]
    fn stops_a_gone_output_where_the_sound_stopped_after_it_took_more_ahead() {
        let stage = Deeper::stage();
        *locked(&stage.change) = DeviceChange::Gone;
        let (native, seen) = start::<Deeper>(9.0 * DELAY);
        let opened = stage.opened();
        locked(&stage.last_stream()).ahead += 20.0 * FRAMES_PER_MS;
        stage.pass(Duration::from_millis(200));
        stage.lose();
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        drop(native);
        let heard = last_heard(&locked(&locked(&stage.streams)[opened - 1]));
        let line = locked(&seen.lines).last().map(|(_, line)| *line);
        let stood = line.expect("the page sees the playhead");
        assert!(stood.rate == 0.0, "the playhead stands");
        let apart = stood.frame - nearest_turn(heard, stood.frame);
        let ms = apart / FRAMES_PER_MS;
        assert!(apart.abs() < BACK, "stood {ms:+.1} ms from the sound");
    }

    fn stop_where_the_sound_stood<S: Scene>(stand: impl Fn(&Stage) -> f64, judged_before: f64) {
        let stage = S::stage();
        *locked(&stage.change) = DeviceChange::Gone;
        let (native, seen) = start::<S>(9.0 * DELAY);
        let opened = stage.opened();
        let lost = stand(stage);
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        let until = stage.now_ms() - 100.0;
        drop(native);
        let heard = last_heard(&locked(&locked(&stage.streams)[opened - 1]));
        let beside = |time: f64, cursor: f64| {
            let sample = if time <= lost { stage.at(time) } else { heard };
            is_heard(sample, cursor)
        };
        let judged = Cursors::read(&seen, lost - judged_before, until).judge(lost, beside);
        let described = seen.describe_stand(lost);
        assert_eq!(
            judged,
            Ok(()),
            "the sound stood at 0, its stand {described}"
        );
        let told = seen.stand_told(lost).expect("no clock stands") - lost;
        assert!(told <= STAND_SEEN_MS + TOLD_IN_MS, "the stand {described}");
    }

    scene!(Silenced);

    #[test]
    fn stops_the_cursor_where_the_sound_stood_on_an_output_that_was_gone_untold() {
        stop_where_the_sound_stood::<Silenced>(Stage::stand_untold, 100.0);
    }

    fn stand_late(late: u64) -> impl Fn(&Stage) -> f64 {
        move |stage| stage.stand_untold_late(Duration::from_millis(late))
    }

    scene!(LateBy12);

    #[test]
    fn stops_where_the_sound_stood_though_the_last_ask_came_12_ms_late() {
        stop_where_the_sound_stood::<LateBy12>(stand_late(12), 0.0);
    }

    scene!(LateBy20);

    #[test]
    fn stops_where_the_sound_stood_though_the_last_ask_came_20_ms_late() {
        stop_where_the_sound_stood::<LateBy20>(stand_late(20), 0.0);
    }

    scene!(LateBy40);

    #[test]
    fn stops_where_the_sound_stood_though_the_last_ask_came_40_ms_late() {
        stop_where_the_sound_stood::<LateBy40>(stand_late(40), 0.0);
    }

    scene!(Uneven);

    #[test]
    fn stops_where_the_sound_stood_though_the_output_tells_its_place_unevenly() {
        *locked(&Uneven::stage().uneven) = 40.0;
        stop_where_the_sound_stood::<Uneven>(stand_late(12), 0.0);
    }

    const HELD: Duration = Duration::from_millis(20);

    scene!(HeldWhilePlaying);

    #[test]
    fn keeps_the_cursor_with_the_sound_through_the_silence_of_a_held_lock() {
        let stage = HeldWhilePlaying::stage();
        let (native, seen) = start::<HeldWhilePlaying>(9.0 * DELAY);
        stage.pass(Duration::from_millis(300));
        let held = stage.now_ms();
        stage.hold_the_lock();
        stage.pass(Duration::from_millis(500));
        let until = stage.now_ms() - 100.0;
        drop(native);
        let heard = milliseconds(held + 100.0, held + 400.0);
        let silent = heard.filter(|time| stage.meant(*time) == 0.0).count();
        assert!(silent > 10, "the held lock left {silent} ms of silence");
        let sounds = |time: &f64| stage.meant(*time) != 0.0;
        let silent_from = milliseconds(held, until).find(|time| !sounds(time));
        let resumed = milliseconds(silent_from.unwrap_or(until), until).find(sounds);
        let silence = silent_from
            .zip(resumed)
            .expect("the sound comes back after the held lock");
        let judged = Cursors::read(&seen, held - 100.0, until)
            .judge(held, |time, cursor| is_heard(stage.at(time), cursor));
        assert_eq!(judged, Ok(()), "the lock held from 0");
        let goes_on = |clock: &Clock| clock.stand.is_none_or(|stand| stand > clock.frame);
        let told = seen.told_since(silence.0 + 1.0, goes_on);
        let back = told.expect("the sound is told to go on") - silence.1;
        assert!(back <= TOLD_IN_MS, "the sound back told in {back:.0} ms");
    }

    impl Stage {
        fn hold_the_lock(&self) {
            let audio = locked(&self.last_stream()).audio.clone();
            audio.while_held(|| self.pass(HELD));
        }
    }

    fn stand_after_a_held_lock(stage: &Stage) -> f64 {
        stage.hold_the_lock();
        stage.stand_untold()
    }

    scene!(HeldBeforeTheStand);

    #[test]
    fn stops_where_the_sound_stood_though_the_lock_was_held_just_before() {
        stop_where_the_sound_stood::<HeldBeforeTheStand>(stand_after_a_held_lock, 100.0);
    }

    scene!(Pulled);

    #[test]
    fn tells_the_page_of_the_stop_before_another_output_opens() {
        let stage = Pulled::stage();
        *locked(&stage.change) = DeviceChange::Gone;
        let (native, seen) = start::<Pulled>(DELAY);
        let opened = stage.opened();
        let lost = stage.lose();
        seen.wait_reopened();
        drop(native);
        let next = locked(&locked(&stage.streams)[opened]).opened;
        let stops = locked(&seen.stops);
        let after = stops.iter().copied().find(|at| *at >= lost);
        let told = after.expect("the page hears of the stop");
        assert!(
            told < next,
            "told at {told} ms, the next output at {next} ms"
        );
    }

    impl Stage {
        fn assert_silent_from(&self, opening: usize) {
            for stream in &locked(&self.streams)[opening..] {
                assert!(locked(stream).is_silent());
            }
        }
    }

    impl Seen {
        fn stopped_since(&self, time: f64) -> bool {
            locked(&self.stops).iter().any(|at| *at > time)
        }
    }

    fn rest_then_play<S: Scene>(next: Kind) -> (Engine, Arc<Seen>, usize) {
        let stage = S::stage();
        let (native, seen) = start::<S>(DELAY);
        native.remote().pause().expect("the pause is sent");
        let last = locked(&stage.streams).last().map(Arc::clone);
        let stream = last.expect("an output is open");
        stage.wait_until("the output is closed", || locked(&stream).lost.is_finite());
        let opened = stage.opened();
        locked(&stage.script).push_back(next);
        native.remote().play().expect("the play is sent");
        stage.wait_until("the output opens", || stage.opened() > opened);
        (native, seen, opened)
    }

    fn play_into_a_vanishing_output<S: Scene>(next: Kind) -> usize {
        let stage = S::stage();
        let (native, seen, opened) = rest_then_play::<S>(next);
        let vanished = stage.now_ms();
        stage.pass(Duration::from_millis(600));
        stage.assert_silent_from(opened);
        assert!(seen.stopped_since(vanished - 100.0), "the page hears it");
        let tried = stage.opened() - opened;
        native.remote().play().expect("the play is sent");
        stage.wait_sound();
        drop(native);
        tried
    }

    scene!(Vanishing, Some(Duration::ZERO));

    #[test]
    fn plays_nowhere_when_the_output_vanishes_while_a_play_opens_it() {
        let tried = play_into_a_vanishing_output::<Vanishing>(Kind::Vanishes);
        assert_eq!(tried, 1, "an output opens for no song");
    }

    scene!(Rested, Some(Duration::from_millis(400)));

    #[test]
    fn plays_nowhere_when_the_output_vanishes_while_a_play_after_a_rest_opens_it() {
        play_into_a_vanishing_output::<Rested>(Kind::Vanishes);
    }

    scene!(Failing, Some(Duration::ZERO));

    #[test]
    fn plays_nowhere_when_the_output_vanishes_and_its_opening_fails() {
        let tried = play_into_a_vanishing_output::<Failing>(Kind::Fails);
        assert_eq!(tried, 1, "an output opens for no song");
    }

    scene!(Chosen, Some(Duration::ZERO));

    #[test]
    fn follows_an_output_that_took_over_while_a_play_opened_the_other() {
        let stage = Chosen::stage();
        *locked(&stage.change) = DeviceChange::TakenOver;
        let (native, _, opened) = rest_then_play::<Chosen>(Kind::Dies);
        stage.wait_sound();
        drop(native);
        assert_eq!(stage.opened() - opened, 2);
    }

    scene!(Handed);

    #[test]
    fn stops_when_the_output_that_took_over_vanishes_while_it_opens() {
        let stage = Handed::stage();
        *locked(&stage.change) = DeviceChange::TakenOver;
        let (native, seen) = start::<Handed>(DELAY);
        let opened = stage.opened();
        locked(&stage.script).push_back(Kind::Vanishes);
        stage.lose();
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        stage.assert_silent_from(opened);
        native.remote().play().expect("the play is sent");
        stage.wait_sound();
        drop(native);
    }

    scene!(Overwritten);

    #[test]
    fn stops_for_an_output_that_is_gone_whatever_is_told_after_it() {
        let stage = Overwritten::stage();
        let (native, seen) = start::<Overwritten>(DELAY);
        let opened = stage.opened();
        stage.lose_with(&[GONE, LOST]);
        seen.wait_reopened();
        stage.pass(Duration::from_millis(300));
        drop(native);
        stage.assert_silent_from(opened);
    }

    fn frames_between(old: &[f32], new: &[f32]) -> f64 {
        let sounds = |sample: &f32| *sample != 0.0;
        let last = old.iter().rposition(sounds).expect("the song sounded") - FADE;
        let first = new.iter().position(sounds).expect("the song sounds") + FADE;
        let passed = f64::from(new[first] - old[last]) * 32_768.0 - frames(2 * FADE);
        passed - (passed / frames(TURN)).round() * frames(TURN)
    }

    fn lose_every_stream<S: Scene>(kind: Kind) -> [f64; 2] {
        let stage = S::stage();
        let (native, seen) = start::<S>(DELAY);
        let opened = stage.opened();
        *locked(&stage.rest) = kind;
        let lost = stage.lose();
        stage.wait_until("the page is told", || !locked(&seen.closures).is_empty());
        let took = stage.now_ms() - lost;
        assert!(stage.opened() - opened < 60, "a pause between the attempts");
        let reason = format!("lost with {LOST}");
        let told = locked(&seen.closures).concat();
        assert!(told.starts_with(&format!("{reason}, and then ")), "{told}");
        assert!(told.ends_with(&reason), "{told}");
        assert!(locked(&seen.failures).is_empty());

        *locked(&stage.rest) = Kind::Placed;
        let remote = native.remote();
        remote.play().expect("the play is sent");
        stage.wait_sound();
        stage.pass(Duration::from_millis(100));
        drop(native);
        let streams = locked(&stage.streams);
        let [old, new] = [opened, streams.len()].map(|count| locked(&streams[count - 1]));
        [took, frames_between(&old.samples, &new.samples)]
    }

    scene!(Dying);

    #[test]
    fn goes_on_from_its_place_by_a_play_after_every_stream_opened_and_died_at_once() {
        let [took, passed] = lose_every_stream::<Dying>(Kind::Dies);
        assert!((2_000.0..4_000.0).contains(&took), "{took} ms");
        assert!(
            (0.0..2.0 * frames(QUANTUM)).contains(&passed),
            "{passed} frames of the song passed unheard"
        );
    }

    scene!(Brief);

    #[test]
    fn closes_after_every_stream_sounded_for_a_moment_and_died() {
        let [took, _] = lose_every_stream::<Brief>(Kind::Brief);
        assert!((2_000.0..7_000.0).contains(&took), "{took} ms");
    }
}
