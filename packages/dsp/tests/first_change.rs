#[cfg(test)]
mod tests {
    use std::{f32::consts::TAU, iter::zip};

    use musetric_dsp::{
        page_mix::{LoopRange, PageShape},
        render::{CHANNELS, Piece, QUANTUM, Quantum, Renderer, STEM_COUNT, Target},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const SONG_FRAMES: usize = 96_000;
    const QUANTA: usize = 330;
    const CHANGE: usize = 160;
    const PLACES: [usize; 4] = [0, 3, 6, 9];
    const TEN_MS: usize = 480;
    const TWO_MS: usize = 96;
    const BEFORE: usize = 9_600;
    const AFTER: usize = 12_000;
    const PERIOD: u8 = 200;
    const LOUDNESS: f32 = 0.25;

    const ORIGINAL: Target = Target::ORIGINAL;

    const fn at(tempo: f64, transpose: i32) -> Target {
        Target {
            tempo,
            transpose,
            ..ORIGINAL
        }
    }

    const fn octave_up(target: Target) -> Target {
        Target {
            voice_octave: 1,
            voice_shifted: true,
            ..target
        }
    }

    #[derive(Clone, Copy, Debug)]
    enum Source {
        Stem(usize),
        Take { tempo: f64 },
    }

    #[derive(Clone, Copy, Debug)]
    struct Scene {
        source: Source,
        from: Target,
        changes: &'static [(usize, Target)],
    }

    const fn song(changes: &'static [(usize, Target)]) -> Scene {
        Scene {
            source: Source::Stem(1),
            from: ORIGINAL,
            changes,
        }
    }

    const fn sung(tempo: f64, changes: &'static [(usize, Target)]) -> Scene {
        Scene {
            source: Source::Take { tempo },
            from: at(tempo, 0),
            changes,
        }
    }

    const fn lead(from: Target, changes: &'static [(usize, Target)]) -> Scene {
        Scene {
            source: Source::Stem(0),
            from,
            changes,
        }
    }

    const KEY_UP: Scene = song(&[(0, at(1.0, 2))]);
    const KEY_DOWN: Scene = song(&[(0, at(1.0, -3))]);
    const SLOWER: Scene = song(&[(0, at(0.75, 0))]);
    const FASTER: Scene = song(&[(0, at(1.2, 0))]);
    const BOTH: Scene = song(&[(0, at(0.75, 3))]);
    const SONG: [Scene; 5] = [KEY_UP, KEY_DOWN, SLOWER, FASTER, BOTH];
    const TAKE: [Scene; 5] = [
        sung(1.0, &[(0, at(1.0, 2))]),
        sung(1.0, &[(0, at(0.75, 0))]),
        sung(0.75, &[(0, at(0.75, 2))]),
        sung(0.75, &[(0, at(1.0, 0))]),
        sung(0.75, &[(0, at(1.2, 0))]),
    ];
    const LEAD: [Scene; 5] = [
        lead(ORIGINAL, &[(0, octave_up(at(1.0, 2)))]),
        lead(
            ORIGINAL,
            &[(0, octave_up(ORIGINAL)), (5, octave_up(at(1.0, 2)))],
        ),
        lead(
            ORIGINAL,
            &[(0, octave_up(ORIGINAL)), (20, octave_up(at(0.75, 0)))],
        ),
        lead(octave_up(ORIGINAL), &[(0, at(1.0, 2))]),
        lead(octave_up(ORIGINAL), &[(0, ORIGINAL), (5, at(1.0, 2))]),
    ];
    const OWN_AGAIN: Scene = song(&[(0, ORIGINAL), (7, ORIGINAL)]);

    fn noise() -> Vec<f32> {
        let mut state = 7_u32;
        (0..SONG_FRAMES)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                f32::from(u16::try_from(state >> 16).unwrap()) / 65_536.0 - 0.5
            })
            .collect()
    }

    fn tone() -> Vec<f32> {
        let period: Vec<f32> = (0..PERIOD)
            .map(|frame| LOUDNESS * libm::sinf(TAU * f32::from(frame) / f32::from(PERIOD)))
            .collect();
        period.iter().copied().cycle().take(SONG_FRAMES).collect()
    }

    fn click(frame: usize) -> Vec<f32> {
        let mut song = vec![0.0; SONG_FRAMES];
        song[frame] = 1.0;
        song
    }

    fn lay(renderer: &mut Renderer, track: usize, samples: &[f32]) {
        let mixer = renderer.mixer();
        mixer.set_track(track, 96_000, &[0]).unwrap();
        let shape = PageShape {
            track,
            index: 0,
            frames: SONG_FRAMES,
            channels: 1,
        };
        mixer.page_input(shape).unwrap().copy_from_slice(samples);
    }

    fn open(source: Source, samples: &[f32]) -> Renderer {
        let mut renderer = Renderer::new(RATE);
        for stem in 0..STEM_COUNT {
            lay(&mut renderer, stem, &vec![0.0; SONG_FRAMES]);
        }
        match source {
            Source::Stem(stem) => lay(&mut renderer, stem, samples),
            Source::Take { tempo } => {
                lay(&mut renderer, STEM_COUNT, samples);
                let piece = Piece {
                    song_start: 0.0,
                    tempo,
                    transpose: 0,
                    octave: 0,
                    gain_db: 0.0,
                    correction_db: 0.0,
                    take: 0,
                    moved: 0.0,
                    track: STEM_COUNT,
                    frame_count: SONG_FRAMES,
                };
                renderer.set_takes(vec![piece]).unwrap();
            }
        }
        renderer
    }

    fn turn(renderer: &mut Renderer, to: Target) {
        renderer.set_tempo(to.tempo);
        renderer.set_transpose(to.transpose);
        renderer.set_voice(to.voice_octave, to.voice_shifted);
    }

    fn play_on(renderer: &mut Renderer, scene: Scene, (change, from): (usize, i32)) -> Vec<f32> {
        turn(renderer, scene.from);
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut heard = Vec::with_capacity(QUANTA * QUANTUM);
        let mut frame = from;
        for quantum in 0..QUANTA {
            let due = |(after, _): &&(usize, Target)| change + after == quantum;
            for (_, to) in scene.changes.iter().filter(due) {
                turn(renderer, *to);
            }
            let request = Quantum {
                frame: i64::from(frame),
                take_frame: Some(f64::from(frame)),
            };
            let passed = renderer.render(request, &mut output);
            renderer.work(Queued::default());
            frame += i32::try_from(passed).unwrap();
            heard.extend_from_slice(&output[..QUANTUM]);
        }
        heard
    }

    fn play(scene: Scene, change: usize, samples: &[f32]) -> Vec<f32> {
        play_on(&mut open(scene.source, samples), scene, (change, 0))
    }

    fn level(samples: &[f32]) -> f32 {
        let power = zip(samples, 1_u16..).fold(0.0, |mean, (sample, count)| {
            mean + (sample * sample - mean) / f32::from(count)
        });
        10.0 * libm::log10f(power + 1e-12)
    }

    struct Dip {
        ten_ms: f32,
        two_ms: f32,
        rise: f32,
    }

    fn dip(scene: Scene, change: usize, samples: &[f32]) -> Dip {
        let heard = play(scene, change, samples);
        let pressed = change * QUANTUM;
        let usual = level(&heard[pressed - BEFORE..pressed]);
        let changed = &heard[pressed..pressed + AFTER];
        let levels = |step: usize| {
            changed
                .chunks_exact(step)
                .map(move |part| level(part) - usual)
        };
        Dip {
            ten_ms: levels(TEN_MS).fold(0.0, f32::min),
            two_ms: levels(TWO_MS).fold(0.0, f32::min),
            rise: levels(TEN_MS).fold(0.0, f32::max),
        }
    }

    fn uneven(scenes: &[Scene], lowest: f32) -> Vec<String> {
        let samples = noise();
        let mut found = Vec::new();
        for (scene, place) in scenes
            .iter()
            .flat_map(|scene| PLACES.map(|place| (*scene, place)))
        {
            let Dip {
                ten_ms,
                two_ms,
                rise,
            } = dip(scene, CHANGE + place, &samples);
            if ten_ms < lowest || two_ms < lowest * 2.0 || rise > 3.0 {
                found.push(format!(
                    "{scene:?} at {place}: {ten_ms:.1} and {two_ms:.1} to {rise:.1} dB"
                ));
            }
        }
        found
    }

    #[test]
    fn keeps_the_level_of_the_song_at_its_first_change() {
        assert_eq!(uneven(&SONG, -3.5), Vec::<String>::new());
    }

    #[test]
    fn keeps_the_level_of_a_take_at_its_first_change() {
        assert_eq!(uneven(&TAKE, -3.5), Vec::<String>::new());
    }

    #[test]
    fn keeps_the_level_of_the_lead_when_its_octave_and_the_key_change_together() {
        assert_eq!(uneven(&LEAD, -6.0), Vec::<String>::new());
    }

    fn sharpest_bend(heard: &[f32]) -> f32 {
        let bends = heard
            .windows(3)
            .map(|part| (part[0] - 2.0 * part[1] + part[2]).abs());
        bends.fold(0.0, f32::max)
    }

    #[test]
    fn bends_the_wave_at_the_first_change_no_sharper_than_a_tone_does() {
        let samples = tone();
        let usual = sharpest_bend(&samples[..1_000]);
        for scene in SONG {
            for change in PLACES.map(|place| CHANGE + place) {
                let heard = play(scene, change, &samples);
                let pressed = change * QUANTUM;
                let sharpest = sharpest_bend(&heard[pressed - TEN_MS..pressed + AFTER]);
                assert!(
                    sharpest < 4.0 * usual,
                    "{scene:?} at {change}: {:.1} times",
                    sharpest / usual
                );
            }
        }
    }

    #[test]
    fn plays_the_song_to_the_bit_until_the_first_change_and_goes_on_at_its_place() {
        let pressed = CHANGE * QUANTUM;
        let samples = noise();
        assert_eq!(
            play(KEY_UP, CHANGE, &samples)[..pressed],
            samples[..pressed]
        );
        for since_ms in [5, 20, 45, 70, 90, 130, 200] {
            let place = pressed + since_ms * 48;
            let heard = play(KEY_UP, CHANGE, &click(place));
            let loudest = (0..heard.len())
                .max_by(|left, right| heard[*left].abs().total_cmp(&heard[*right].abs()))
                .unwrap();
            assert!(loudest.abs_diff(place) <= 48, "{since_ms} ms: {loudest}");
        }
    }

    #[test]
    fn goes_on_from_the_copy_past_the_turn_of_a_loop() {
        let samples = tone();
        let usual = sharpest_bend(&samples[..1_000]);
        let range = LoopRange {
            from: 20_000,
            to: 40_000,
            end: 40_000,
            cycle: true,
        };
        for after in 0..6 {
            let mut renderer = open(KEY_UP.source, &samples);
            renderer.set_range(Some(range));
            let change = 20 + after;
            let heard = play_on(&mut renderer, KEY_UP, (change, 37_120));
            let sharpest = sharpest_bend(&heard[..AFTER]);
            assert!(
                sharpest < 4.0 * usual,
                "{after}: {:.1} times",
                sharpest / usual
            );
        }
    }

    #[test]
    fn leaves_the_song_untouched_when_its_own_tempo_is_set_again() {
        let samples = noise();
        let heard = play(OWN_AGAIN, CHANGE, &samples);
        assert_eq!(heard[..], samples[..heard.len()]);
    }
}
