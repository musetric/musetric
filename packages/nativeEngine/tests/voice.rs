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
        ops::Range,
        sync::{Arc, Mutex, MutexGuard},
    };

    use musetric_dsp::render::CHANNELS;
    use musetric_native_engine::{
        Callback, Engine,
        capture::{Read, Reader, Run},
        open,
        voice::{VoiceCounts, VoiceOptions, VoiceWatch, voice},
    };

    #[global_allocator]
    static COUNTED_ALLOCATOR: assert_no_alloc::AllocDisabler = assert_no_alloc::AllocDisabler;

    const RATE: u32 = 48_000;
    const PERIOD: i64 = 997;
    const STEP: f32 = 1.0 / 4_096.0;
    const SINE_HZ: f64 = 220.0;
    const SINE_LEVEL: f64 = 0.5;
    const SEAM_FRAMES: usize = 256;
    const STEEPEST: f32 = 0.02;

    #[derive(Clone, Copy)]
    enum Sound {
        Ramp,
        Sine,
    }

    impl Sound {
        fn at(self, frame: i64) -> f32 {
            match self {
                Self::Ramp => (frame.rem_euclid(PERIOD) + 1) as f32 * STEP,
                Self::Sine => {
                    (SINE_LEVEL * libm::sin(TAU * SINE_HZ * frame as f64 / f64::from(RATE))) as f32
                }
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
        broken: Range<i64>,
        loud: Range<i64>,
    }

    impl Weather {
        const fn fair(burst: i64) -> Self {
            Self {
                burst,
                drift: 0.0,
                rate: RATE,
                sound: Sound::Ramp,
                jump: None,
                broken: 0..0,
                loud: 0..0,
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
            if self.weather.loud.contains(&index) {
                return 50.0;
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
            let mut end = self.produced.min(first + samples.len() as i64);
            if let Some((at, _)) = self.weather.jump
                && first < at
            {
                end = end.min(at);
            }
            let count = (end - first).max(0) as usize;
            for (offset, sample) in samples[..count].iter_mut().enumerate() {
                *sample = self.sample(first + offset as i64);
            }
            self.read = first + count as i64;
            Read {
                run: Run {
                    number: 0,
                    rate: self.weather.rate,
                },
                frame: self.number(first),
                count,
            }
        }
    }

    fn locked(device: &Mutex<Device>) -> MutexGuard<'_, Device> {
        device.lock().expect("no thread of the test panicked")
    }

    struct Microphone(Arc<Mutex<Device>>);

    impl Reader for Microphone {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            locked(&self.0).read(samples)
        }
    }

    fn fill(callback: &mut Callback, output: &mut [f32], counted: bool) {
        if counted {
            assert_no_alloc::assert_no_alloc(|| callback.fill(output));
        } else {
            callback.fill(output);
        }
    }

    struct Monitor {
        engine: Engine,
        device: Arc<Mutex<Device>>,
        watch: VoiceWatch,
        callback_frames: usize,
        callbacks: usize,
        output: Vec<f32>,
        crossed: Vec<usize>,
    }

    impl Monitor {
        fn open(weather: Weather, callback_frames: usize, cushion_frames: usize) -> Self {
            let mut engine = open(RATE);
            let rate = weather.rate;
            let device = Arc::new(Mutex::new(Device {
                weather,
                produced: 0,
                read: 0,
            }));
            let (sung, watch) = voice(VoiceOptions {
                reader: Box::new(Microphone(Arc::clone(&device))),
                run: Run { number: 0, rate },
                cushion_frames,
            });
            engine
                .control
                .set_voice(Some(sung))
                .expect("the voice is sent");
            Self {
                engine,
                device,
                watch,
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

        fn pass(&mut self, seconds: f64, counted: bool) {
            let until = (seconds * f64::from(RATE)) as usize / self.callback_frames;
            let mut output = vec![0.0; CHANNELS * self.callback_frames];
            while self.callbacks < until {
                let now = (self.callbacks * self.callback_frames) as f64;
                let mut device = locked(&self.device);
                let burst = device.weather.burst;
                let heard = (now * (1.0 + device.weather.drift)) as i64;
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

        fn counts(&self) -> VoiceCounts {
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
            let first = self.first_sound();
            let drift = locked(&self.device).weather.drift;
            self.left()
                .enumerate()
                .filter(|(frame, _)| self.settled(*frame, first))
                .map(|(frame, sample)| {
                    let residue = (sample / level / STEP).round() as i64 - 1;
                    let heard = (frame as f64 * (1.0 + drift)).round() as i64;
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
        for (callback_frames, burst) in [(192, 96), (96, 192), (96, 96), (144, 96)] {
            let cushion = burst as usize;
            let mut monitor = Monitor::open(Weather::fair(burst), callback_frames, cushion);
            monitor.play(3.0);
            let latencies = monitor.latencies(1.0);
            assert!(latencies.len() > 100_000);
            let expected = (callback_frames + cushion) as i64;
            assert!(
                latencies.iter().all(|latency| *latency == expected),
                "callbacks of {callback_frames} and bursts of {burst} should hear the voice {expected} frames late"
            );
            let counts = monitor.counts();
            assert_eq!((counts.gaps, counts.drops, counts.broken_frames), (0, 0, 0));
            assert!(monitor.unread() < burst);
        }
    }

    #[test]
    fn adds_the_voice_to_both_channels_at_its_level() {
        let mut monitor = Monitor::open(Weather::fair(96), 192, 96);
        monitor
            .engine
            .control
            .set_voice_level(0.25)
            .expect("the level is sent");
        monitor.play(2.0);
        assert!(
            monitor
                .latencies(0.25)
                .iter()
                .all(|latency| *latency == 288)
        );
        for frame in monitor.output.as_chunks::<CHANNELS>().0 {
            assert_eq!(frame[0].to_bits(), frame[1].to_bits());
            assert!(frame[0] <= PERIOD as f32 * STEP * 0.25);
        }
    }

    #[test]
    fn drains_its_microphone_at_level_zero() {
        let mut monitor = Monitor::open(Weather::fair(96), 192, 96);
        monitor
            .engine
            .control
            .set_voice_level(0.0)
            .expect("the level is sent");
        monitor.play(2.0);
        assert!(monitor.output.iter().all(|sample| *sample == 0.0));
        assert!(monitor.unread() < 96);
        assert!(monitor.counts().played_frames > 90_000);
    }

    #[test]
    fn drops_what_a_faster_microphone_heaps_up() {
        let mut monitor = Monitor::open(
            Weather {
                drift: 0.002,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        monitor.play(20.0);
        let counts = monitor.counts();
        assert!(counts.drops >= 3, "{counts:?}");
        assert_eq!(counts.gaps, 0);
        let latencies = monitor.latencies(1.0);
        let latest = latencies.iter().copied().max().expect("the voice sounds");
        assert!(
            latest <= 288 + 2 * 96 + 32,
            "the voice lagged {latest} frames"
        );
        let earliest = latencies.iter().copied().min().expect("the voice sounds");
        assert!(earliest >= 287, "the voice came {earliest} frames late");
    }

    #[test]
    fn fades_over_the_gaps_of_a_slower_microphone() {
        let mut monitor = Monitor::open(
            Weather {
                drift: -0.002,
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        monitor.play(20.0);
        let counts = monitor.counts();
        assert!((5..60).contains(&counts.gaps), "{counts:?}");
        assert_eq!(counts.drops, 0);
        assert!(monitor.steepest() < STEEPEST, "a gap clicked");
    }

    #[test]
    fn fades_over_a_break_in_the_frames() {
        let mut monitor = Monitor::open(
            Weather {
                jump: Some((48_000, 5_000)),
                sound: Sound::Sine,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        monitor.play(3.0);
        let counts = monitor.counts();
        assert_eq!((counts.gaps, counts.drops), (1, 0));
        assert!(monitor.steepest() < STEEPEST, "the break clicked");
    }

    #[test]
    fn silences_samples_no_microphone_gives() {
        let mut monitor = Monitor::open(
            Weather {
                broken: 48_000..48_010,
                loud: 60_000..60_005,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        monitor.play(2.0);
        assert_eq!(monitor.counts().broken_frames, 15);
        assert!(
            monitor
                .output
                .iter()
                .all(|sample| sample.is_finite() && sample.abs() <= 0.25)
        );
    }

    #[test]
    fn refuses_another_rate_and_still_drains_it() {
        let mut monitor = Monitor::open(
            Weather {
                rate: 44_100,
                ..Weather::fair(96)
            },
            192,
            96,
        );
        monitor.play(2.0);
        let counts = monitor.counts();
        assert!(counts.refused);
        assert_eq!(counts.played_frames, 0);
        assert!(monitor.output.iter().all(|sample| *sample == 0.0));
        assert!(monitor.unread() < 96);
    }

    #[test]
    fn keeps_draining_while_the_engine_failed() {
        let mut monitor = Monitor::open(Weather::fair(96), 192, 96);
        monitor.play(1.0);
        monitor.fail_until(1.01);
        let silent_from = monitor.output.len();
        monitor.play(2.0);
        assert!(
            monitor.output[silent_from..]
                .iter()
                .all(|sample| *sample == 0.0)
        );
        assert!(monitor.unread() < 96);
        monitor
            .engine
            .control
            .restart()
            .expect("the restart is sent");
        let revived_from = monitor.output.len();
        monitor.play(3.0);
        assert!(
            monitor.output[revived_from..]
                .iter()
                .any(|sample| *sample != 0.0)
        );
    }

    #[test]
    fn gives_its_voice_back() {
        let mut monitor = Monitor::open(Weather::fair(96), 192, 96);
        monitor.play(0.5);
        assert!(!monitor.watch.is_freed());
        monitor
            .engine
            .control
            .set_voice(None)
            .expect("the voice is taken back");
        monitor.play(0.6);
        monitor.engine.control.collect();
        assert!(monitor.watch.is_freed());
        let unread = monitor.unread();
        monitor.play(1.0);
        assert!(
            monitor.unread() > unread,
            "a voice taken back reads no more"
        );
    }
}
