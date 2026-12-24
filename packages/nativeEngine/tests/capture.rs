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

    use musetric_dsp::{
        join::FADE,
        microphone::MicrophoneCurve,
        page_mix::PageShape,
        player::{
            CHUNK_FRAMES, Command, Latency, PlayerCommandKind, PlayerEventKind, Transport, words,
        },
        render::{CHANNELS, QUANTUM, STEM_COUNT},
        reverb::{Choice, Kind, Level},
    };
    use musetric_native_engine::{
        Callback, Engine, Refused,
        capture::{
            CaptureClock, CaptureOptions, Captured, Losses, Moment, Read, Reader, Run, capture,
        },
        monitor::{MonitorOptions, monitor},
        open,
    };

    #[global_allocator]
    static COUNTED_ALLOCATOR: assert_no_alloc::AllocDisabler = assert_no_alloc::AllocDisabler;

    const RATE: f64 = 48_000.0;
    const SONG_FRAMES: usize = 600_000;
    const MARK: usize = 4_000;
    const CALLBACK_FRAMES: usize = 192;
    const OUTPUT_SECONDS: f64 = 0.030;
    const INPUT_SECONDS: f64 = 0.012;
    const ROUND_TRIP_FRAMES: f64 = 4_416.0;
    const INPUT_SHARE_FRAMES: f64 = 2_976.0;
    const READING_SECONDS: f64 = 0.02;
    const VOICE_HZ: f64 = 110.0;
    const VOICE_LEVEL: f64 = 0.5;
    const LIMITER_LET_GO_FRAMES: usize = 24_000;
    const SUNG_SECONDS: f64 = 6.0;
    const ULTRASOUND_HZ: f64 = 30_000.0;
    const MODEL: &str = "SM-S928B";
    const ODD_SAMPLES: [f32; 4] = [5.0, -6.0, f32::NAN, f32::INFINITY];

    fn voice(seconds: f64) -> f64 {
        VOICE_LEVEL * libm::sin(TAU * VOICE_HZ * seconds)
    }

    #[derive(Clone)]
    struct Weather {
        phone: bool,
        device_rate: u32,
        changes: Vec<(f64, u32)>,
        pause_seconds: f64,
        unread: Range<f64>,
        silent_until: f64,
        ultrasound: f64,
        restarted_at: f64,
        restarted_to: i64,
        drift: f64,
        jitter_seconds: f64,
        wrong_reading: usize,
        heard_every: Option<f64>,
        lost: Range<f64>,
        broken: Range<f64>,
        read_to: f64,
        held_back: Range<f64>,
        stalled_at: f64,
        stall_seconds: f64,
        reopens_at_stall: bool,
        first_off_seconds: f64,
    }

    impl Weather {
        const fn fair() -> Self {
            Self {
                phone: false,
                device_rate: 48_000,
                changes: Vec::new(),
                pause_seconds: 0.0,
                unread: 0.0..0.0,
                silent_until: 0.0,
                ultrasound: 0.0,
                restarted_at: f64::INFINITY,
                restarted_to: 0,
                drift: 0.0,
                jitter_seconds: 0.0,
                wrong_reading: usize::MAX,
                heard_every: None,
                lost: 0.0..0.0,
                broken: 0.0..0.0,
                read_to: f64::INFINITY,
                held_back: 0.0..0.0,
                stalled_at: f64::INFINITY,
                stall_seconds: 0.0,
                reopens_at_stall: false,
                first_off_seconds: 0.0,
            }
        }

        fn stretch(&self, number: usize) -> Stretch {
            let (from, rate) = number
                .checked_sub(1)
                .map_or((0.0, self.device_rate), |change| self.changes[change]);
            Stretch {
                run: Run {
                    number: number as u32,
                    rate,
                },
                heard: from..self
                    .changes
                    .get(number)
                    .map_or(f64::INFINITY, |(next, _)| next - self.pause_seconds),
                rate: f64::from(rate) * (1.0 + self.drift),
            }
        }

        fn stretch_at(&self, seconds: f64) -> Option<Stretch> {
            (0..=self.changes.len())
                .map(|number| self.stretch(number))
                .find(|stretch| stretch.heard.contains(&seconds))
        }

        fn hear(&self, seconds: f64) -> f32 {
            if self.broken.contains(&seconds) {
                let index = (seconds - self.broken.start) * f64::from(self.device_rate);
                return ODD_SAMPLES[index.round() as usize % ODD_SAMPLES.len()];
            }
            if seconds < self.silent_until {
                return 0.0;
            }
            let whistle = self.ultrasound * libm::sin(TAU * ULTRASOUND_HZ * seconds);
            (voice(seconds) + whistle) as f32
        }

        fn number(&self, frame: i64) -> i64 {
            let restarted = self.stretch(0).frame(self.restarted_at);
            if frame < restarted {
                frame
            } else {
                frame - restarted + self.restarted_to
            }
        }
    }

    struct Stretch {
        run: Run,
        heard: Range<f64>,
        rate: f64,
    }

    impl Stretch {
        fn frame(&self, seconds: f64) -> i64 {
            ((seconds - self.heard.start) * self.rate).floor() as i64
        }

        fn seconds(&self, frame: i64) -> f64 {
            self.heard.start + frame as f64 / self.rate
        }
    }

    struct Device {
        weather: Weather,
        now: f64,
        number: usize,
        next: i64,
    }

    impl Device {
        fn seen(&self) -> f64 {
            let held = self.weather.held_back.contains(&self.now);
            let seen = if held {
                self.weather.held_back.start
            } else {
                self.now
            };
            seen - INPUT_SECONDS
        }

        fn stretch(&mut self) -> Stretch {
            let stretch = self.weather.stretch(self.number);
            if self.next < stretch.frame(stretch.heard.end) || self.seen() < stretch.heard.end {
                return stretch;
            }
            self.number += 1;
            self.next = 0;
            self.weather.stretch(self.number)
        }

        fn read(&mut self, samples: &mut [f32]) -> Read {
            let stretch = self.stretch();
            let gap = stretch.frame(self.weather.lost.start)..stretch.frame(self.weather.lost.end);
            if gap.contains(&self.next) {
                self.next = gap.end;
            }
            let frame = self.next;
            let given = stretch.frame(self.seen().min(stretch.heard.end));
            let end = [self.weather.restarted_at, self.weather.read_to]
                .map(|stop| stretch.frame(stop))
                .into_iter()
                .chain([gap.start])
                .filter(|stop| frame < *stop)
                .fold(given.min(frame + samples.len() as i64), i64::min);
            let count = (end - frame).max(0) as usize;
            for (offset, sample) in samples[..count].iter_mut().enumerate() {
                *sample = self.weather.hear(stretch.seconds(frame + offset as i64));
            }
            self.next = frame + count as i64;
            Read {
                run: stretch.run,
                frame: self.weather.number(frame),
                count,
            }
        }
    }

    struct Microphone(Arc<Mutex<Device>>);

    fn locked(device: &Mutex<Device>) -> MutexGuard<'_, Device> {
        device.lock().expect("no thread of the test panicked")
    }

    impl Reader for Microphone {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            locked(&self.0).read(samples)
        }
    }

    struct SecondInput {
        first: Arc<Mutex<Device>>,
        own: Device,
    }

    impl Reader for SecondInput {
        fn read(&mut self, samples: &mut [f32]) -> Read {
            self.own.now = locked(&self.first).now;
            self.own.read(samples)
        }
    }

    struct Studio {
        engine: Engine,
        clock: CaptureClock,
        device: Arc<Mutex<Device>>,
        weather: Weather,
        output: Vec<f32>,
        posted: Vec<f64>,
        callbacks: usize,
        callback_frames: usize,
        readings: usize,
        opening: u64,
        begins: f64,
    }

    fn mount(engine: &mut Engine) {
        let control = &mut engine.control;
        control
            .reserve(STEM_COUNT, STEM_COUNT)
            .expect("the room is sent");
        for track in 0..STEM_COUNT {
            let mut samples = vec![0.0; CHANNELS * SONG_FRAMES];
            samples[MARK] = 0.9;
            let shape = PageShape {
                track,
                index: 0,
                frames: SONG_FRAMES,
                channels: CHANNELS,
            };
            control
                .set_track(track, SONG_FRAMES as i64, vec![0])
                .expect("the layout is sent");
            control.put_page(shape, samples).expect("the page is sent");
        }
        control
            .apply(Command::Mount {
                frame_count: SONG_FRAMES as f64,
            })
            .expect("the mount is sent");
    }

    fn listen(engine: &mut Engine, device: &Arc<Mutex<Device>>) -> CaptureClock {
        let weather = locked(device).weather.clone();
        let (microphone, clock) = capture(CaptureOptions {
            reader: Box::new(Microphone(Arc::clone(device))),
            run: weather.stretch(0).run,
            latency_frames: ROUND_TRIP_FRAMES,
            phone: weather.phone.then(|| MicrophoneCurve::new(MODEL)),
            built_in: weather.phone,
        });
        engine
            .control
            .set_capture(Some(microphone))
            .expect("the capture is sent");
        clock
    }

    impl Studio {
        fn open(weather: Weather) -> Self {
            let mut engine = open(48_000);
            mount(&mut engine);
            let device = Arc::new(Mutex::new(Device {
                weather: weather.clone(),
                now: 0.0,
                number: 0,
                next: 0,
            }));
            let clock = listen(&mut engine, &device);
            Self {
                engine,
                clock,
                device,
                weather,
                output: Vec::new(),
                posted: Vec::new(),
                callbacks: 0,
                callback_frames: CALLBACK_FRAMES,
                readings: 0,
                opening: 1,
                begins: 1.0,
            }
        }

        fn frame(&self) -> f64 {
            (self.callbacks * self.callback_frames) as f64
        }

        fn called_at(&self, frame: f64) -> f64 {
            let due = frame / RATE;
            if due >= self.weather.stalled_at {
                due + self.weather.stall_seconds
            } else {
                due
            }
        }

        fn heard_at(&self, frame: f64) -> f64 {
            self.called_at(frame) + OUTPUT_SECONDS
        }

        fn heard_by(&self, now: f64) -> f64 {
            let due = now - OUTPUT_SECONDS;
            let stalled_at = self.weather.stalled_at;
            if due < stalled_at {
                return (due * RATE).floor();
            }
            let left = (due - self.weather.stall_seconds).max(stalled_at);
            (left * RATE).ceil() - 1.0
        }

        fn jitter(&self, seed: usize) -> f64 {
            let step = (self.readings * 7_919 + seed) % 201;
            (step as f64 / 100.0 - 1.0) * self.weather.jitter_seconds
        }

        fn follow(&mut self, now: f64) {
            let Some(stretch) = self.weather.stretch_at(now - INPUT_SECONDS) else {
                return;
            };
            let newest = stretch.frame(now - INPUT_SECONDS);
            let told = self
                .weather
                .heard_every
                .map_or(now, |period| (now / period).floor() * period);
            let frame = self.heard_by(told);
            if frame < 0.0 || self.weather.unread.contains(&now) {
                return;
            }
            let reopened = self.weather.reopens_at_stall && frame >= self.weather.stalled_at * RATE;
            let opening = if reopened { 2 } else { 1 };
            let off = if opening > self.opening {
                self.weather.first_off_seconds
            } else {
                0.0
            };
            self.opening = opening;
            let heard = Moment {
                frame,
                nanos: ((self.heard_at(frame) + self.jitter(0) + off) * 1e9) as i64,
            };
            let wrong = if self.readings == self.weather.wrong_reading {
                0.01
            } else {
                0.0
            };
            let captured = Captured {
                run: stretch.run,
                moment: Moment {
                    frame: self.weather.number(newest) as f64,
                    nanos: ((stretch.seconds(newest) + self.jitter(77) + wrong) * 1e9) as i64,
                },
            };
            self.clock.meet_opening(opening);
            self.clock.follow(heard, captured);
        }

        fn read_positions(&mut self, now: f64) {
            while self.readings as f64 * READING_SECONDS <= now {
                self.follow(self.readings as f64 * READING_SECONDS);
                self.readings += 1;
            }
        }

        fn pass_until(&mut self, seconds: f64, fill: impl Fn(&mut Callback, &mut [f32])) -> bool {
            let mut failed = false;
            while self.frame() < seconds * RATE {
                let now = self.called_at(self.frame());
                self.read_positions(now);
                locked(&self.device).now = now;
                let mut output = vec![0.0; CHANNELS * self.callback_frames];
                fill(&mut self.engine.callback, &mut output);
                self.output.extend(output);
                failed |= self.engine.events.read(&mut self.posted);
                self.callbacks += 1;
            }
            failed
        }

        fn fail_until(&mut self, seconds: f64) {
            let control = &mut self.engine.control;
            control.inject_fault().expect("the fault is sent");
            let failed = self.pass_until(seconds, Callback::fill);
            assert!(failed, "the engine goes on");
        }

        fn restart(&mut self) {
            let control = &mut self.engine.control;
            control.restart().expect("the restart is sent");
            mount(&mut self.engine);
            self.posted.clear();
            self.begins = self.frame() / RATE + 0.1;
        }

        fn play_until(&mut self, seconds: f64) {
            let failed = self.pass_until(seconds, |callback, output| {
                assert_no_alloc::assert_no_alloc(|| callback.fill(output));
            });
            assert!(!failed, "the engine failed");
            assert_eq!(
                assert_no_alloc::violation_count(),
                0,
                "a callback allocated or freed"
            );
        }

        fn send(&mut self, kind: PlayerCommandKind, fields: &[f64]) {
            let mut command = vec![f64::from(kind as u8)];
            command.extend_from_slice(fields);
            self.engine
                .control
                .send_words(&command)
                .expect("the command is sent");
        }

        fn start_take(&mut self) {
            self.play_until(self.begins);
            assert!(self.clock.is_ready(), "the capture is not ready");
            let latency = [ROUND_TRIP_FRAMES, INPUT_SHARE_FRAMES];
            self.send(
                PlayerCommandKind::Play,
                &[1.0, 1.0, latency[0], latency[1], 0.0],
            );
            self.play_until(self.begins + 0.5);
            self.send(
                PlayerCommandKind::StartRecording,
                &[1.0, 1.0, latency[0], latency[1], 0.0, 0.0],
            );
        }

        fn finish_take(&mut self) {
            let ends = self.begins + 0.5 + SUNG_SECONDS;
            self.play_until(ends);
            self.send(PlayerCommandKind::FlushRecording, &[]);
            self.play_until(ends + 1.0);
        }

        fn sing(&mut self) {
            self.start_take();
            self.finish_take();
        }

        fn open_again(&mut self) {
            let mut device = locked(&self.device);
            device.next = device.weather.stretch(0).frame(device.seen());
            drop(device);
            self.clock = listen(&mut self.engine, &self.device);
        }

        fn monitor_the_voice(&mut self) {
            let weather = locked(&self.device).weather.clone();
            let run = weather.stretch(0).run;
            let (heard, _) = monitor(MonitorOptions {
                reader: Box::new(SecondInput {
                    first: Arc::clone(&self.device),
                    own: Device {
                        weather,
                        now: 0.0,
                        number: 0,
                        next: 0,
                    },
                }),
                run,
                cushion_frames: CALLBACK_FRAMES,
                gate: None,
                curve: None,
            })
            .expect("the cushion fits");
            self.engine
                .control
                .set_monitor(Some(heard))
                .expect("the monitor is sent");
            self.engine
                .control
                .set_monitor_reverb(Choice {
                    kind: Kind::Hall,
                    level: Level::new(1.0).expect("the level is between 0 and 1"),
                })
                .expect("the reverb is sent");
        }

        fn take_capture_back(&mut self) {
            self.engine
                .control
                .set_capture(None)
                .expect("the capture is taken back");
        }

        fn marked_at(&self) -> f64 {
            let sample = self
                .output
                .iter()
                .position(|sample| sample.abs() > 0.3)
                .expect("the mark of the song should play");
            (sample / CHANNELS) as f64
        }

        fn take(&self) -> Take {
            let mut take = Take {
                start: None,
                samples: Vec::new(),
                flushed: false,
            };
            let mut rest = &self.posted[..];
            while let Some(length) = words::event_length(rest) {
                let (event, after) = rest.split_at(length);
                take.add(event);
                rest = after;
            }
            assert!(rest.is_empty(), "the engine posts whole events");
            take
        }
    }

    struct Take {
        start: Option<f64>,
        samples: Vec<Option<f64>>,
        flushed: bool,
    }

    fn is_kind(event: &[f64], kind: PlayerEventKind) -> bool {
        event[0].total_cmp(&f64::from(kind as u8)).is_eq()
    }

    impl Take {
        fn add(&mut self, event: &[f64]) {
            self.flushed |= is_kind(event, PlayerEventKind::RecordingFlushed);
            if !is_kind(event, PlayerEventKind::RecordingChunk) {
                return;
            }
            assert!(!self.flushed, "a flushed take is whole");
            let (start, offset) = (event[2], event[3] as usize);
            assert!(
                self.start
                    .replace(start)
                    .is_none_or(|known| known.total_cmp(&start).is_eq()),
                "the take stays one run"
            );
            assert!(offset >= self.samples.len(), "a frame comes once");
            self.samples.resize(offset, None);
            self.samples
                .extend(event[5..].iter().map(|sample| Some(*sample)));
        }

        fn missing(&self) -> usize {
            self.samples
                .iter()
                .filter(|sample| sample.is_none())
                .count()
        }
    }

    fn late_seconds(studio: &Studio, take: &Take, frames: Range<usize>) -> f64 {
        let start = take.start.expect("the take should hold a chunk");
        let first_heard = studio.marked_at() + start - MARK as f64;
        let sung: Vec<(f64, f64)> = frames
            .filter_map(|frame| {
                let heard_at = studio.heard_at(first_heard + frame as f64);
                Some((heard_at, take.samples[frame]?))
            })
            .collect();
        let (mut late, mut left) = (0.0, 0.0);
        for _ in 0..3 {
            let (mut along, mut across, mut steep) = (0.0, 0.0, 0.0);
            for (heard_at, sample) in &sung {
                let seconds = heard_at - late;
                let slope = TAU * VOICE_HZ * VOICE_LEVEL * libm::cos(TAU * VOICE_HZ * seconds);
                along += (voice(seconds) - sample) * slope;
                across += (voice(seconds) - sample).powi(2);
                steep += slope * slope;
            }
            late += along / steep;
            left = (across / steep).sqrt();
        }
        assert!(
            left < 4e-5,
            "the take is not the voice: {left} s beside {late} s"
        );
        late
    }

    fn expect_in_place(studio: &Studio, take: &Take, cap_seconds: f64) {
        expect_span_in_place(studio, take, 0..take.samples.len(), cap_seconds);
    }

    fn expect_span_in_place(studio: &Studio, take: &Take, span: Range<usize>, cap_seconds: f64) {
        let after_its_rise = span.start + FADE;
        let before_its_fall = span.end.min(take.samples.len()) - FADE;
        for from in (after_its_rise..before_its_fall - 4_800).step_by(4_800) {
            let late = late_seconds(studio, take, from..from + 4_800);
            assert!(
                late.abs() < cap_seconds,
                "frame {from} of the take lies {} us off",
                late * 1e6
            );
        }
    }

    #[test]
    fn lays_the_voice_where_it_was_sung_at_every_rate_of_the_microphone() {
        for device_rate in [16_000, 44_100, 48_000, 96_000] {
            let mut studio = Studio::open(Weather {
                device_rate,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            assert_eq!(studio.clock.losses(), Losses::default());
            assert_eq!(take.missing(), 0);
            assert!((take.samples.len() as f64 / RATE - SUNG_SECONDS).abs() < 0.11);
            expect_in_place(&studio, &take, 2e-5);
        }
    }

    #[test]
    fn records_the_same_take_while_monitoring() {
        let mut alone = Studio::open(Weather::fair());
        alone.sing();
        let mut heard = Studio::open(Weather::fair());
        heard.monitor_the_voice();
        heard.sing();
        let (bare, beside) = (alone.take(), heard.take());
        assert!(bare.flushed && beside.flushed);
        assert!(bare.start == beside.start && bare.samples == beside.samples);
        let differs = alone
            .output
            .iter()
            .zip(&heard.output)
            .any(|(left, right)| left.to_bits() != right.to_bits());
        assert!(differs, "the voice was not monitored");
    }

    #[test]
    fn leaves_out_of_the_take_a_sound_its_rate_cannot_hold() {
        let mut studio = Studio::open(Weather {
            device_rate: 96_000,
            ultrasound: 0.4,
            ..Weather::fair()
        });
        studio.sing();
        expect_in_place(&studio, &studio.take(), 2e-5);
    }

    #[test]
    fn passes_a_phones_microphone_through_its_processing() {
        let [plain, processed] = [false, true].map(|phone| {
            let mut studio = Studio::open(Weather {
                phone,
                silent_until: 2.0,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            assert_eq!(take.missing(), 0);
            let samples = take.samples.iter().flatten();
            samples.map(|sample| *sample as f32).collect::<Vec<_>>()
        });
        let mut expected = plain.clone();
        MicrophoneCurve::new(MODEL).process_all(&mut expected);
        assert_ne!(plain, processed);
        let unfaded = expected.len() - FADE;
        assert_eq!(expected[..unfaded], processed[..unfaded]);
    }

    fn steepest(samples: &[Option<f64>]) -> f64 {
        samples
            .windows(2)
            .filter_map(|pair| Some((pair[1]? - pair[0]?).abs()))
            .fold(0.0, f64::max)
    }

    #[test]
    fn follows_a_microphone_whose_clock_drifts_by_noisy_positions() {
        let mut studio = Studio::open(Weather {
            drift: 1e-4,
            jitter_seconds: 3e-4,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(studio.clock.losses(), Losses::default());
        assert_eq!(take.missing(), 0);
        expect_in_place(&studio, &take, 6e-4);
    }

    #[test]
    fn stays_in_place_beside_one_wrong_position() {
        let mut studio = Studio::open(Weather {
            wrong_reading: 200,
            ..Weather::fair()
        });
        studio.sing();
        assert_eq!(studio.clock.losses(), Losses::default());
        expect_in_place(&studio, &studio.take(), 2e-5);
    }

    #[test]
    fn keeps_the_take_in_place_over_frames_the_device_lost() {
        let mut studio = Studio::open(Weather {
            lost: 4.0..4.01,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(
            studio.clock.losses(),
            Losses {
                lost_frames: 480,
                ..Losses::default()
            }
        );
        assert_eq!(take.missing(), 0);
        assert!((take.samples.len() as f64 / RATE - SUNG_SECONDS).abs() < 0.11);
        assert!(steepest(&take.samples) < 1.1 * VOICE_LEVEL * TAU * VOICE_HZ / RATE);
        let silent = FADE
            + take.samples[FADE..]
                .windows(100)
                .position(|window| window.iter().flatten().all(|sample| sample.abs() < 0.2))
                .expect("the lost frames should be nearly silent");
        expect_span_in_place(&studio, &take, 0..silent - 400, 2e-5);
        expect_span_in_place(&studio, &take, silent + 600..take.samples.len(), 2e-5);
    }

    fn expect_late(studio: &Studio, take: &Take) {
        let late = studio.clock.losses().late_frames as usize;
        let faded = late - take.missing();
        assert!(faded < QUANTUM, "{faded} late frames are in the take");
    }

    #[test]
    fn counts_a_long_loss_once_and_never_as_late() {
        let mut studio = Studio::open(Weather {
            lost: 4.0..4.2,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(
            studio.clock.losses(),
            Losses {
                lost_frames: 9_600,
                silent_frames: 9_088,
                ..Losses::default()
            }
        );
        let first = take.samples.iter().position(Option::is_none).unwrap_or(0);
        assert!((take.missing() as f64 / RATE - 0.15).abs() < 0.01);
        expect_span_in_place(&studio, &take, 0..first - 4_800, 2e-5);
        let after = first + take.missing() + 4_800;
        expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
    }

    #[test]
    fn counts_losses_in_the_frames_of_the_take() {
        let mut studio = Studio::open(Weather {
            device_rate: 96_000,
            lost: 4.0..4.01,
            held_back: 5.0..5.2,
            ..Weather::fair()
        });
        studio.sing();
        let losses = studio.clock.losses();
        assert_eq!(losses.lost_frames, 480);
        assert_eq!(losses.silent_frames, 224);
        assert_eq!(losses.jumps, 0);
        expect_late(&studio, &studio.take());
    }

    fn keep_odd_samples(read_to: f64) {
        let mut studio = Studio::open(Weather {
            broken: 4.0..4.0 + (ODD_SAMPLES.len() as f64 - 0.5) / RATE,
            read_to,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(
            studio.clock.losses(),
            Losses {
                clamped_frames: 2,
                broken_frames: 2,
                ..Losses::default()
            }
        );
        assert_eq!(take.missing(), 0);
        let samples: Vec<f64> = take.samples.iter().flatten().copied().collect();
        assert!(samples.iter().all(|sample| sample.is_finite()));
        let loudest = samples
            .iter()
            .fold(0.0_f64, |loudest, sample| loudest.max(sample.abs()));
        assert!(
            loudest > 1.5 * VOICE_LEVEL,
            "the clamped samples are gone: {loudest}"
        );
        let odd = samples
            .iter()
            .position(|sample| sample.abs() > 1.5 * VOICE_LEVEL)
            .expect("the take holds the clamped samples");
        expect_span_in_place(&studio, &take, 0..odd - 4_800, 2e-5);
        let let_go = odd + LIMITER_LET_GO_FRAMES;
        expect_span_in_place(&studio, &take, let_go..take.samples.len(), 2e-5);
    }

    #[test]
    fn clamps_or_silences_samples_no_microphone_gives_and_counts_them() {
        keep_odd_samples(f64::INFINITY);
    }

    #[test]
    fn keeps_in_place_a_read_that_begins_with_such_samples() {
        keep_odd_samples(4.0);
    }

    #[test]
    fn marks_frames_that_came_after_their_place_and_goes_on_in_place() {
        let mut studio = Studio::open(Weather {
            held_back: 4.0..4.2,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        let losses = studio.clock.losses();
        assert_eq!(losses.lost_frames, 0);
        expect_late(&studio, &take);
        assert!((losses.late_frames as f64 / RATE - 0.15).abs() < 0.01);
        let first = take.samples.iter().position(Option::is_none).unwrap_or(0);
        expect_span_in_place(&studio, &take, 0..first, 2e-5);
        let after = first + take.missing();
        expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
    }

    #[test]
    fn goes_on_in_place_after_a_quantum_that_came_in_part() {
        let mut studio = Studio::open(Weather {
            held_back: 4.005..4.053,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        let losses = studio.clock.losses();
        assert!((47..=49).contains(&losses.late_frames), "{losses:?}");
        assert_eq!((losses.lost_frames, losses.jumps), (0, 0));
        assert_eq!(take.missing(), 0);
        let broke = taken_at(&studio, &take, 4.005 - INPUT_SECONDS);
        expect_span_in_place(&studio, &take, 0..broke - 2, 2e-5);
        expect_span_in_place(&studio, &take, broke + 350..take.samples.len(), 2e-5);
    }

    #[test]
    fn keeps_the_take_in_place_around_an_output_that_stood() {
        for stall_seconds in [0.004, 0.02, 0.05] {
            let mut studio = Studio::open(Weather {
                stalled_at: 4.007,
                stall_seconds,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            assert_eq!(
                studio.clock.losses(),
                Losses {
                    jumps: 1,
                    ..Losses::default()
                }
            );
            assert_eq!(take.missing(), 0);
            assert!(steepest(&take.samples) < 0.02);
            let start = take.start.expect("the take should hold a chunk");
            let stood = 4.007 * RATE - studio.marked_at() + MARK as f64 - start;
            let between = (READING_SECONDS / 2.0 * RATE) as usize + 2 * QUANTUM;
            let (before, after) = (stood as usize - between, stood as usize + between);
            expect_span_in_place(&studio, &take, 0..before, 2e-5);
            expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
        }
    }

    #[test]
    fn places_a_take_after_an_output_opened_again_beside_its_first_wrong_position() {
        let mut studio = Studio::open(Weather {
            stalled_at: 1.2,
            stall_seconds: 30.0 / RATE,
            reopens_at_stall: true,
            first_off_seconds: 30.0 / RATE,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(take.missing(), 0);
        expect_in_place(&studio, &take, 2e-5);
    }

    #[test]
    fn begins_anew_with_a_microphone_whose_frames_go_back() {
        let mut studio = Studio::open(Weather {
            restarted_at: 4.0,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(
            studio.clock.losses(),
            Losses {
                jumps: 2,
                ..Losses::default()
            }
        );
        let first = take.samples.iter().position(Option::is_none).unwrap_or(0);
        assert!((take.missing() as f64 / RATE) < 0.1);
        expect_span_in_place(&studio, &take, 0..first, 2e-5);
        let after = first + take.missing();
        expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
    }

    #[test]
    fn begins_anew_without_a_click_with_frames_that_go_back_to_those_it_reads() {
        for back in [2_350, 2_400, 2_450, 2_500] {
            let mut studio = Studio::open(Weather {
                restarted_at: 4.0,
                restarted_to: 4 * 48_000 - back,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            let steep = steepest(&take.samples) / (VOICE_LEVEL * TAU * VOICE_HZ / RATE);
            assert!(steep < 1.1, "{back}: {steep} times the voice");
            assert_eq!(studio.clock.losses().jumps, 2);
            let after = taken_at(&studio, &take, 4.1);
            expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
        }
    }

    fn taken_at(studio: &Studio, take: &Take, seconds: f64) -> usize {
        let start = take.start.expect("the take should hold a chunk");
        let first_heard = studio.marked_at() + start - MARK as f64;
        (0..take.samples.len())
            .find(|frame| studio.heard_at(first_heard + *frame as f64) >= seconds)
            .expect("the take should last until then")
    }

    fn sing_over(changes: &[(f64, u32)], pause_seconds: f64) -> (Studio, Take) {
        let mut studio = Studio::open(Weather {
            changes: changes.to_vec(),
            pause_seconds,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        (studio, take)
    }

    #[test]
    fn keeps_the_take_in_place_over_a_change_of_the_microphones_rate() {
        for (there, back) in [(44_100, 48_000), (16_000, 48_000), (48_000, 48_000)] {
            let (studio, take) = sing_over(&[(3.5, there), (5.1, back)], 0.0);
            let losses = studio.clock.losses();
            assert!(losses.lost_frames <= 2, "{losses:?}");
            assert_eq!((losses.late_frames, losses.jumps), (0, 0));
            assert_eq!(take.missing(), 0);
            let steep = steepest(&take.samples) / (VOICE_LEVEL * TAU * VOICE_HZ / RATE);
            assert!(steep < 1.1, "{there}: {steep} times the voice");
            let turns = [3.5, 5.1].map(|seconds| taken_at(&studio, &take, seconds));
            expect_span_in_place(&studio, &take, 0..turns[0] - 2, 2e-5);
            expect_span_in_place(&studio, &take, turns[0] + 300..turns[1] - 2, 2e-5);
            expect_span_in_place(&studio, &take, turns[1] + 300..take.samples.len(), 2e-5);
        }
    }

    #[test]
    fn counts_the_pause_of_a_change_of_the_rate_as_lost() {
        for pause_seconds in [0.002, 0.03, 0.2] {
            let (studio, take) = sing_over(&[(3.5, 44_100), (5.1, 48_000)], pause_seconds);
            let losses = studio.clock.losses();
            let paused = 2.0 * pause_seconds * RATE;
            assert!(
                (losses.lost_frames as f64 - paused).abs() <= 2.0,
                "{losses:?}"
            );
            assert_eq!((losses.late_frames, losses.jumps), (0, 0));
            assert!((take.missing() as f64) < paused);
            let steep = steepest(&take.samples) / (VOICE_LEVEL * TAU * VOICE_HZ / RATE);
            assert!(steep < 1.1, "{pause_seconds}: {steep} times the voice");
            let resumed = [3.5, 5.1].map(|seconds| taken_at(&studio, &take, seconds));
            let broke = [3.5, 5.1].map(|seconds| taken_at(&studio, &take, seconds - pause_seconds));
            expect_span_in_place(&studio, &take, 0..broke[0] - 2, 2e-5);
            expect_span_in_place(&studio, &take, resumed[0] + 300..broke[1] - 2, 2e-5);
            expect_span_in_place(&studio, &take, resumed[1] + 300..take.samples.len(), 2e-5);
        }
    }

    #[test]
    fn keeps_the_take_in_place_when_the_output_stands_as_the_rate_changes() {
        for (stalled_at, stall_seconds) in [
            (3.9, 0.05),
            (3.972, 0.015),
            (3.99, 0.05),
            (4.0, 0.05),
            (4.03, 0.05),
        ] {
            let mut studio = Studio::open(Weather {
                changes: vec![(4.0, 44_100)],
                stalled_at,
                stall_seconds,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            let losses = studio.clock.losses();
            assert!(losses.lost_frames <= 2, "{losses:?}");
            assert_eq!((losses.late_frames, losses.jumps), (0, 1), "{stalled_at}");
            assert_eq!(take.missing(), 0);
            assert!(steepest(&take.samples) < 0.02);
            let [before, after] = [3.88, 4.15].map(|seconds| taken_at(&studio, &take, seconds));
            expect_span_in_place(&studio, &take, 0..before, 2e-5);
            expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
        }
    }

    #[test]
    fn finds_the_place_of_a_new_rate_by_noisy_positions() {
        let mut studio = Studio::open(Weather {
            changes: vec![(3.5, 44_100), (5.1, 48_000)],
            drift: 1e-4,
            jitter_seconds: 3e-4,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert_eq!(take.missing(), 0);
        assert_eq!(studio.clock.losses().jumps, 0);
        let [there, back] = [3.5, 5.1].map(|seconds| taken_at(&studio, &take, seconds));
        expect_span_in_place(&studio, &take, 0..there - 30, 6e-4);
        expect_span_in_place(&studio, &take, there + 300..back - 30, 6e-4);
        expect_span_in_place(&studio, &take, back + 300..take.samples.len(), 6e-4);
    }

    #[test]
    fn counts_as_late_what_passed_before_the_clock_knew_of_the_rate() {
        let mut studio = Studio::open(Weather {
            changes: vec![(4.0, 44_100)],
            unread: 4.0..4.2,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        assert!(studio.clock.losses().lost_frames <= 2);
        assert!((take.missing() as f64 / RATE - 0.138).abs() < 0.01);
        expect_late(&studio, &take);
        let first = take.samples.iter().position(Option::is_none).unwrap_or(0);
        expect_span_in_place(&studio, &take, 0..first - 300, 2e-5);
        let after = first + take.missing();
        expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
    }

    #[test]
    fn counts_what_a_run_too_short_for_a_place_gave_as_late() {
        let (studio, take) = sing_over(&[(4.001, 44_100), (4.006, 48_000)], 0.0);
        let losses = studio.clock.losses();
        assert!(
            (losses.late_frames as f64 - 240.0).abs() <= 2.0,
            "{losses:?}"
        );
        assert!(losses.lost_frames <= 2, "{losses:?}");
        let turn = taken_at(&studio, &take, 4.006);
        expect_span_in_place(&studio, &take, turn + 300..take.samples.len(), 2e-5);
    }

    #[test]
    fn finds_its_place_after_a_microphone_that_changed_its_rate_many_times() {
        let changes: Vec<(f64, u32)> = (0..12)
            .map(|change| {
                let rate = if change % 2 == 0 { 44_100 } else { 48_000 };
                (4.0 + 0.021 * f64::from(change), rate)
            })
            .collect();
        for stalled_at in [f64::INFINITY, 4.06] {
            let mut studio = Studio::open(Weather {
                changes: changes.clone(),
                stalled_at,
                stall_seconds: 0.12,
                ..Weather::fair()
            });
            studio.sing();
            let take = studio.take();
            let after = taken_at(&studio, &take, 4.5);
            expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
        }
    }

    fn expect_recorded_chunks(studio: &Studio, played: bool) {
        let mut rest = &studio.posted[..];
        let mut largest = 0;
        let mut largest_take = 0;
        while let Some(length) = words::event_length(rest) {
            let (event, after) = rest.split_at(length);
            match words::recorded(event) {
                Some(words::Recorded::Played { samples, .. }) => {
                    largest = largest.max(samples.len());
                    assert_eq!(
                        length,
                        words::PLAYER_EVENT_CAPACITY_WORDS - CHANNELS * CHUNK_FRAMES
                            + samples.len()
                    );
                }
                Some(words::Recorded::Chunk { samples, .. }) => {
                    largest_take = largest_take.max(samples.len());
                }
                _ => {}
            }
            rest = after;
        }
        assert!(rest.is_empty(), "the engine posts whole events");
        let expected = if played { CHANNELS * CHUNK_FRAMES } else { 0 };
        assert_eq!(largest, expected, "the song is kept only when asked");
        assert_eq!(largest_take, CHUNK_FRAMES, "the full mono chunk is kept");
        assert!(studio.take().flushed);
    }

    #[test]
    fn keeps_the_song_beside_a_take_without_allocating_on_a_large_callback() {
        for (callback_frames, played) in [(1_600, true), (1_922, true), (1_922, false)] {
            let mut studio = Studio::open(Weather::fair());
            studio.callback_frames = callback_frames;
            studio.play_until(studio.begins);
            assert!(studio.clock.is_ready());
            let latency =
                Latency::new(ROUND_TRIP_FRAMES, INPUT_SHARE_FRAMES).expect("the latency is valid");
            studio.send(
                PlayerCommandKind::Play,
                &[1.0, 1.0, ROUND_TRIP_FRAMES, INPUT_SHARE_FRAMES, 0.0],
            );
            studio.play_until(studio.begins + 0.5);
            studio
                .engine
                .control
                .apply(Command::Transport(Transport::StartRecording {
                    take: 1.0,
                    revision: 1.0,
                    latency,
                    frame: 0.0,
                    pass: false,
                    played,
                }))
                .expect("the take starts");
            studio.play_until(studio.begins + 2.5);
            studio.send(PlayerCommandKind::FlushRecording, &[]);
            studio.play_until(studio.begins + 3.5);
            expect_recorded_chunks(&studio, played);
        }
    }

    #[test]
    fn passes_over_a_rate_at_which_the_device_gave_nothing() {
        let mut studio = Studio::open(Weather {
            changes: vec![(4.0, 44_100), (4.1, 48_000)],
            lost: 4.0..4.1,
            ..Weather::fair()
        });
        studio.sing();
        let take = studio.take();
        let losses = studio.clock.losses();
        assert!(
            (losses.lost_frames as f64 - 4_800.0).abs() <= 2.0,
            "{losses:?}"
        );
        assert_eq!((losses.late_frames, losses.jumps), (0, 0));
        let [broke, resumed] = [4.0, 4.1].map(|seconds| taken_at(&studio, &take, seconds));
        expect_span_in_place(&studio, &take, 0..broke - 2, 2e-5);
        expect_span_in_place(&studio, &take, resumed + 300..take.samples.len(), 2e-5);
    }

    #[test]
    fn is_ready_as_soon_beside_an_output_that_tells_its_position_rarely() {
        let mut studio = Studio::open(Weather {
            heard_every: Some(0.05),
            ..Weather::fair()
        });
        studio.play_until(0.45);
        assert!(studio.clock.is_ready());
        studio.sing();
        assert_eq!(studio.clock.losses(), Losses::default());
        expect_in_place(&studio, &studio.take(), 2e-5);
    }

    #[test]
    fn is_ready_with_the_place_of_the_rate_the_microphone_has() {
        let mut studio = Studio::open(Weather {
            changes: vec![(0.2, 44_100)],
            ..Weather::fair()
        });
        studio.play_until(0.45);
        assert!(!studio.clock.is_ready());
        studio.play_until(0.65);
        assert!(studio.clock.is_ready());
        studio.sing();
        expect_in_place(&studio, &studio.take(), 2e-5);
        assert_eq!(studio.clock.losses(), Losses::default());
    }

    #[test]
    fn goes_on_in_place_with_a_microphone_opened_again() {
        let mut studio = Studio::open(Weather::fair());
        studio.start_take();
        studio.play_until(4.0);
        studio.take_capture_back();
        studio.play_until(4.5);
        studio.open_again();
        studio.finish_take();
        let take = studio.take();
        let first = take.samples.iter().position(Option::is_none).unwrap_or(0);
        assert!((take.missing() as f64 / RATE - 0.8).abs() < 0.02);
        expect_span_in_place(&studio, &take, 0..first, 2e-5);
        let after = first + take.missing();
        expect_span_in_place(&studio, &take, after..take.samples.len(), 2e-5);
    }

    fn expect_in_place_after_a_failure(studio: &mut Studio, jumps: u64) {
        studio.restart();
        studio.sing();
        let take = studio.take();
        assert_eq!(take.missing(), 0);
        assert_eq!(studio.clock.losses().jumps, jumps);
        expect_in_place(studio, &take, 2e-5);
    }

    #[test]
    fn lays_a_take_in_place_after_the_engine_failed() {
        for seconds in [0.05, 0.5, 2.0] {
            let mut studio = Studio::open(Weather::fair());
            studio.play_until(1.0);
            studio.fail_until(1.0 + seconds);
            expect_in_place_after_a_failure(&mut studio, 1);
        }
    }

    #[test]
    fn hears_the_microphone_opened_while_the_engine_stood_failed() {
        let mut studio = Studio::open(Weather::fair());
        studio.play_until(1.0);
        studio.fail_until(1.5);
        studio.open_again();
        studio.pass_until(2.0, Callback::fill);
        expect_in_place_after_a_failure(&mut studio, 0);
    }

    #[test]
    fn ends_a_take_whose_microphone_is_gone_with_what_it_holds() {
        let mut studio = Studio::open(Weather::fair());
        studio.start_take();
        studio.play_until(4.0);
        studio.take_capture_back();
        studio.finish_take();
        let take = studio.take();
        assert!(take.flushed);
        assert_eq!(take.missing(), 0);
        assert!((take.samples.len() as f64 / RATE - 2.4).abs() < 0.11);
        expect_in_place(&studio, &take, 2e-5);
    }

    #[test]
    fn starts_a_take_only_while_a_microphone_gives_sound() {
        let start = [
            f64::from(PlayerCommandKind::StartRecording as u8),
            1.0,
            1.0,
            ROUND_TRIP_FRAMES,
            INPUT_SHARE_FRAMES,
            0.0,
            0.0,
        ];
        let mut studio = Studio::open(Weather::fair());
        studio.play_until(0.1);
        assert_eq!(
            studio.engine.control.send_words(&start),
            Err(Refused::MicrophoneNotReady)
        );
        studio.take_capture_back();
        assert_eq!(
            studio.engine.control.send_words(&start),
            Err(Refused::MicrophoneClosed)
        );
        assert_eq!(Arc::strong_count(&studio.device), 2);
        studio.play_until(0.2);
        studio.engine.control.collect();
        assert_eq!(
            Arc::strong_count(&studio.device),
            1,
            "the reader is dropped"
        );
    }
}
