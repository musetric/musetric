#[cfg(test)]
mod tests {
    use std::{
        f64::consts::{PI, TAU},
        sync::{
            OnceLock,
            atomic::{AtomicUsize, Ordering::Relaxed},
        },
    };

    use musetric_dsp::{
        CHANNELS,
        cancel::{SpeakerPath, Take, Workers, take_out_song},
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SECONDS: usize = 10;
    const LENGTH: usize = SECONDS * 48_000;
    const NOTES: [f64; 8] = [220.0, 247.0, 262.0, 294.0, 330.0, 294.0, 262.0, 247.0];
    const ROUND: [f64; 8] = [330.0, 294.0, 262.0, 247.0, 220.0, 247.0, 262.0, 294.0];
    const OWN_TUNE: [f64; 8] = [196.0, 392.0, 294.0, 440.0, 247.0, 349.0, 523.0, 330.0];
    const NOTE_FRAMES: usize = 24_000;
    const PATHS: [[(usize, f64); 4]; CHANNELS] = [
        [(2, 0.5), (37, 0.21), (410, -0.09), (2_300, 0.03)],
        [(5, 0.35), (61, -0.16), (930, 0.07), (3_100, -0.02)],
    ];
    const OTHER_PATHS: [[(usize, f64); 4]; CHANNELS] = [
        [(2, 0.42), (19, -0.3), (260, 0.12), (1_700, -0.05)],
        [(14, -0.28), (90, 0.2), (520, -0.11), (2_600, 0.04)],
    ];
    const DRIFT: f64 = 0.6;
    const DRIFT_SECONDS: f64 = 14.0;
    const WOBBLE_DB: f64 = 0.3;
    const SINC_HALF: i64 = 48;
    const SINGER_LATE: usize = 1_900;

    struct Sound {
        lead: &'static [f64],
        memory: f64,
        fresh: f64,
        backing: f64,
    }

    const DARK: Sound = Sound {
        lead: &[1.0, 0.6, 0.4, 0.25, 0.15],
        memory: 0.92,
        fresh: 0.08,
        backing: 0.6,
    };
    const BRIGHT: Sound = Sound {
        lead: &[1.0, 0.7, 0.5, 0.4, 0.3, 0.25, 0.2, 0.15, 0.1, 0.08],
        memory: 0.5,
        fresh: 0.5,
        backing: 0.2,
    };

    struct Noise(u64);

    impl Noise {
        #[expect(clippy::cast_precision_loss, reason = "the draw keeps the top 53 bits")]
        fn next(&mut self) -> f64 {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (self.0 >> 11) as f64 / (1_u64 << 53) as f64 * 2.0 - 1.0
        }
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "the take is far shorter than 2^52 frames"
    )]
    fn seconds(frame: usize) -> f64 {
        frame as f64 / f64::from(RATE)
    }

    fn note(tune: &[f64], frame: usize) -> f64 {
        tune[(frame / NOTE_FRAMES) % tune.len()]
    }

