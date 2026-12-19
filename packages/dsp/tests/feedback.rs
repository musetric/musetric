#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;

    use musetric_dsp::feedback::{
        Coupling, CouplingError, Echo, Evidence, Heard, LONG_PROBE_FRAMES, MOST_DELAY_FRAMES,
        PROBE_FRAMES, Probe, Verdict, coupling, probe,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const ROOM_DELAY: usize = 864;
    const HEADPHONES_DELAY: usize = 480;
    const PEAK_DB: f64 = 12.0;
    const PEAK_Q: f64 = 8.0;
    const PEAKS: [f64; 5] = [400.0, 700.0, 1_300.0, 2_500.0, 4_500.0];
    const QUIET_ROOM_DB: f32 = -71.0;
    const LOUD_ROOM_DB: f32 = -57.0;
    const LOUDER_HISS_DB: f32 = -55.0;
    const DEFAULT_LEVEL: f32 = 8.0;
    const PHONE_LEVEL: f32 = 28.0;
    const LEVELS: [f32; 2] = [DEFAULT_LEVEL, PHONE_LEVEL];
    const ROOMS: [(f32, f32); 4] = [
        (QUIET_ROOM_DB, DEFAULT_LEVEL),
        (QUIET_ROOM_DB, PHONE_LEVEL),
        (LOUD_ROOM_DB, DEFAULT_LEVEL),
        (LOUD_ROOM_DB, PHONE_LEVEL),
    ];
    const LOUDEST: f32 = 4.0;
    const SINGER_DB: f32 = -20.0;
    const SPEAKER_DB: f32 = -30.0;
    const BLEED_DB: f32 = -64.0;
    const SINGERS: [f64; 4] = [98.0, 196.0, 330.0, 523.0];
    const HEADPHONES_GAIN: f64 = 0.003_16;
    const TOLERANCE_DB: f32 = 2.0;
    const SAFE_DB: f32 = 1.0;
    const DELAY_SPREAD: usize = 64;
    const NEXT_SEED: u32 = 1_000;
    const USUAL_OVER: [(f32, f32); 2] = [(DEFAULT_LEVEL, 0.5), (PHONE_LEVEL, 0.87)];

    struct Loop {
        gain: f64,
        peak: Option<f64>,
        delay: usize,
    }

    impl Loop {
        const fn room(peak: f64, loudest: f64) -> Self {
            Self {
                gain: loudest / 3.981_071_7,
                peak: Some(peak),
                delay: ROOM_DELAY,
            }
        }

        const fn headphones() -> Self {
            Self {
                gain: HEADPHONES_GAIN,
                peak: None,
                delay: HEADPHONES_DELAY,
            }
        }

        fn loudest(&self) -> f32 {
            let peak = if self.peak.is_some() {
                libm::pow(10.0, PEAK_DB / 20.0)
            } else {
                1.0
            };
            to_f32(self.gain * peak)
        }

        fn hear(&self, played: &[f32]) -> Vec<f32> {
            let mut filter = self.peak.map(Peak::new);
            let mut heard = vec![0.0; played.len() + MOST_DELAY_FRAMES];
            for (slot, sample) in heard[self.delay..].iter_mut().zip(played) {
                let shaped = filter
                    .as_mut()
                    .map_or(f64::from(*sample), |peak| peak.process(f64::from(*sample)));
                *slot = to_f32(shaped * self.gain);
            }
            heard
        }
    }

    struct Peak {
        forward: [f64; 3],
        back: [f64; 2],
        inputs: [f64; 2],
        outputs: [f64; 2],
    }

    impl Peak {
        fn new(frequency: f64) -> Self {
            let amplitude = libm::pow(10.0, PEAK_DB / 40.0);
            let omega = TAU * frequency / f64::from(RATE);
            let alpha = libm::sin(omega) / (2.0 * PEAK_Q);
            let cosine = libm::cos(omega);
            let scale = 1.0 + alpha / amplitude;
            Self {
                forward: [
                    (1.0 + alpha * amplitude) / scale,
                    -2.0 * cosine / scale,
                    (1.0 - alpha * amplitude) / scale,
                ],
                back: [-2.0 * cosine / scale, (1.0 - alpha / amplitude) / scale],
                inputs: [0.0; 2],
                outputs: [0.0; 2],
            }
        }

        fn process(&mut self, input: f64) -> f64 {
            let output = self.forward[0] * input
                + self.forward[1] * self.inputs[0]
                + self.forward[2] * self.inputs[1]
                - self.back[0] * self.outputs[0]
                - self.back[1] * self.outputs[1];
            self.inputs = [input, self.inputs[0]];
            self.outputs = [output, self.outputs[0]];
            output
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the test's signals are built in f64 and heard in f32"
    )]
    const fn to_f32(value: f64) -> f32 {
        value as f32
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test lasts far less than 2^52 samples"
    )]
    const fn to_f64(value: usize) -> f64 {
        value as f64
    }

    fn with_room(heard: &mut [f32], seed: u32, loudness_db: f32) {
        let mut state = seed;
        let mut slow = [0.0_f32; 3];
        let noise: Vec<f32> = hiss(heard.len(), &mut state)
            .into_iter()
            .map(|white| {
                slow[0] = 0.997_65 * slow[0] + white * 0.099_046;
                slow[1] = 0.963 * slow[1] + white * 0.296_516_4;
                slow[2] = 0.57 * slow[2] + white * 1.052_691_3;
                slow.iter().sum::<f32>() + white * 0.184_8
            })
            .collect();
        mix(heard, &noise, loudness_db);
    }

    fn hiss(frames: usize, state: &mut u32) -> Vec<f32> {
        (0..frames)
            .map(|_| {
                *state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                f32::from(u16::try_from(*state >> 16).expect("16 bits")) / 32_768.0 - 1.0
            })
            .collect()
    }

    fn mix(heard: &mut [f32], sound: &[f32], loudness_db: f32) {
        let loudness = libm::powf(10.0, loudness_db / 20.0) / rms_of(sound);
        for (sample, added) in heard.iter_mut().zip(sound) {
            *sample += added * loudness;
        }
    }

    fn rms_of(samples: &[f32]) -> f32 {
        let power: f32 = samples.iter().map(|sample| sample * sample).sum();
        libm::sqrtf(power / to_f32(to_f64(samples.len())))
    }

    fn singer(frames: usize, pitch: f64) -> Vec<f32> {
        let mut phase = 0.0;
        (0..frames)
            .map(|index| {
                let time = to_f64(index) / f64::from(RATE);
                let vibrato = libm::pow(2.0, 0.5 / 12.0 * libm::sin(TAU * 5.5 * time));
                phase += TAU * pitch * vibrato / f64::from(RATE);
                let swell = 1.0 + 0.5 * libm::sin(TAU * 0.7 * time);
                let voice: f64 = (1..=16)
                    .map(|order| libm::sin(phase * f64::from(order)) / f64::from(order))
                    .sum();
                to_f32(voice * swell)
            })
            .collect()
    }

    fn speaker(frames: usize, pitch: f64) -> Vec<f32> {
        let mut breath = vec![0.0; frames];
        with_room(&mut breath, 23, -12.0);
        singer(frames, pitch)
            .into_iter()
            .zip(breath)
            .enumerate()
            .map(|(index, (voice, hiss))| {
                let syllable = to_f64(index) / f64::from(RATE) * 4.5 % 1.0;
                if syllable < 0.6 {
                    voice * to_f32(libm::sin(TAU / 2.0 * syllable / 0.6))
                } else if syllable < 0.9 {
                    hiss
                } else {
                    0.0
                }
            })
            .collect()
    }

    fn song(frames: usize, root: f64) -> Vec<f32> {
        let mut drums = vec![0.0; frames];
        with_room(&mut drums, 29, 0.0);
        let notes = [1.0, 1.5, 2.5, 4.0].map(|ratio| singer(frames, root * ratio));
        drums
            .into_iter()
            .enumerate()
            .map(|(index, drum)| {
                let beat = to_f64(index) / f64::from(RATE) * 2.0 % 1.0;
                let chord: f32 = notes.iter().map(|note| note[index]).sum();
                chord + drum * 6.0 * to_f32(libm::exp(-15.0 * beat))
            })
            .collect()
    }

    fn decibels(value: f32) -> f32 {
        20.0 * libm::log10f(value)
    }

    fn measured(heard: &[f32]) -> Coupling {
        coupling(&probe(RATE, PROBE_FRAMES), heard, RATE).expect("a probe heard in full")
    }

    #[derive(Clone, Copy)]
    struct Sound {
        make: fn(usize, f64) -> Vec<f32>,
        pitch: f64,
        loudness_db: f32,
    }

    struct Around {
        room_db: f32,
        seed: u32,
        sound: Option<Sound>,
    }

    impl Around {
        fn add(&self, heard: &mut [f32]) {
            with_room(heard, self.seed, self.room_db);
            if let Some(sound) = self.sound {
                let added = (sound.make)(heard.len(), sound.pitch);
                mix(heard, &added, sound.loudness_db);
            }
        }
    }

    fn judged(between: &Loop, reach: f32, around: &Around) -> (Verdict, Coupling) {
        judged_after(&mut Evidence::default(), between, reach, around)
    }

    fn echo<'a>(played: &'a [f32], heard: &'a [f32]) -> Echo<'a> {
        Echo {
            played,
            heard,
            sample_rate: RATE,
        }
    }

    fn judged_after(
        before: &mut Evidence,
        between: &Loop,
        reach: f32,
        around: &Around,
    ) -> (Verdict, Coupling) {
        let mut seed = around.seed;
        let told = told_by_each(before, between, reach, |heard| {
            Around { seed, ..*around }.add(heard);
            seed += NEXT_SEED;
        });
        let found = *told.last().expect("a probe");
        (found.verdict(reach), found)
    }

    fn told_by_each(
        before: &mut Evidence,
        between: &Loop,
        reach: f32,
        mut around: impl FnMut(&mut [f32]),
    ) -> Vec<Coupling> {
        let mut told = Vec::new();
        let mut next = Some(Probe::FIRST);
        while let Some(probe) = next {
            let played = probe.sound(RATE);
            let mut heard = between.hear(&played);
            around(&mut heard);
            let found = before
                .hear(&echo(&played, &heard), reach)
                .expect("a probe heard in full");
            told.push(found.gathered);
            next = probe.next(&found, reach);
        }
        told
    }

    fn told_over_hiss(level: f32, loudness_db: f32, seed: u32) -> Vec<Coupling> {
        let mut state = seed;
        told_by_each(
            &mut Evidence::default(),
            &Loop::headphones(),
            level,
            |heard| {
                let noise = hiss(heard.len(), &mut state);
                mix(heard, &noise, loudness_db);
            },
        )
    }

    fn voices() -> impl Iterator<Item = Sound> {
        SINGERS.into_iter().flat_map(|pitch| {
            [
                (singer as fn(usize, f64) -> Vec<f32>, SINGER_DB),
                (speaker, SPEAKER_DB),
            ]
            .map(|(make, loudness_db)| Sound {
                make,
                pitch,
                loudness_db,
            })
        })
    }

    fn songs(loudness_db: f32) -> impl Iterator<Item = Sound> {
        [55.0, 82.0, 131.0].into_iter().map(move |pitch| Sound {
            make: song,
            pitch,
            loudness_db,
        })
    }

    fn howls(peak: f64, level: f32) -> Loop {
        Loop::room(peak, 1.0 / f64::from(level))
    }

    fn octave_db(samples: &[f32], lowest: f64) -> f32 {
        let power: f64 = (0..64)
            .map(|step| {
                let frequency = lowest * libm::pow(2.0, (to_f64(step) + 0.5) / 64.0);
                let (mut re, mut im) = (0.0, 0.0);
                for (index, sample) in samples.iter().enumerate() {
                    let angle = TAU * frequency * to_f64(index) / f64::from(RATE);
                    re += f64::from(*sample) * libm::cos(angle);
                    im -= f64::from(*sample) * libm::sin(angle);
                }
                (re * re + im * im) * frequency
            })
            .sum();
        10.0 * libm::log10f(to_f32(power))
    }

    #[test]
    fn plays_pink_noise_at_minus_30_dbfs_however_long() {
        for frames in [PROBE_FRAMES, LONG_PROBE_FRAMES] {
            let played = probe(RATE, frames);
            let rms = rms_of(&played);
            assert_eq!(played.len(), frames);
            assert!((decibels(rms) + 30.0).abs() < 0.1, "{rms}");
            assert_eq!(played, probe(RATE, frames));
            if frames == PROBE_FRAMES {
                let octaves = [100.0, 800.0, 6_000.0].map(|lowest| octave_db(&played, lowest));
                let even = octaves
                    .iter()
                    .all(|octave| (octave - octaves[1]).abs() < 2.5);
                assert!(even, "{octaves:?}");
            }
            let peak = played
                .iter()
                .fold(0.0_f32, |peak, sample| peak.max(sample.abs()));
            assert!(peak * LOUDEST < 1.0, "{peak}");
        }
    }

    #[test]
    fn measures_the_peak_of_a_room_between_the_speakers_and_the_microphone() {
        for (index, peak) in PEAKS.into_iter().enumerate() {
            for loudest in [0.25, 1.05, 3.0] {
                let room = Loop::room(peak, loudest);
                let mut heard = room.hear(&probe(RATE, PROBE_FRAMES));
                with_room(
                    &mut heard,
                    7 + u32::try_from(index).expect("five peaks"),
                    QUIET_ROOM_DB,
                );
                let found = measured(&heard);
                let truth = room.loudest();
                let error = decibels(found.gain) - decibels(truth);
                assert!(
                    error.abs() < TOLERANCE_DB,
                    "{peak} Hz, {loudest}: {found:?}, {error} dB"
                );
                assert!(
                    decibels(found.bound) > decibels(truth) - SAFE_DB,
                    "{peak} Hz, {loudest}: {found:?}"
                );
                assert!(
                    found.sure <= truth && decibels(found.sure) > decibels(truth) - 6.0,
                    "{peak} Hz, {loudest}: {found:?}"
                );
                assert!(
                    (f64::from(found.frequency) - peak).abs() < peak / 8.0,
                    "{peak} Hz, {loudest}: {found:?}"
                );
                assert!(
                    found.delay_frames.abs_diff(ROOM_DELAY) < DELAY_SPREAD,
                    "{peak} Hz, {loudest}: {found:?}"
                );
            }
        }
    }

    #[test]
    fn lets_the_voice_into_headphones_in_a_quiet_room_and_in_a_loud_one() {
        for seed in 1..=8 {
            for (room_db, level) in ROOMS {
                let around = Around {
                    room_db,
                    seed,
                    sound: None,
                };
                let (verdict, found) = judged(&Loop::headphones(), level, &around);
                assert_eq!(
                    verdict,
                    Verdict::Safe,
                    "{room_db} dBFS, {level}, {seed}: {found:?}"
                );
            }
        }
    }

    #[test]
    fn decides_by_a_margin_with_the_louder_probe_in_a_hissing_room() {
        for (level, usual_over) in USUAL_OVER {
            let mut over: Vec<f32> = (1..=9)
                .map(|seed| {
                    let told = told_over_hiss(level, LOUD_ROOM_DB, seed);
                    assert_eq!(told.len(), 2, "{level}, {seed}: {told:?}");
                    level / told[1].most_reach()
                })
                .collect();
            over.sort_by(f32::total_cmp);
            assert!(over[4] < usual_over, "{level}: {over:?}");
            assert!(over[8] <= 1.0, "{level}: {over:?}");
        }
    }

    fn unsure(over: f32) -> Heard {
        let found = Coupling {
            gain: 0.0,
            sure: 0.0,
            bound: over / 2.0,
            frequency: 1_000.0,
            delay_frames: HEADPHONES_DELAY,
        };
        Heard {
            alone: found,
            gathered: found,
        }
    }

    #[test]
    fn listens_once_more_only_after_a_near_miss_and_only_once() {
        let louder = Probe::FIRST
            .next(&unsure(3.0), 1.0)
            .expect("a louder probe");
        assert_eq!(louder.next(&unsure(1.4), 1.0), None);
        let again = louder.next(&unsure(1.2), 1.0).expect("the same once more");
        assert_eq!(again.sound(RATE), louder.sound(RATE));
        assert_eq!(again.next(&unsure(1.2), 1.0), None);
    }

    #[test]
    fn listens_once_more_where_the_louder_probe_nearly_decides() {
        let told: Vec<Vec<Coupling>> = (1..=16)
            .map(|seed| told_over_hiss(PHONE_LEVEL, LOUDER_HISS_DB, seed))
            .collect();
        let again: Vec<&Vec<Coupling>> = told.iter().filter(|probes| probes.len() == 3).collect();
        assert!(again.len() >= 3, "{told:?}");
        for probes in again {
            let verdicts: Vec<Verdict> = probes
                .iter()
                .map(|found| found.verdict(PHONE_LEVEL))
                .collect();
            assert_eq!(
                verdicts,
                [Verdict::Unsure, Verdict::Unsure, Verdict::Safe],
                "{probes:?}"
            );
        }
    }

    #[test]
    fn lets_the_voice_into_headphones_that_leak_the_song() {
        for leaked in songs(BLEED_DB) {
            for level in LEVELS {
                let around = Around {
                    room_db: QUIET_ROOM_DB,
                    seed: 3,
                    sound: Some(leaked),
                };
                let (verdict, found) = judged(&Loop::headphones(), level, &around);
                assert_eq!(
                    verdict,
                    Verdict::Safe,
                    "{} Hz, {level}: {found:?}",
                    leaked.pitch
                );
            }
        }
    }

    #[test]
    fn finds_a_loop_that_howls_in_a_quiet_room_and_in_a_loud_one() {
        for peak in PEAKS {
            for (room_db, level) in ROOMS {
                let around = Around {
                    room_db,
                    seed: 31,
                    sound: None,
                };
                let (verdict, found) = judged(&howls(peak, level), level, &around);
                assert_eq!(
                    verdict,
                    Verdict::Loop,
                    "{peak} Hz, {level}, {room_db} dBFS: {found:?}"
                );
            }
        }
    }

    #[test]
    fn never_lets_the_voice_into_a_loop_that_howls_under_a_voice_or_a_song() {
        for sound in voices().chain(songs(SPEAKER_DB)) {
            for (peak, level) in [700.0, 2_500.0].into_iter().zip(LEVELS) {
                let around = Around {
                    room_db: QUIET_ROOM_DB,
                    seed: 37,
                    sound: Some(sound),
                };
                let (verdict, found) = judged(&howls(peak, level), level, &around);
                assert_ne!(
                    verdict,
                    Verdict::Safe,
                    "{peak} Hz, {level}, over {} Hz: {found:?}",
                    sound.pitch
                );
            }
        }
    }

    #[test]
    fn cannot_tell_under_a_voice_in_headphones_and_never_calls_it_a_loop() {
        for voice in voices() {
            let around = Around {
                room_db: QUIET_ROOM_DB,
                seed: 5,
                sound: Some(voice),
            };
            let (verdict, found) = judged(&Loop::headphones(), PHONE_LEVEL, &around);
            assert_eq!(verdict, Verdict::Unsure, "{} Hz: {found:?}", voice.pitch);
        }
    }

    fn whistle(frames: usize, pitch: f64) -> Vec<f32> {
        (0..frames)
            .map(|index| to_f32(libm::sin(TAU * pitch * to_f64(index) / f64::from(RATE))))
            .collect()
    }

    #[test]
    fn counts_the_frequencies_that_were_free_under_the_probes_before() {
        let played = probe(RATE, PROBE_FRAMES);
        let echoes = [1_000.0, 3_000.0].map(|pitch| {
            let mut heard = Loop::headphones().hear(&played);
            let around = Around {
                room_db: QUIET_ROOM_DB,
                seed: 11,
                sound: Some(Sound {
                    make: whistle,
                    pitch,
                    loudness_db: SPEAKER_DB,
                }),
            };
            around.add(&mut heard);
            heard
        });
        let found = echoes.each_ref().map(|heard| measured(heard));
        let reach = 3.0 * found[0].most_reach().min(found[1].most_reach());
        for alone in found {
            assert_eq!(alone.verdict(reach), Verdict::Unsure, "{alone:?}");
        }
        let mut evidence = Evidence::default();
        let verdicts = echoes.map(|heard| {
            let told = evidence.hear(&echo(&played, &heard), reach);
            told.expect("a probe").gathered.verdict(reach)
        });
        assert_eq!(verdicts, [Verdict::Unsure, Verdict::Safe]);
    }

    #[test]
    fn hears_a_loop_that_the_probes_before_did_not() {
        let mut evidence = Evidence::default();
        let around = Around {
            room_db: QUIET_ROOM_DB,
            seed: 13,
            sound: None,
        };
        let headphones = Loop::headphones();
        let before = judged_after(&mut evidence, &headphones, PHONE_LEVEL, &around);
        assert_eq!(before.0, Verdict::Safe, "{:?}", before.1);
        let howl = howls(1_300.0, PHONE_LEVEL);
        let after = judged_after(&mut evidence, &howl, PHONE_LEVEL, &around);
        assert_eq!(after.0, Verdict::Loop, "{:?}", after.1);
    }

    #[test]
    fn never_lets_the_voice_into_a_loop_that_howls_however_many_probes_add_up() {
        for voice in voices().take(4) {
            let mut evidence = Evidence::default();
            for seed in 41..49 {
                let around = Around {
                    room_db: LOUD_ROOM_DB,
                    seed,
                    sound: Some(Sound {
                        pitch: voice.pitch * libm::pow(1.06, f64::from(seed - 41)),
                        ..voice
                    }),
                };
                let howl = howls(700.0, DEFAULT_LEVEL);
                let (verdict, found) = judged_after(&mut evidence, &howl, DEFAULT_LEVEL, &around);
                assert_ne!(
                    verdict,
                    Verdict::Safe,
                    "{seed}, {} Hz: {found:?}",
                    voice.pitch
                );
            }
        }
    }

    #[test]
    fn refuses_a_probe_heard_for_less_than_it_played() {
        let played = probe(RATE, PROBE_FRAMES);
        assert_eq!(
            coupling(&played, &played[..PROBE_FRAMES - 1], RATE),
            Err(CouplingError::Short {
                played: PROBE_FRAMES,
                heard: PROBE_FRAMES - 1
            })
        );
        assert_eq!(
            coupling(&played[..100], &played, RATE),
            Err(CouplingError::Short {
                played: 100,
                heard: PROBE_FRAMES
            })
        );
        assert_eq!(coupling(&played, &played, 0), Err(CouplingError::Rate(0)));
    }
}
