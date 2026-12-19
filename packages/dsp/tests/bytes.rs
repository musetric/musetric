#[cfg(test)]
mod tests {
    use std::{fmt::Write, io::Cursor};

    use musetric_dsp::{
        CHANNELS,
        capture::CaptureRing,
        decode::{DecodeRequest, Layout, decode},
        flac::FlacWriter,
        microphone::AndroidBuiltInMicrophone,
        page_mix::{LoopRange, PageShape},
        player::{Beats, Loop, Metronome, PlayRange, Player, PlayerCommandKind, Span, words},
        render::{Piece, QUANTUM, Quantum, Renderer, STEM_COUNT, Target},
    };
    use rustfft::{FftPlannerScalar, num_complex::Complex32};
    use sha2::{Digest, Sha256};
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const FRAMES: u16 = 48_000;
    const SAW_FRAMES: u16 = 480;

    fn signal() -> Vec<f32> {
        let mut state = 1_u32;
        (0..FRAMES)
            .flat_map(|frame| {
                state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                let noise =
                    f32::from(u16::try_from(state >> 16).expect("the noise is 16 bits")) / 65_536.0;
                let saw = f32::from(frame % SAW_FRAMES) / f32::from(SAW_FRAMES) - 0.5;
                [saw * 0.5 + noise * 0.1, saw * 0.4 - noise * 0.1]
            })
            .collect()
    }

    fn flac() -> Vec<u8> {
        let mut writer = FlacWriter::create(Cursor::new(Vec::new()), RATE)
            .expect("the writer should be created");
        for frame in signal().as_chunks::<CHANNELS>().0 {
            writer.push(frame[0], frame[1]);
        }
        writer
            .finish()
            .expect("the stream should be finished")
            .into_inner()
    }

    #[test]
    fn decodes_its_own_flac_within_a_dithered_step() {
        let bytes = flac();
        let mut decoded = Vec::new();
        let request = DecodeRequest {
            source: Box::new(Cursor::new(bytes)),
            extension: Some("flac"),
            sample_rate: None,
            layout: Layout::Stereo,
        };
        let rate = decode(request, &mut |chunk| {
            decoded.extend_from_slice(chunk);
            Ok(())
        })
        .expect("the stream should decode");

        let scale = 32_768.0_f32;
        let signal = signal();
        assert_eq!(rate, RATE);
        assert_eq!(decoded.len(), signal.len());
        for (got, value) in decoded.iter().zip(&signal) {
            let step = got * scale;
            assert_eq!(step, step.round());
            assert!((step - value * scale).abs() <= 1.5);
        }
    }

    const SONG_FRAMES: usize = 96_000;
    const QUANTA: usize = 600;
    const VOLUMES: [f32; STEM_COUNT] = [0.8, 0.5, 1.25];
    const RECORDING_VOLUME: f32 = 0.7;

