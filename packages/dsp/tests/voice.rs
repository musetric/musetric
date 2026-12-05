#[cfg(test)]
mod tests {
    use std::{
        f32::consts::{PI, TAU},
        iter::zip,
        ops::Range,
    };

    use musetric_dsp::{
        page_mix::PageShape,
        render::{CHANNELS, QUANTUM, Quantum, Renderer},
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const TONE: f32 = 480.0;
    const SONG_FRAMES: usize = 72_000;
    const QUANTA: usize = 380;
    const CHANGE: usize = 170;
    const PLACES: [usize; 4] = [0, 3, 6, 9];
    const PASSAGE: usize = 100;
    const ALONE: usize = 70;
    const WINDOW: u16 = 960;

    #[derive(Clone, Copy)]
    struct Scene {
        tempo: f64,
        key: i32,
        first: i32,
        changes: &'static [(usize, i32)],
    }

    fn pitch(key: i32, octave: i32) -> f32 {
        #[expect(clippy::cast_precision_loss, reason = "a key is a few semitones")]
        let semitones = (key + 12 * octave) as f32;
        TONE * libm::exp2f(semitones / 12.0)
    }

    fn open(scene: Scene) -> Renderer {
        let mut renderer = Renderer::new(RATE);
        let mixer = renderer.mixer();
        mixer.set_track(0, 72_000, &[0]).unwrap();
        let shape = PageShape {
            track: 0,
            index: 0,
            frames: SONG_FRAMES,
            channels: 1,
        };
        let lead = mixer.page_input(shape).unwrap();
        let period: Vec<f32> = (0..100_u8)
            .map(|frame| libm::sinf(TAU * f32::from(frame) / 100.0) / 4.0)
            .collect();
        for (sample, value) in zip(lead, period.iter().cycle()) {
            *sample = *value;
        }
        renderer.set_tempo(scene.tempo);
        renderer.set_transpose(scene.key);
        renderer.set_voice(scene.first, scene.first != 0);
        renderer
    }

    fn play(scene: Scene, change: usize) -> Vec<f32> {
        let mut renderer = open(scene);
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut heard = Vec::with_capacity(QUANTA * QUANTUM);
        let mut frame = 0;
        for quantum in 0..QUANTA {
            for (_, octave) in scene
                .changes
                .iter()
                .filter(|(after, _)| change + after == quantum)
            {
                renderer.set_voice(*octave, *octave != 0);
            }
            let request = Quantum {
                frame,
                take_frame: None,
            };
            frame += i64::try_from(renderer.render(request, &mut output)).unwrap();
            heard.extend_from_slice(&output[..QUANTUM]);
        }
        heard
    }

    fn shares(heard: &[f32], frequency: f32, alone: Range<usize>) -> Vec<f32> {
        let measure = |window: &[f32]| {
            let (mut sine, mut cosine) = (0.0, 0.0);
            for (sample, frame) in zip(window, 0_u16..) {
                let weight = libm::sinf(PI * f32::from(frame) / f32::from(WINDOW)).powi(2);
                let (wave_sine, wave_cosine) =
                    libm::sincosf(TAU * frequency * f32::from(frame) / 48_000.0);
                sine += sample * weight * wave_sine;
                cosine += sample * weight * wave_cosine;
            }
            libm::hypotf(sine, cosine)
        };
        let windows = heard.windows(usize::from(WINDOW)).step_by(QUANTUM);
        let levels: Vec<f32> = windows.map(measure).collect();
        let full = zip(&levels[alone], 1_u8..).fold(0.0, |mean, (level, count)| {
            mean + (level - mean) / f32::from(count)
        });
        levels.iter().map(|level| level / full).collect()
    }

    fn sums(scene: Scene, change: usize) -> Vec<f32> {
        let heard = play(scene, change);
        let (last, octave) = scene.changes[scene.changes.len() - 1];
        let passed = change + last + PASSAGE;
        let before = shares(
            &heard,
            pitch(scene.key, scene.first),
            change - ALONE..change,
        );
        let after = shares(&heard, pitch(scene.key, octave), passed..passed + ALONE);
        zip(&before, &after)
            .map(|(old, new)| old + new)
            .take(passed)
            .skip(change)
            .collect()
    }

    fn wrong_at(scene: Scene, change: usize) -> Option<String> {
        let all = sums(scene, change);
        let least = all.iter().copied().fold(f32::INFINITY, f32::min);
        let most = all.iter().copied().fold(0.0, f32::max);
        let Scene {
            tempo,
            key,
            first,
            changes,
        } = scene;
        (least < 0.8 || most > 1.25).then(|| {
            format!("{tempo} {key:+} {first:+} {changes:?} at {change}: {least:.2}..{most:.2}")
        })
    }

    fn wrong(scenes: &[Scene]) -> Vec<String> {
        let places = || PLACES.map(|place| CHANGE + place);
        let found = scenes
            .iter()
            .flat_map(|scene| places().map(|change| wrong_at(*scene, change)));
        found.flatten().collect()
    }

    #[test]
    fn hands_the_lead_over_without_a_hole_and_without_both_voices_at_once() {
        let scenes: Vec<Scene> = [0.75, 1.0]
            .into_iter()
            .flat_map(|tempo| [0, 3, 6, -6, -12].map(|key| (tempo, key)))
            .flat_map(|(tempo, key)| {
                [(0, &[(0, 1)]), (1, &[(0, 0)])].map(|(first, changes)| Scene {
                    tempo,
                    key,
                    first,
                    changes,
                })
            })
            .collect();
        assert_eq!(wrong(&scenes), Vec::<String>::new());
    }

    #[test]
    fn finishes_a_passage_before_the_next_change_of_the_voice() {
        let scene = Scene {
            tempo: 0.75,
            key: 0,
            first: 0,
            changes: &[(0, 1), (5, 0), (10, 1)],
        };
        assert_eq!(wrong(&[scene]), Vec::<String>::new());
    }
}
