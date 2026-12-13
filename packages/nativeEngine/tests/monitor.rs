#[cfg(test)]
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_possible_wrap,
    clippy::cast_precision_loss,
    clippy::cast_sign_loss,
    reason = "the scene lasts seconds, so its frames are exact in every number type"
)]
mod tests {
    use std::{
        f64::consts::TAU,
        iter::zip,
        ops::Range,
        sync::{
            Arc, Mutex, MutexGuard,
            atomic::{AtomicBool, Ordering},
        },
    };

    use musetric_dsp::{
        loudness::LoudnessMeter,
        microphone::{AndroidBuiltInMicrophone, MicrophoneCurve},
        page_mix::PageShape,
        player::{Command, PlayerCommandKind},
        render::{CHANNELS, STEM_COUNT},
        reverb::Level,
    };
    use musetric_native_engine::{
        Callback, Engine,
        capture::{Read, Reader, Run},
        monitor::{Monitor, MonitorCounts, MonitorOptions, MonitorWatch, monitor},
        monitoring::Listening,
        open,
    };

    #[global_allocator]
    static COUNTED_ALLOCATOR: assert_no_alloc::AllocDisabler = assert_no_alloc::AllocDisabler;

    const RATE: u32 = 48_000;
    const PERIOD: i64 = 4_999;
    const STEP: f32 = 1.0 / 8_192.0;
    const SINE_HZ: f64 = 220.0;
    const SINE_LEVEL: f64 = 0.5;
    const LOUD_LEVEL: f64 = 3.0;
    const SEAM_FRAMES: usize = 256;
    const STEEPEST: f32 = 0.02;
    const SONG_FRAMES: usize = 4 * 48_000;
    const SONG_TONES: [(f64, f64); CHANNELS] = [(330.0, 0.9), (523.0, 0.6)];
    const LATENCY: i64 = 288;
    const SETTLED_FROM: usize = 48_000;
    const MODEL: &str = "SM-S928B";
    const TAKE_GAIN: f32 = 17.8;
    const BRIGHT_TONES: [f64; 3] = [220.0, 5_966.0, 9_473.0];
    const BRIGHT_LEVEL: f64 = 0.001;

    #[derive(Clone, Copy)]
    enum Sound {
        Ramp,
        Sine,
        Loud,
        Bright,
    }

    impl Sound {
        fn at(self, frame: i64) -> f32 {
            let sine = libm::sin(TAU * SINE_HZ * frame as f64 / f64::from(RATE));
            match self {
                Self::Ramp => (frame.rem_euclid(PERIOD) + 1) as f32 * STEP,
                Self::Sine => (SINE_LEVEL * sine) as f32,
                Self::Loud => (LOUD_LEVEL * sine) as f32,
                Self::Bright => BRIGHT_TONES
                    .iter()
                    .map(|hz| BRIGHT_LEVEL * libm::sin(TAU * hz * frame as f64 / f64::from(RATE)))
                    .sum::<f64>() as f32,
            }
        }
    }

    #[derive(Clone)]
    struct Weather {
        burst: i64,
        drift: f64,
        rate: u32,
        sound: Sound,
        jump: Option<(i64, i64)>,
        change: Option<i64>,
        flood: Option<(usize, i64)>,
        broken: Range<i64>,
        odd: Range<i64>,
        model: Option<&'static str>,
    }

    impl Weather {
        const fn fair(burst: i64) -> Self {
            Self {
                burst,
                drift: 0.0,
                rate: RATE,
                sound: Sound::Ramp,
                jump: None,
                change: None,
                flood: None,
                broken: 0..0,
                odd: 0..0,
                model: None,
            }
        }

        fn captured(&self, frame: usize) -> f64 {
            let flooded = match self.flood {
                Some((at, extra)) if frame >= at => extra as f64,
                _ => 0.0,
            };
            frame as f64 * (1.0 + self.drift) + flooded
        }

        fn run(&self, index: i64) -> Run {
            match self.change {
                Some(at) if index >= at => Run {
                    number: 1,
                    rate: RATE,
                },
                _ => Run {
                    number: 0,
                    rate: self.rate,
                },
            }
        }
    }

    struct Device {
        weather: Weather,
        produced: i64,
        read: i64,
    }