    fn harmonics(phase: f64, colour: &[f64]) -> f64 {
        (1_u32..)
            .zip(colour)
            .map(|(order, weight)| weight * libm::sin(phase * f64::from(order)))
            .sum()
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the song is stored as f32 like the player's output"
    )]
    fn song_of(sound: &Sound) -> Vec<[f32; CHANNELS]> {
        let mut noise = Noise(7);
        let mut coloured = [0.0; CHANNELS];
        let mut phase = 0.0;
        (0..LENGTH)
            .map(|frame| {
                phase += TAU * note(&NOTES, frame) / f64::from(RATE);
                let moved = if frame < LENGTH / 2 { 1.0 } else { 0.3 };
                let lead = moved * 0.25 * harmonics(phase, sound.lead);
                let mut pair = [0.0_f32; CHANNELS];
                for (channel, value) in pair.iter_mut().enumerate() {
                    coloured[channel] =
                        sound.memory * coloured[channel] + sound.fresh * noise.next();
                    let beat = libm::sin(TAU * seconds(frame) * 2.0).max(0.0).powi(6);
                    let backing = sound.backing * coloured[channel] + 0.1 * beat * noise.next();
                    *value = (lead + backing) as f32;
                }
                pair
            })
            .collect()
    }

    fn sinc(offset: f64) -> f64 {
        if offset.abs() < 1e-12 {
            return 1.0;
        }
        libm::sin(PI * offset) / (PI * offset)
    }

    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        reason = "frame positions are far below the f64 mantissa, and the read position is floored before it indexes"
    )]
    fn read(signal: &[f64], place: f64) -> f64 {
        let base = place.floor() as i64;
        let part = place - place.floor();
        (1 - SINC_HALF..=SINC_HALF)
            .filter_map(|tap| {
                let index = usize::try_from(base + tap).ok()?;
                let value = signal.get(index)?;
                let offset = tap as f64 - part;
                let window = 0.42
                    + 0.5 * libm::cos(PI * offset / SINC_HALF as f64)
                    + 0.08 * libm::cos(TAU * offset / SINC_HALF as f64);
                Some(value * sinc(offset) * window)
            })
            .sum()
    }

    fn heard_through(song: &[[f32; CHANNELS]], paths: &[[(usize, f64); 4]; CHANNELS]) -> Vec<f64> {
        let mut through = vec![0.0; LENGTH];
        let taps = paths
            .iter()
            .enumerate()
            .flat_map(|(channel, path)| path.iter().map(move |tap| (channel, tap)));
        for (channel, (delay, gain)) in taps {
            for (value, sample) in through.iter_mut().skip(*delay).zip(song) {
                *value += gain * f64::from(sample[channel]);
            }
        }
        (0..LENGTH)
            .map(|frame| {
                let time = seconds(frame);
                let late = DRIFT * libm::sin(TAU * time / DRIFT_SECONDS);
                let wobble = WOBBLE_DB * libm::sin(TAU * time * 0.7);
                let gain = libm::pow(10.0, wobble / 20.0) * 0.05;
                gain * read(
                    &through,
                    f64::from(u32::try_from(frame).unwrap_or(0)) - late,
                )
            })
            .collect()
    }

    struct Played {
        song: Vec<[f32; CHANNELS]>,
        echo: Vec<f64>,
    }

    fn played(sound: &Sound) -> Played {
        let song = song_of(sound);
        let echo = heard_through(&song, &PATHS);
        Played { song, echo }
    }

    fn dark() -> &'static Played {
        static PLAYED: OnceLock<Played> = OnceLock::new();
        PLAYED.get_or_init(|| played(&DARK))
    }

    fn bright() -> &'static Played {
        static PLAYED: OnceLock<Played> = OnceLock::new();
        PLAYED.get_or_init(|| played(&BRIGHT))
    }

    fn voice() -> Vec<f64> {
        sung_voice(true, &NOTES)
    }

    fn sung_voice(swells: bool, tune: &[f64]) -> Vec<f64> {
        let mut phase = 0.0;
        (0..LENGTH)
            .map(|frame| {
                let time = seconds(frame);
                let cents = 6.0
                    + 9.0 * libm::sin(TAU * 0.37 * time + 0.4)
                    + 5.0 * libm::sin(TAU * 1.13 * time)
                    + 15.0 * libm::sin(TAU * 5.5 * time);
                let sung = note(tune, frame.saturating_sub(SINGER_LATE));
                phase += TAU * sung * libm::pow(2.0, cents / 1200.0) / f64::from(RATE);
                let swell = if swells {
                    libm::sin(PI * seconds(frame) / 1.6).max(0.0)
                } else {
                    1.0
                };
                0.03 * swell * harmonics(phase + 1.3, &[1.0, 0.8, 0.5, 0.45, 0.3, 0.2])
            })
            .collect()
    }

    fn louder(voice: &[f64], over: &[f64], decibels: f64) -> Vec<f64> {
        let scale = libm::sqrt(
            libm::pow(10.0, decibels / 10.0) * power(over.iter().copied())
                / power(voice.iter().copied()),
        );
        voice.iter().map(|sample| sample * scale).collect()
    }

    fn power(samples: impl Iterator<Item = f64>) -> f64 {
        samples.map(|sample| sample * sample).sum()
    }

    fn decibels(ratio: f64) -> f64 {
        10.0 * libm::log10(ratio)
    }

    fn room() -> Vec<f64> {
        let mut noise = Noise(11);
        (0..LENGTH).map(|_| 0.0003 * noise.next()).collect()
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the take is stored as f32 like the recorder's samples"
    )]
    fn take(parts: &[&[f64]]) -> Vec<f32> {
        (0..LENGTH)
            .map(|frame| parts.iter().map(|part| part[frame]).sum::<f64>() as f32)
            .collect()
    }

    fn inner() -> std::ops::Range<usize> {
        24_000..LENGTH - 24_000
    }

    fn without_song(sung: &[f32], played: &[[f32; CHANNELS]], workers: &dyn Workers) -> Vec<f32> {
        let take = Take {
            sung,
            played,
            sample_rate: RATE,
            hint: None,
        };
        take_out_song(&take, workers).take
    }

    fn path_of(sung: &[f32], played: &[[f32; CHANNELS]]) -> SpeakerPath {
        let take = Take {
            sung,
            played,
            sample_rate: RATE,
            hint: None,
        };
        take_out_song(&take, &4)
            .path
            .expect("the song is found in the take")
    }

    fn hinted(sung: &[f32], played: &[[f32; CHANNELS]], hint: &SpeakerPath) -> Vec<f32> {
        let take = Take {
            sung,
            played,
            sample_rate: RATE,
            hint: Some(hint),
        };
        take_out_song(&take, &4).take
    }

    fn found_before() -> &'static SpeakerPath {
        static PATH: OnceLock<SpeakerPath> = OnceLock::new();
        PATH.get_or_init(|| {
            let Played { song, echo } = bright();
            path_of(&take(&[echo, &room()]), song)
        })
    }

    #[test]
    fn takes_out_the_song_sung_along_through_a_drifting_path_and_keeps_the_voice() {
        let Played { song, echo } = dark();
        let voice = voice();
        let room = room();
        let voice_power = power(inner().map(|frame| voice[frame]));
        let echo_power = power(inner().map(|frame| echo[frame]));
        assert!(
            decibels(voice_power / echo_power) > 5.0,
            "the voice sings over the song"
        );

        let cleaned = without_song(&take(&[echo, &voice, &room]), song, &4);

        let left = inner().map(|frame| f64::from(cleaned[frame]) - voice[frame] - room[frame]);
        let song_left = decibels(power(left) / echo_power);
        let kept = inner()
            .map(|frame| f64::from(cleaned[frame]) * voice[frame])
            .sum::<f64>()
            / voice_power;
        assert!(song_left < -25.0, "the song left is {song_left:.1} dB");
        assert!(
            decibels(kept * kept).abs() < 1.0,
            "the voice is kept at {:.2} dB",
            decibels(kept * kept)
        );
    }

    fn kept_later(song: &[[f32; CHANNELS]], frames: isize) -> Vec<[f32; CHANNELS]> {
        (0..LENGTH)
            .map(|frame| {
                frame
                    .checked_add_signed(-frames)
                    .and_then(|at| song.get(at))
                    .copied()
                    .unwrap_or([0.0; CHANNELS])
            })
            .collect()
    }

    #[test]
    fn finds_the_song_kept_later_or_earlier_than_the_microphone_heard_it() {
        let Played { song, echo } = dark();
        let microphone = take(&[echo, &voice(), &room()]);
        let echo_power = power(inner().map(|frame| echo[frame]));

        for frames in [14_000, -1_920] {
            let kept = kept_later(song, frames);
            let in_place = without_song(&microphone, &kept_later(&kept, -frames), &4);

            let cleaned = without_song(&microphone, &kept, &4);

            assert_eq!(cleaned, in_place, "the song kept {frames} frames later");
            let left = inner().map(|frame| {
                f64::from(cleaned[frame]) - f64::from(microphone[frame]) + echo[frame]
            });
            let song_left = decibels(power(left) / echo_power);
            assert!(
                song_left < -25.0,
                "the song kept {frames} frames later is left at {song_left:.1} dB"
            );
        }
    }

    fn song_left_under(voice_over_song: f64, lost: std::ops::Range<usize>) -> f64 {
        let Played { song, echo } = bright();
        let room = room();
        let copy = louder(&sung_voice(false, &OWN_TUNE), echo, voice_over_song);
        let mut microphone = take(&[echo, &copy, &room]);
        microphone[lost.clone()].fill(0.0);
        let heard = || inner().filter(|frame| !lost.contains(frame));

        let cleaned = without_song(&microphone, song, &4);

        let left = heard().map(|frame| f64::from(cleaned[frame]) - copy[frame] - room[frame]);
        decibels(power(left) / power(heard().map(|frame| echo[frame])))
    }

    #[test]
    fn takes_out_a_quiet_song_under_a_loud_voice_that_never_pauses() {
        for (voice_over_song, most_left) in [(0.0, -25.0), (12.0, -25.0), (20.0, -20.0)] {
            let left = song_left_under(voice_over_song, 0..0);

            assert!(
                left < most_left,
                "under a voice {voice_over_song} dB over the song {left:.1} dB of it is left"
            );
        }
    }

    #[test]
    fn learns_nothing_of_the_song_from_samples_the_microphone_lost() {
        let left = song_left_under(12.0, LENGTH / 3..LENGTH / 2);

        assert!(
            left < -25.0,
            "with a sixth of the take lost {left:.1} dB of the song is left"
        );
    }

    #[test]
    fn a_path_found_before_takes_the_song_out_under_a_voice_that_never_pauses() {
        let Played { song, echo } = bright();
        let room = room();
        let copy = louder(&sung_voice(false, &ROUND), echo, 0.0);
        let microphone = take(&[echo, &copy, &room]);
        let echo_power = power(inner().map(|frame| echo[frame]));
        let song_left = |cleaned: &[f32]| {
            let left = inner().map(|frame| f64::from(cleaned[frame]) - copy[frame] - room[frame]);
            decibels(power(left) / echo_power)
        };

        let alone = without_song(&microphone, song, &4);
        let cleaned = hinted(&microphone, song, found_before());

        let (without, with) = (song_left(&alone), song_left(&cleaned));
        assert!(
            with < without - 5.0,
            "the song left is {with:.1} dB with the path found before, {without:.1} dB without it"
        );
        let kept = inner()
            .map(|frame| f64::from(cleaned[frame]) * copy[frame])
            .sum::<f64>()
            / power(inner().map(|frame| copy[frame]));
        assert!(
            decibels(kept * kept).abs() < 1.0,
            "the voice is kept at {:.2} dB",
            decibels(kept * kept)
        );
    }

    #[test]
    fn drops_a_path_from_another_speaker_or_out_of_its_place() {
        let Played { song, echo } = bright();
        let room = room();
        let microphone = take(&[echo, &voice(), &room]);
        let alone = without_song(&microphone, song, &4);
        let other = path_of(&take(&[&heard_through(song, &OTHER_PATHS), &room]), song);
        let mut bytes = found_before().to_bytes();
        let late = f32::from_le_bytes(bytes[..4].try_into().expect("the place leads the path"));
        bytes[..4].copy_from_slice(&(late + 10.0).to_le_bytes());
        let moved = SpeakerPath::from_bytes(&bytes).expect("the path is whole");

        for (hint, which) in [(&other, "another speaker"), (&moved, "10 samples off")] {
            let cleaned = hinted(&microphone, song, hint);

            assert_eq!(cleaned, alone, "a path from {which}");
        }
    }

    #[test]
    fn cleans_runs_shorter_than_the_crossfade_between_blocks() {
        let Played { song, echo } = dark();
        let microphone = take(&[echo, &voice()]);

        for length in [0, 1, 2_000, 20_000] {
            let cleaned = without_song(&microphone[..length], &song[..length], &2);

            assert_eq!(cleaned.len(), length);
            assert!(cleaned.iter().all(|sample| sample.is_finite()));
        }
    }

    fn pumped(echo: &[f64]) -> Vec<f64> {
        echo.iter()
            .enumerate()
            .map(|(frame, sample)| {
                let since_beat = seconds(frame % NOTE_FRAMES);
                let dip = libm::exp(-since_beat / 0.2) - libm::exp(-since_beat / 0.02);
                sample * (1.0 - 0.7 * dip)
            })
            .collect()
    }

    #[test]
    fn follows_a_speaker_that_turns_itself_down_on_every_beat() {
        let Played { song, echo: steady } = bright();
        let echo = pumped(steady);
        let room = room();
        let copy = louder(&sung_voice(true, &ROUND), &echo, -5.0);
        let echo_power = power(inner().map(|frame| echo[frame]));

        let cleaned = without_song(&take(&[&echo, &copy, &room]), song, &4);

        let left = inner().map(|frame| f64::from(cleaned[frame]) - copy[frame] - room[frame]);
        let song_left = decibels(power(left) / echo_power);
        let kept = inner()
            .map(|frame| f64::from(cleaned[frame]) * copy[frame])
            .sum::<f64>()
            / power(inner().map(|frame| copy[frame]));
        assert!(song_left < -17.0, "the song left is {song_left:.1} dB");
        assert!(
            decibels(kept * kept).abs() < 0.5,
            "the voice is kept at {:.2} dB",
            decibels(kept * kept)
        );
    }

    #[test]
    fn takes_out_the_song_played_straight_into_the_microphone() {
        let Played { song, echo } = dark();

        let cleaned = without_song(&take(&[echo]), song, &1);

        let left = power(inner().map(|frame| f64::from(cleaned[frame])));
        let song_left = decibels(left / power(inner().map(|frame| echo[frame])));
        assert!(song_left < -40.0, "the song left is {song_left:.1} dB");
    }

    #[derive(Default)]
    struct Changing {
        asked: AtomicUsize,
        begun: AtomicUsize,
    }

    impl Workers for Changing {
        fn count(&self) -> usize {
            if self.asked.fetch_add(1, Relaxed).is_multiple_of(2) {
                1 + CHANNELS
            } else {
                1
            }
        }

        fn begin(&self) {
            self.begun.fetch_add(1, Relaxed);
        }
    }

    #[test]
    fn takes_out_the_same_song_however_many_threads_each_pass_is_given() {
        let length = LENGTH / 5;
        let Played { song: played, echo } = dark();
        let sung = take(&[echo]);
        let alone = without_song(&sung[..length], &played[..length], &1);
        let changing = Changing::default();

        let shared = without_song(&sung[..length], &played[..length], &changing);

        assert_eq!(shared, alone);
        let asked = changing.asked.load(Relaxed);
        assert!(asked > 2, "{asked} steps asked for threads");
        let shared_steps = if cfg!(target_arch = "wasm32") {
            0
        } else {
            asked.div_ceil(2)
        };
        assert_eq!(
            changing.begun.load(Relaxed),
            asked + shared_steps * CHANNELS,
            "every thread of a step begins as its workers say"
        );
    }

    #[test]
    fn leaves_the_take_as_it_was_sung_where_the_speaker_played_nothing() {
        let voice = voice();
        let room = room();
        let sung = take(&[&voice, &room]);
        let silence = vec![[0.0_f32; CHANNELS]; LENGTH];

        let cleaned = without_song(&sung, &silence, &2);

        assert_eq!(cleaned, sung);
    }
}