    fn noise(length: usize, seed: u32) -> Vec<f32> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                f32::from(u16::try_from(state >> 16).expect("the noise is 16 bits")) / 65_536.0
                    - 0.5
            })
            .collect()
    }

    fn digest(samples: &[f32]) -> String {
        let mut hash = Sha256::new();
        for sample in samples {
            hash.update(sample.to_le_bytes());
        }
        hash.finalize()[..8]
            .iter()
            .fold(String::new(), |mut hex, byte| {
                write!(hex, "{byte:02x}").expect("a string takes every byte");
                hex
            })
    }

    fn frame_of(value: usize) -> i64 {
        i64::try_from(value).expect("a frame of the scene fits i64")
    }

    #[expect(
        clippy::cast_precision_loss,
        reason = "a frame of the scene is far below the f64 mantissa"
    )]
    const fn frame_to_f64(frame: i64) -> f64 {
        frame as f64
    }

    struct Scene {
        name: &'static str,
        target: Target,
        range: Option<LoopRange>,
        from: i64,
        takes: bool,
    }

    fn scenes() -> [Scene; 5] {
        let plain = |name, target| Scene {
            name,
            target,
            range: None,
            from: 0,
            takes: false,
        };
        [
            plain(
                "tempo 0.75",
                Target {
                    tempo: 0.75,
                    ..Target::ORIGINAL
                },
            ),
            plain(
                "+3 semitones",
                Target {
                    transpose: 3,
                    ..Target::ORIGINAL
                },
            ),
            plain(
                "the lead an octave up",
                Target {
                    voice_octave: 1,
                    voice_shifted: true,
                    ..Target::ORIGINAL
                },
            ),
            Scene {
                range: Some(LoopRange {
                    from: 20_000,
                    to: 60_000,
                    end: 60_000,
                    cycle: true,
                }),
                from: 40_000,
                ..plain("a loop's turn", Target::ORIGINAL)
            },
            Scene {
                takes: true,
                ..plain("two takes", Target::ORIGINAL)
            },
        ]
    }

    fn take_samples() -> [Vec<f32>; 2] {
        [noise(40_000, 11), noise(20_000, 12)]
    }

    fn pieces(takes: &[Vec<f32>; 2]) -> Vec<Piece> {
        vec![
            Piece {
                song_start: 30_000.0,
                tempo: 0.8,
                transpose: 2,
                octave: -1,
                gain_db: 0.0,
                track: STEM_COUNT,
                frame_count: takes[0].len(),
            },
            Piece {
                song_start: 50_000.0,
                tempo: 1.0,
                transpose: 0,
                octave: 0,
                gain_db: 0.0,
                track: STEM_COUNT + 1,
                frame_count: takes[1].len(),
            },
        ]
    }

    fn load(renderer: &mut Renderer, track: usize, channels: &[Vec<f32>]) {
        let frames = channels[0].len();
        let mixer = renderer.mixer();
        mixer
            .set_track(track, frame_of(frames), &[0])
            .expect("the track should be laid out");
        let input = mixer
            .page_input(PageShape {
                track,
                index: 0,
                frames,
                channels: channels.len(),
            })
            .expect("the page should fit its slot");
        for (part, channel) in input.chunks_exact_mut(frames).zip(channels) {
            part.copy_from_slice(channel);
        }
    }

    fn render(scene: &Scene, rate: u32) -> Vec<f32> {
        let mut renderer = Renderer::new(rate);
        renderer.set_volumes(&VOLUMES);
        renderer.set_tempo(scene.target.tempo);
        renderer.set_voice(scene.target.voice_octave, scene.target.voice_shifted);
        renderer.set_transpose(scene.target.transpose);
        renderer.set_recording_volume(RECORDING_VOLUME);
        for stem in 0..STEM_COUNT {
            let seed = u32::try_from(stem * CHANNELS).expect("a seed fits u32");
            let channels = [noise(SONG_FRAMES, seed + 1), noise(SONG_FRAMES, seed + 2)];
            load(&mut renderer, stem, &channels);
        }
        if scene.takes {
            let takes = take_samples();
            for (track, samples) in (STEM_COUNT..).zip(&takes) {
                load(&mut renderer, track, std::slice::from_ref(samples));
            }
            renderer
                .set_takes(pieces(&takes))
                .expect("the takes lie past the stems");
        }
        renderer.set_range(scene.range);
        renderer.reset();
        let mut frame = scene.from;
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut samples = Vec::with_capacity(QUANTA * output.len());
        for _ in 0..QUANTA {
            let song_frame = scene.range.map_or(frame, |range| range.song_frame(frame));
            let quantum = Quantum {
                frame,
                take_frame: Some(frame_to_f64(song_frame)),
            };
            let processed = renderer.render(quantum, &mut output);
            samples.extend_from_slice(&output);
            frame += frame_of(processed);
        }
        assert!(
            samples.iter().any(|sample| *sample != 0.0),
            "{}",
            scene.name
        );
        samples
    }

    fn assert_digests(rate: u32, table: [(&str, &str); 5]) {
        let rendered: Vec<(&str, String)> = scenes()
            .iter()
            .map(|scene| (scene.name, digest(&render(scene, rate))))
            .collect();
        let expected: Vec<(&str, String)> = table
            .iter()
            .map(|(name, hex)| (*name, (*hex).to_owned()))
            .collect();
        assert_eq!(rendered, expected);
    }

    #[test]
    fn renders_the_same_samples_on_every_target_at_48_khz() {
        assert_digests(
            48_000,
            [
                ("tempo 0.75", "3bbbf642ab41a188"),
                ("+3 semitones", "c023dec3aa7b88a0"),
                ("the lead an octave up", "c7cec9da4515d37b"),
                ("a loop's turn", "b5d8d677e062a251"),
                ("two takes", "2ebeb32b4afec739"),
            ],
        );
    }

    #[test]
    fn renders_the_same_samples_on_every_target_at_44_1_khz() {
        assert_digests(
            44_100,
            [
                ("tempo 0.75", "951ca7ebaa2e51cf"),
                ("+3 semitones", "ea56d5d51a3bab2d"),
                ("the lead an octave up", "dc57e4426b4ef5f8"),
                ("a loop's turn", "b5d8d677e062a251"),
                ("two takes", "42bc0da9284845a1"),
            ],
        );
    }

    fn planned_sizes() -> Vec<usize> {
        [1, 3, 5]
            .into_iter()
            .flat_map(|multiple| {
                (4..=14)
                    .map(move |power| multiple << power)
                    .filter(|size| *size <= 16_384)
            })
            .collect()
    }

    #[test]
    fn transforms_to_the_same_bits_on_every_target_at_every_planned_size() {
        let mut planner = FftPlannerScalar::<f32>::new();
        let mut transformed = Vec::new();
        for size in planned_sizes() {
            let values = noise(size * 2, u32::try_from(size).expect("a size fits u32"));
            let mut buffer: Vec<Complex32> = values
                .as_chunks::<2>()
                .0
                .iter()
                .map(|[re, im]| Complex32::new(*re, *im))
                .collect();
            planner.plan_fft_forward(size).process(&mut buffer);
            transformed.extend(buffer.iter().flat_map(|value| [value.re, value.im]));
            planner.plan_fft_inverse(size).process(&mut buffer);
            transformed.extend(buffer.iter().flat_map(|value| [value.re, value.im]));
        }
        assert_eq!(planned_sizes().len(), 28);
        assert_eq!(digest(&transformed), "1942114f0988596b");
    }

    fn script() -> Vec<(usize, Vec<f64>)> {
        use PlayerCommandKind as Kind;
        let kind = |kind: Kind| f64::from(kind as u8);
        vec![
            (0, vec![kind(Kind::SetLatency), 2_400.0, 0.0]),
            (0, vec![kind(Kind::SetOutputOffset), 0.05]),
            (0, vec![kind(Kind::Mount), 96_000.0]),
            (2, vec![kind(Kind::Play), 1.0, 1.0, 2_400.0, 0.0, 0.0]),
            (90, vec![kind(Kind::Seek), 2.0, 2.0, 50_000.0]),
            (150, vec![kind(Kind::SetTempo), 0.75]),
            (150, vec![kind(Kind::SetTranspose), 3.0]),
            (
                200,
                vec![
                    kind(Kind::SetRange),
                    3.0,
                    1.0,
                    20_000.0,
                    60_000.0,
                    0.0,
                    0.0,
                    0.0,
                ],
            ),
            (300, vec![kind(Kind::SetFrozen), 4.0, 1.0]),
            (320, vec![kind(Kind::SetFrozen), 5.0, 0.0]),
            (400, vec![kind(Kind::Stop), 6.0, 3.0, 40_000.0]),
            (450, vec![kind(Kind::Play), 7.0, 4.0, 2_400.0, 0.0, 0.0]),
            (520, vec![kind(Kind::SetVoice), 1.0, 1.0]),
            (520, vec![kind(Kind::SetVolumes), 0.8, 0.5, 1.25]),
        ]
    }

    fn played_scene() -> (Vec<f32>, Vec<f64>) {
        let mut player = Player::new(RATE);
        for stem in 0..STEM_COUNT {
            let seed = u32::try_from(stem * CHANNELS).expect("a seed fits u32");
            let channels = [noise(SONG_FRAMES, seed + 51), noise(SONG_FRAMES, seed + 52)];
            load(player.renderer(), stem, &channels);
        }
        let beats = (0..19).map(|beat| beat * 5_000 + 77).collect();
        let downbeats = (0..19).map(|beat| u8::from(beat % 4 == 0)).collect();
        player
            .metronome()
            .install_beats(Beats::new(beats, downbeats));
        player.set_metronome(true, 0.6);
        let mut posted = Vec::new();
        let mut samples = Vec::with_capacity(QUANTA * CHANNELS * QUANTUM);
        let mut script = script().into_iter().peekable();
        for quantum in 0..QUANTA {
            let at = frame_to_f64(frame_of(quantum * QUANTUM));
            while let Some((_, command)) = script.next_if(|(due, _)| *due == quantum) {
                let decoded = words::command(&command).expect("the scene sends commands");
                player.apply(at, decoded);
            }
            let roll = player.begin_quantum(at, QUANTUM, None);
            player.drain_events(|event, chunk| words::event(&mut posted, event, chunk));
            match roll {
                Some(rolled) => {
                    player.end_quantum(rolled);
                    samples.extend_from_slice(player.output());
                }
                None => samples.resize(samples.len() + CHANNELS * QUANTUM, 0.0),
            }
            player.drain_events(|event, chunk| words::event(&mut posted, event, chunk));
        }
        (samples, posted)
    }

    fn digest_words(words: &[f64]) -> String {
        let mut hash = Sha256::new();
        for word in words {
            hash.update(word.to_le_bytes());
        }
        hash.finalize()[..8]
            .iter()
            .fold(String::new(), |mut hex, byte| {
                write!(hex, "{byte:02x}").expect("a string takes every byte");
                hex
            })
    }

    #[test]
    fn plays_the_same_samples_and_events_on_every_target() {
        let (samples, posted) = played_scene();
        assert!(samples.iter().any(|sample| *sample != 0.0));
        assert_eq!(
            (digest(&samples), digest_words(&posted)),
            ("ab04ab1b43befa87".to_owned(), "fbbe47d3f24b06d7".to_owned())
        );
    }

    #[test]
    fn clicks_the_same_samples_on_every_target() {
        const STEP: f64 = 141.0;
        let beats: Vec<i32> = (0..40).map(|beat| beat * 5_000 + 77).collect();
        let downbeats = (0..beats.len())
            .map(|beat| u8::from(beat % 4 == 0))
            .collect();
        let range = PlayRange::new(
            Loop {
                from: 20_000.0,
                to: 60_000.0,
            },
            true,
            None,
        )
        .expect("the loop ends past its start");
        let mut metronome = Metronome::new(RATE);
        metronome.install_beats(Beats::new(beats, downbeats));
        metronome.set(true, 0.6);
        metronome.seek(0.0);
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let plain = noise(QUANTA * output.len(), 41);
        let mut samples = Vec::with_capacity(plain.len());
        let mut frame = 0.0;
        for (quantum, values) in (0..QUANTA).zip(plain.chunks_exact(output.len())) {
            output.copy_from_slice(values);
            let next = frame + STEP;
            let looped = (quantum >= QUANTA / 2).then_some(&range);
            let span = Span {
                from: frame,
                to: next,
                range: looped.copied(),
            };
            metronome.process(&span, &mut output);
            samples.extend_from_slice(&output);
            frame = looped.map_or(next, |turn| turn.song_frame(next));
        }
        let clicked = samples
            .iter()
            .zip(&plain)
            .filter(|(sample, value)| sample.to_bits() != value.to_bits())
            .count();
        assert!(clicked > 0, "the metronome clicked nothing");
        assert_eq!(digest(&samples), "e37898ea835a38f4");
    }

    #[test]
    fn reads_the_capture_to_the_same_samples_on_every_target() {
        let mut ring = CaptureRing::new();
        ring.write(0, &noise(48_000, 31));
        let mut read = vec![0.0; 20_000];
        ring.render(&mut read, 100.3, 0.9);
        ring.set_step(1.25);
        let mut stepped = vec![0.0; 20_000];
        ring.render(&mut stepped, 200.7, 1.25);
        read.extend_from_slice(&stepped);
        assert_eq!(digest(&read), "213c827b53e42289");
    }

    const MICROPHONE_LIMIT: f32 = 0.891_1;
    const MICROPHONE_LEVELS: [f32; 4] = [0.002, 0.02, 0.2, 1.0];

    fn from_quiet_to_full() -> Vec<f32> {
        let sound = signal();
        MICROPHONE_LEVELS
            .iter()
            .flat_map(|level| sound.iter().map(move |sample| sample * level))
            .collect()
    }

    #[test]
    fn processes_a_built_in_microphone_to_the_same_samples_on_every_target() {
        let digests = ["SM-S928B", "MT2111", "Pixel 9"].map(|model| {
            let mut microphone = AndroidBuiltInMicrophone::new(model);
            let mut samples = from_quiet_to_full();
            microphone.process(&mut samples);
            assert!(
                samples
                    .iter()
                    .all(|sample| sample.abs() <= MICROPHONE_LIMIT)
            );
            digest(&samples)
        });
        assert_eq!(
            digests,
            ["22e3bcd6ae71a48e", "286120cb7205badf", "f634e394e1282ef4"]
        );
    }
}