    impl Device {
        fn sample(&self, index: i64) -> f32 {
            if self.weather.broken.contains(&index) {
                return f32::NAN;
            }
            if self.weather.odd.contains(&index) {
                let odd = [5.0, -6.0, f32::NAN, f32::INFINITY];
                return odd[(index - self.weather.odd.start) as usize % odd.len()];
            }
            self.weather.sound.at(index)
        }

        fn number(&self, index: i64) -> i64 {
            match self.weather.jump {
                Some((at, by)) if index >= at => index + by,
                _ => index,
            }
        }

        fn read(&mut self, samples: &mut [f32]) -> Read {
            let first = self.read;
            let stops = [self.weather.jump.map(|(at, _)| at), self.weather.change];
            let end = stops
                .into_iter()
                .flatten()
                .filter(|stop| first < *stop)
                .fold(self.produced.min(first + samples.len() as i64), i64::min);
            let count = (end - first).max(0) as usize;
            for (offset, sample) in samples[..count].iter_mut().enumerate() {
                *sample = self.sample(first + offset as i64);
            }
            self.read = first + count as i64;
            Read {
                run: self.weather.run(first),
                frame: self.number(first),
                count,
            }
        }
    }

    fn locked(device: &Mutex<Device>) -> MutexGuard<'_, Device> {
        device.lock().expect("no thread of the test panicked")
    }

    struct Microphone {
        device: Arc<Mutex<Device>>,
        reads_left: Option<usize>,
        dropped: Arc<AtomicBool>,
    }

    impl Reader for Microphone {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            if let Some(left) = &mut self.reads_left {
                assert!(*left > 0, "the microphone's driver broke");
                *left -= 1;
            }
            locked(&self.device).read(samples)
        }
    }

    impl Drop for Microphone {
        fn drop(&mut self) {
            self.dropped.store(true, Ordering::Relaxed);
        }
    }

    struct Silent;

    impl Reader for Silent {
        fn read(&mut self, _samples: &mut [f32]) -> Read {
            Read {
                run: Run::first(RATE),
                frame: 0,
                count: 0,
            }
        }
    }

    struct Greedy;

    impl Reader for Greedy {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            Read {
                run: Run::first(RATE),
                frame: 0,
                count: samples.len() + 1,
            }
        }
    }

    fn fill(callback: &mut Callback, output: &mut [f32], counted: bool) {
        if counted {
            assert_no_alloc::assert_no_alloc(|| callback.fill(output));
        } else {
            callback.fill(output);
        }
    }

    fn mount_song(engine: &mut Engine) {
        let samples = SONG_TONES
            .iter()
            .flat_map(|(hz, level)| {
                (0..SONG_FRAMES).map(move |frame| {
                    (level * libm::sin(TAU * hz * frame as f64 / f64::from(RATE))) as f32
                })
            })
            .collect();
        let control = &mut engine.control;
        control.reserve(1, STEM_COUNT).expect("the room is sent");
        control
            .set_track(0, SONG_FRAMES as i64, vec![0])
            .expect("the layout is sent");
        let shape = PageShape {
            track: 0,
            index: 0,
            frames: SONG_FRAMES,
            channels: CHANNELS,
        };
        control.put_page(shape, samples).expect("the page is sent");
        control
            .apply(Command::Mount {
                frame_count: SONG_FRAMES as f64,
            })
            .expect("the mount is sent");
        let play = [
            f64::from(PlayerCommandKind::Play as u8),
            1.0,
            1.0,
            2_400.0,
            0.0,
            0.0,
        ];
        control.send_words(&play).expect("the play is sent");
    }

    fn song_of(callbacks: usize, callback_frames: usize) -> Vec<f32> {
        let mut alone = open(RATE);
        mount_song(&mut alone);
        let mut call = vec![0.0; CHANNELS * callback_frames];
        let mut song = Vec::new();
        for _ in 0..callbacks {
            alone.callback.fill(&mut call);
            song.extend_from_slice(&call);
        }
        song
    }

    fn loudness_of(samples: impl Iterator<Item = f32>) -> f64 {
        let mut meter = LoudnessMeter::create(RATE).expect("the meter opens");
        let pairs: Vec<f32> = samples.flat_map(|sample| [sample, sample]).collect();
        meter.push(&pairs);
        meter
            .finish()
            .expect("the sound is measured")
            .integrated_loudness_db
    }

    fn loudest(samples: &[f32]) -> f32 {
        samples
            .iter()
            .fold(0.0_f32, |loudest, sample| loudest.max(sample.abs()))
    }

    fn quiet(cushion_frames: usize) -> Box<Monitor> {
        let (quiet, _) = monitor(MonitorOptions {
            reader: Box::new(Silent),
            run: Run::first(RATE),
            cushion_frames,
            gate: None,
            curve: None,
        })
        .expect("the cushion fits");
        quiet
    }

    struct Stand {
        engine: Engine,
        device: Arc<Mutex<Device>>,
        watch: MonitorWatch,
        dropped: Arc<AtomicBool>,
        callback_frames: usize,
        callbacks: usize,
        output: Vec<f32>,
        crossed: Vec<usize>,
    }

    impl Stand {
        fn open(weather: Weather, callback_frames: usize, cushion_frames: usize) -> Self {
            Self::open_with(weather, callback_frames, cushion_frames, None)
        }

        fn open_with(
            weather: Weather,
            callback_frames: usize,
            cushion_frames: usize,
            reads_left: Option<usize>,
        ) -> Self {
            let mut engine = open(RATE);
            let run = weather.run(0);
            let curve = weather.model.map(MicrophoneCurve::new);
            let device = Arc::new(Mutex::new(Device {
                weather,
                produced: 0,
                read: 0,
            }));
            let dropped = Arc::new(AtomicBool::new(false));
            let (heard, watch) = monitor(MonitorOptions {
                reader: Box::new(Microphone {
                    device: Arc::clone(&device),
                    reads_left,
                    dropped: Arc::clone(&dropped),
                }),
                run,
                cushion_frames,
                gate: None,
                curve,
            })
            .expect("the cushion fits");
            engine
                .control
                .set_monitor(Some(heard))
                .expect("the monitor is sent");
            Self {
                engine,
                device,
                watch,
                dropped,
                callback_frames,
                callbacks: 0,
                output: Vec::new(),
                crossed: Vec::new(),
            }
        }

        fn play(&mut self, seconds: f64) {
            self.pass(seconds, true);
            assert_eq!(
                assert_no_alloc::violation_count(),
                0,
                "a callback allocated or freed"
            );
        }

        fn fail_until(&mut self, seconds: f64) {
            self.engine
                .control
                .inject_fault()
                .expect("the fault is sent");
            self.pass(seconds, false);
        }

        fn stall_until(&mut self, seconds: f64) {
            self.callbacks = (seconds * f64::from(RATE)) as usize / self.callback_frames;
        }

        fn set_level(&mut self, level: f32) {
            self.engine
                .control
                .set_monitor_level(level)
                .expect("the level is sent");
        }

        fn set_reverb(&mut self, level: f32) {
            let reverb = Level::new(level).expect("the level is between 0 and 1");
            self.engine
                .control
                .set_monitor_reverb(reverb)
                .expect("the reverb is sent");
        }

        fn pass(&mut self, seconds: f64, counted: bool) {
            let until = (seconds * f64::from(RATE)) as usize / self.callback_frames;
            let mut output = vec![0.0; CHANNELS * self.callback_frames];
            while self.callbacks < until {
                let mut device = locked(&self.device);
                let burst = device.weather.burst;
                let heard = device
                    .weather
                    .captured(self.callbacks * self.callback_frames)
                    as i64;
                device.produced = device.produced.max(heard / burst * burst);
                drop(device);
                let before = self.counts();
                fill(&mut self.engine.callback, &mut output, counted);
                let after = self.counts();
                let crossed = after.drops > before.drops || after.gaps > before.gaps;
                self.crossed
                    .extend(crossed.then_some(self.output.len() / CHANNELS));
                self.output.extend_from_slice(&output);
                self.callbacks += 1;
            }
        }

        fn counts(&self) -> MonitorCounts {
            self.watch.counts()
        }

        fn left(&self) -> impl Iterator<Item = f32> + '_ {
            self.output.iter().step_by(CHANNELS).copied()
        }

        fn unread(&self) -> i64 {
            let device = locked(&self.device);
            device.produced - device.read
        }

        fn first_sound(&self) -> usize {
            self.left()
                .position(|sample| sample != 0.0)
                .expect("the voice should sound")
        }

        fn settled(&self, frame: usize, first: usize) -> bool {
            frame >= first + SEAM_FRAMES
                && self
                    .crossed
                    .iter()
                    .all(|crossed| frame < *crossed || frame >= crossed + 2 * SEAM_FRAMES)
        }

        fn latencies(&self, level: f32) -> Vec<i64> {
            self.latencies_from(level, 0)
        }

        fn latencies_from(&self, level: f32, from: usize) -> Vec<i64> {
            let first = self.first_sound().max(from);
            let weather = locked(&self.device).weather.clone();
            self.left()
                .enumerate()
                .filter(|(frame, _)| self.settled(*frame, first))
                .map(|(frame, sample)| {
                    let residue = (sample / level / STEP).round() as i64 - 1;
                    let heard = weather.captured(frame).round() as i64;
                    (heard - residue).rem_euclid(PERIOD)
                })
                .collect()
        }

        fn steepest(&self) -> f32 {
            let left: Vec<f32> = self.left().collect();
            left.windows(2)
                .map(|pair| (pair[1] - pair[0]).abs())
                .fold(0.0, f32::max)
        }
    }

    #[test]
    fn plays_the_newest_frames_behind_its_cushion() {
        let sizes = [
            (192, 96),
            (96, 192),
            (96, 96),
            (144, 96),
            (1_152, 96),
            (2_048, 128),
            (4_096, 256),
            (5_664, 96),
        ];
        for (callback_frames, burst) in sizes {
            let cushion = burst as usize;
            let mut stand = Stand::open(Weather::fair(burst), callback_frames, cushion);
            stand.play(3.0);
            let latencies = stand.latencies(1.0);
            assert!(latencies.len() > 100_000);
            let expected = ((callback_frames + cushion) as i64).rem_euclid(PERIOD);
            assert!(
                latencies.iter().all(|latency| *latency == expected),
                "calls of {callback_frames} and bursts of {burst} should hear the voice {expected} frames late"
            );
            let counts = stand.counts();
            assert_eq!((counts.gaps, counts.drops, counts.broken_frames), (0, 0, 0));
            assert!(stand.unread() < burst);
        }
    }

    #[test]
    fn adds_its_voice_to_both_channels_at_its_level() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.set_level(0.25);
        stand.play(2.0);
        assert!(stand.latencies(0.25).iter().all(|latency| *latency == 288));
        for frame in stand.output.as_chunks::<CHANNELS>().0 {
            assert_eq!(frame[0].to_bits(), frame[1].to_bits());
            assert!(frame[0] <= PERIOD as f32 * STEP * 0.25);
        }
    }

    #[test]
    fn plays_the_voice_as_loud_as_it_hears_it_at_full_level() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.set_level(1.0);
        stand.play(2.0);
        let levels = stand.watch.take_levels();
        let sine_rms = SINE_LEVEL / 2.0_f64.sqrt();
        let played: Vec<f32> = stand.left().collect();
        let played_rms = (played
            .iter()
            .map(|sample| f64::from(*sample).powi(2))
            .sum::<f64>()
            / played.len() as f64)
            .sqrt();
        let db = |rms: f64| 20.0 * libm::log10(rms / sine_rms);
        assert!(db(levels.input.rms()).abs() < 0.01, "{levels:?}");
        assert!(db(levels.mixed.rms()).abs() < 0.05, "{levels:?}");
        assert!(db(played_rms).abs() < 0.05, "the output has {played_rms}");
        assert_eq!(levels.lowest_ceiling.to_bits(), 1.0_f32.to_bits());
        assert_eq!((levels.limited_frames, levels.cut_frames), (0, 0));
        assert_eq!(levels.mixed.frames, played.len() as u64);
        let taken = stand.watch.take_levels();
        assert_eq!((taken.input.frames, taken.mixed.frames), (0, 0));
    }

    #[test]
    fn plays_a_voice_that_fits_under_the_song_at_its_level() {
        let level = 0.2;
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        mount_song(&mut stand.engine);
        stand.set_level(level);
        stand.play(2.0);
        let levels = stand.watch.take_levels();
        let wanted = levels.input.rms() * f64::from(level);
        let db = 20.0 * libm::log10(levels.mixed.rms() / wanted);
        assert!(db.abs() < 0.1, "the voice is {db} dB off: {levels:?}");
    }

    #[test]
    fn adds_a_voice_that_fits_under_full_scale_beside_the_song_as_it_is() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.set_level(0.15);
        mount_song(&mut stand.engine);
        stand.play(3.0);
        let song = song_of(stand.callbacks, stand.callback_frames);
        let frames = zip(
            stand.output.as_chunks::<CHANNELS>().0,
            song.as_chunks::<CHANNELS>().0,
        );
        for (index, (frame, played)) in frames.enumerate().skip(SETTLED_FROM) {
            let voice = Sound::Sine.at(index as i64 - LATENCY) * 0.15;
            for channel in 0..CHANNELS {
                let added = frame[channel] - played[channel];
                assert!(
                    (added - voice).abs() < 1e-6,
                    "at {index} the voice came as {added}, not {voice}"
                );
            }
        }
    }

    #[test]
    fn holds_a_loud_voice_and_the_song_under_full_scale_together() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Loud,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        mount_song(&mut stand.engine);
        stand.play(3.0);
        let song = song_of(stand.callbacks, stand.callback_frames);
        assert!(loudest(&song) > 0.5, "the song is silent");
        let heard = loudest(&stand.output);
        assert!(
            (0.99..=1.0).contains(&heard),
            "the loudest sample is {heard}"
        );
        let mut lowered = 0;
        let frames = zip(
            stand.output.as_chunks::<CHANNELS>().0,
            song.as_chunks::<CHANNELS>().0,
        );
        for (index, (frame, played)) in frames.enumerate().skip(SETTLED_FROM) {
            let apart = played[0] - played[1];
            if apart.abs() < 0.2 {
                continue;
            }
            let gain = (frame[0] - frame[1]) / apart;
            lowered += usize::from(gain < 0.9);
            let voice = frame[0] / gain - played[0];
            let expected = Sound::Loud.at(index as i64 - LATENCY);
            assert!(
                (voice - expected).abs() < 1e-3,
                "at {index} the voice came as {voice} against the song, not {expected}"
            );
        }
        assert!(lowered > 1_000, "the sum was lowered at {lowered} frames");
        let levels = stand.watch.take_levels();
        assert!(levels.lowest_ceiling < 0.3, "{levels:?}");
        assert!(
            (140_000..144_000).contains(&levels.limited_frames),
            "{levels:?}"
        );
        assert!(
            (100..levels.limited_frames / 2).contains(&levels.cut_frames),
            "{levels:?}"
        );
    }

    #[test]
    fn hands_what_it_hears_to_the_meter_of_a_songs_loudness() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                broken: 96_000..i64::MAX,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        let mut listening = Listening::new().expect("the meter opens");
        stand.watch.listen(true);
        for step in 1..=30 {
            stand.play(f64::from(step) * 0.1);
            let lost = stand.watch.take_listened(|samples| listening.hear(samples));
            listening.lose(lost);
        }
        let measured = listening.finish().expect("the voice is measured");
        let heard = (measured.heard_seconds * f64::from(RATE)).round() as i64;
        let expected = loudness_of((0..heard).map(|frame| {
            if frame < 96_000 {
                Sound::Sine.at(frame)
            } else {
                0.0
            }
        }));
        assert!(
            (measured.loudness_db - expected).abs() < 1e-6,
            "the voice measured {} LUFS, not {expected}",
            measured.loudness_db
        );
        assert!((measured.sung_seconds - 2.0).abs() < 1e-9, "{measured:?}");
        assert!((measured.heard_seconds - 3.0).abs() < 0.01, "{measured:?}");
        assert_eq!(measured.lost_frames, 0);
    }

    #[test]
    fn plays_and_measures_a_built_in_microphone_through_the_curve_of_its_take() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Bright,
                model: Some(MODEL),
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.set_level(TAKE_GAIN);
        stand.set_reverb(0.0);
        stand.watch.listen(true);
        let mut listened = Vec::new();
        for step in 1..=20 {
            stand.play(f64::from(step) * 0.1);
            let lost = stand
                .watch
                .take_listened(|samples| listened.extend_from_slice(samples));
            assert_eq!(lost, 0);
        }
        let raw: Vec<f32> = (0..listened.len())
            .map(|frame| Sound::Bright.at(frame as i64))
            .collect();
        let mut take = raw.clone();
        AndroidBuiltInMicrophone::new(MODEL).process(&mut take);
        for (heard, recorded) in zip(&listened, &take) {
            assert!(
                (heard * TAKE_GAIN - recorded).abs() < 1e-6,
                "{heard} against {recorded}"
            );
        }
        let first = stand.first_sound();
        let played: Vec<(usize, f32)> = stand
            .left()
            .enumerate()
            .filter(|(frame, _)| stand.settled(*frame, first))
            .collect();
        assert!(played.len() > 80_000);
        for (frame, sample) in played {
            let recorded = take[frame - LATENCY as usize];
            assert!(
                (sample - recorded).abs() < 1e-6,
                "{sample} against {recorded} at {frame}"
            );
        }
        let power = |samples: &[f32]| samples.iter().map(|sample| sample * sample).sum::<f32>();
        let raised: Vec<f32> = raw.iter().map(|sample| sample * TAKE_GAIN).collect();
        assert!(
            power(&take) < 0.5 * power(&raised),
            "the curve cuts the bright tones"
        );
    }

    #[test]
    fn hands_nothing_while_not_listened_and_counts_what_found_no_room() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.play(0.5);
        let mut handed = 0;
        let unlistened = stand.watch.take_listened(|samples| handed += samples.len());
        assert_eq!((handed, unlistened), (0, 0));
        stand.watch.listen(true);
        stand.play(1.5);
        let lost = stand.watch.take_listened(|samples| handed += samples.len());
        assert_eq!(handed, 24_000);
        assert!((23_000..=25_000).contains(&lost), "{lost} frames were lost");
    }

    #[test]
    fn leaves_a_call_too_long_for_its_ring_silent() {
        let mut stand = Stand::open(Weather::fair(96), 6_000, 96);
        stand.play(2.0);
        let counts = stand.counts();
        assert_eq!(counts.long_calls, stand.callbacks as u64);
        assert_eq!((counts.played_frames, counts.held_frames), (0, 0));
        assert!(stand.output.iter().all(|sample| *sample == 0.0));
        assert!(stand.unread() < 96);
    }

    #[test]
    fn rings_on_after_the_voice_at_its_reverb() {
        for (level, rings) in [(0.0_f32, false), (1.0, true)] {
            let mut stand = Stand::open(
                Weather {
                    sound: Sound::Sine,
                    broken: 48_000..i64::MAX,
                    ..Weather::fair(96)
                },
                192,
                96,
            );
            stand.set_reverb(level);
            stand.play(2.0);
            let tail = loudest(&stand.output[CHANNELS * 50_000..CHANNELS * 60_000]);
            assert_eq!(
                tail > 0.0,
                rings,
                "the tail at a reverb of {level} is {tail}"
            );
        }
    }

    #[test]
    fn keeps_a_reverb_set_while_the_engine_failed() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                broken: 120_000..i64::MAX,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(1.0);
        stand.fail_until(1.01);
        stand.set_reverb(1.0);
        stand.pass(1.05, false);
        stand.engine.control.restart().expect("the restart is sent");
        stand.play(3.0);
        let tail = loudest(&stand.output[CHANNELS * 122_000..CHANNELS * 132_000]);
        assert!(
            tail > 0.0,
            "the reverb set while the engine failed was lost"
        );
    }

    #[test]
    fn drains_its_microphone_at_level_zero() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.set_level(0.0);
        stand.play(2.0);
        assert!(stand.output.iter().all(|sample| *sample == 0.0));
        assert!(stand.unread() < 96);
        assert!(stand.counts().played_frames > 90_000);
    }

    #[test]
    fn glides_to_a_new_level() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(1.0);
        stand.set_level(0.0);
        stand.play(1.5);
        stand.set_level(1.0);
        stand.play(2.0);
        assert!(stand.steepest() < STEEPEST, "a change of the level clicked");
        assert!(
            stand.output[CHANNELS * 60_000..CHANNELS * 70_000]
                .iter()
                .all(|sample| *sample == 0.0)
        );
    }

    #[test]
    fn drops_what_a_faster_microphone_heaps_up() {
        let mut stand = Stand::open(
            Weather {
                drift: 0.002,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(20.0);
        let counts = stand.counts();
        assert!(counts.drops >= 3, "{counts:?}");
        assert_eq!(counts.gaps, 0);
        let latencies = stand.latencies(1.0);
        let latest = latencies.iter().copied().max().expect("the voice sounds");
        assert!(
            latest <= 288 + 2 * 96 + 32,
            "the voice lagged {latest} frames"
        );
        let earliest = latencies.iter().copied().min().expect("the voice sounds");
        assert!(earliest >= 287, "the voice came {earliest} frames late");
    }

    #[test]
    fn drops_a_heap_beyond_fifty_milliseconds_at_once() {
        for (extra, from, to) in [(2_976, 48_000, 48_000), (1_536, 52_600, 52_800)] {
            let mut stand = Stand::open(
                Weather {
                    flood: Some((48_000, extra)),
                    ..Weather::fair(96)
                },
                192,
                96,
            );
            stand.play(2.0);
            assert_eq!(stand.counts().drops, 1);
            let crossed = stand.crossed[0];
            assert!(
                (from..=to).contains(&crossed),
                "{extra} frames heaped up were dropped at {crossed}"
            );
            let after = stand.latencies_from(1.0, crossed);
            assert!(after.len() > 40_000);
            assert!(after.iter().all(|latency| *latency == 288));
        }
    }

    #[test]
    fn drops_what_ran_over_while_the_output_stalled() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(1.0);
        stand.stall_until(1.3);
        stand.play(2.5);
        let counts = stand.counts();
        assert!(counts.dropped_frames > 14_000, "{counts:?}");
        assert_eq!(counts.gaps, 0);
        assert!(stand.steepest() < STEEPEST, "the stall clicked");
        assert!(stand.unread() < 96);
    }

    #[test]
    fn fades_over_the_gaps_of_a_slower_microphone() {
        let mut stand = Stand::open(
            Weather {
                drift: -0.002,
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(20.0);
        let counts = stand.counts();
        assert!((5..60).contains(&counts.gaps), "{counts:?}");
        assert_eq!(counts.drops, 0);
        assert!(stand.steepest() < STEEPEST, "a gap clicked");
    }

    #[test]
    fn fades_over_a_break_in_the_frames() {
        let mut stand = Stand::open(
            Weather {
                jump: Some((48_000, 5_000)),
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(3.0);
        let counts = stand.counts();
        assert_eq!((counts.gaps, counts.drops), (1, 0));
        assert!(stand.steepest() < STEEPEST, "the break clicked");
    }

    #[test]
    fn counts_the_frames_the_microphone_lost_while_listened() {
        let mut stand = Stand::open(
            Weather {
                jump: Some((48_000, 5_000)),
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.watch.listen(true);
        let mut lost = Vec::new();
        for step in 1..=20 {
            stand.play(f64::from(step) * 0.1);
            lost.push(stand.watch.take_listened(|_| {}));
        }
        lost.retain(|frames| *frames > 0);
        assert_eq!(lost, [5_000]);
    }

    #[test]
    fn clamps_or_silences_samples_no_microphone_gives_and_counts_them() {
        let mut stand = Stand::open(
            Weather {
                odd: 48_000..48_004,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(2.0);
        let counts = stand.counts();
        assert_eq!(
            (
                counts.gaps,
                counts.drops,
                counts.clamped_frames,
                counts.broken_frames
            ),
            (0, 0, 2, 2)
        );
        assert!(stand.output.iter().all(|sample| sample.is_finite()));
        let loudest = loudest(&stand.output);
        assert!(
            loudest > PERIOD as f32 * STEP,
            "the clamped samples are gone: {loudest}"
        );
    }

    #[test]
    fn refuses_another_rate_until_one_of_48_khz() {
        let mut stand = Stand::open(
            Weather {
                rate: 44_100,
                change: Some(48_000),
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(0.9);
        let counts = stand.counts();
        assert!(counts.refused);
        assert_eq!(counts.played_frames, 0);
        assert!(stand.output.iter().all(|sample| *sample == 0.0));
        assert!(stand.unread() < 96);
        stand.play(3.0);
        assert!(!stand.counts().refused);
        let latencies = stand.latencies(1.0);
        assert!(latencies.len() > 90_000);
        assert!(latencies.iter().all(|latency| *latency == 288));
    }

    #[test]
    fn keeps_draining_while_the_engine_failed() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.play(1.0);
        stand.fail_until(1.01);
        let silent_from = stand.output.len();
        stand.play(2.0);
        assert!(
            stand.output[silent_from..]
                .iter()
                .all(|sample| *sample == 0.0)
        );
        assert!(stand.unread() < 96);
        stand.engine.control.restart().expect("the restart is sent");
        let revived_from = stand.output.len();
        stand.play(3.0);
        assert!(
            stand.output[revived_from..]
                .iter()
                .any(|sample| *sample != 0.0)
        );
    }

    #[test]
    fn fades_out_when_replaced_or_taken_back() {
        let mut stand = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        stand.play(1.0);
        stand
            .engine
            .control
            .set_monitor(Some(quiet(96)))
            .expect("the monitor is replaced");
        stand.play(1.5);
        assert!(stand.steepest() < STEEPEST, "the replaced monitor clicked");
        assert!(
            stand.output[CHANNELS * 48_500..]
                .iter()
                .all(|sample| *sample == 0.0)
        );

        let mut taken = Stand::open(
            Weather {
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        taken.play(1.0);
        taken
            .engine
            .control
            .set_monitor(None)
            .expect("the monitor is taken back");
        taken.play(1.5);
        assert!(
            taken.steepest() < STEEPEST,
            "the monitor taken back clicked"
        );
    }

    #[test]
    fn is_freed_off_the_callback_once_taken_back() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.play(0.5);
        stand
            .engine
            .control
            .set_monitor(None)
            .expect("the monitor is taken back");
        stand.play(0.6);
        assert!(!stand.dropped.load(Ordering::Relaxed));
        stand.engine.control.collect();
        assert!(stand.dropped.load(Ordering::Relaxed));
        let unread = stand.unread();
        stand.play(1.0);
        assert!(
            stand.unread() > unread,
            "a monitor taken back reads no more"
        );
    }

    #[test]
    fn ends_alone_when_its_reader_panics() {
        let mut stand = Stand::open_with(Weather::fair(96), 192, 96, Some(200));
        stand.pass(1.0, false);
        assert!(stand.counts().failed);
        stand.engine.control.collect();
        assert!(stand.dropped.load(Ordering::Relaxed));
        hears_a_new_monitor(&mut stand);
    }

    #[test]
    fn ends_alone_when_its_reader_gives_more_than_it_was_asked() {
        let mut stand = Stand::open(Weather::fair(96), 192, 96);
        stand.play(1.0);
        let (greedy, watch) = monitor(MonitorOptions {
            reader: Box::new(Greedy),
            run: Run::first(RATE),
            cushion_frames: 96,
            gate: None,
            curve: None,
        })
        .expect("the cushion fits");
        stand
            .engine
            .control
            .set_monitor(Some(greedy))
            .expect("the monitor is sent");
        stand.pass(1.5, false);
        assert!(watch.counts().failed);
        stand.engine.control.collect();
        hears_a_new_monitor(&mut stand);
    }

    fn hears_a_new_monitor(stand: &mut Stand) {
        let dropped = Arc::new(AtomicBool::new(false));
        let (heard, watch) = monitor(MonitorOptions {
            reader: Box::new(Microphone {
                device: Arc::clone(&stand.device),
                reads_left: None,
                dropped,
            }),
            run: Run::first(RATE),
            cushion_frames: 96,
            gate: None,
            curve: None,
        })
        .expect("the cushion fits");
        stand
            .engine
            .control
            .set_monitor(Some(heard))
            .expect("the monitor is sent");
        let from = stand.output.len();
        stand.play(2.0);
        assert!(stand.output[from..].iter().any(|sample| *sample != 0.0));
        assert!(!watch.counts().failed);
    }
}
