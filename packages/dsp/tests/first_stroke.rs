#[cfg(test)]
mod tests {
    use std::{
        f32::consts::TAU,
        iter::{successors, zip},
    };

    use musetric_dsp::{
        page_mix::PageShape,
        render::{CHANNELS, Piece, QUANTUM, Quantum, Renderer, STEM_COUNT, Target},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const SONG_FRAMES: usize = 96_000;
    const MIDDLE: u16 = 40_000;
    const STROKE: u16 = 480;
    const QUANTA: usize = 120;
    const FIVE_MS: usize = 240;
    const LEAD: usize = 0;
    const BACKING: usize = 1;
    const TAKE: usize = STEM_COUNT;
    const PLACES: [u16; 2] = [0, MIDDLE];
    const PRESSES: [Press; 3] = [Press::Rested, Press::AtOnce, Press::Playing];

    const fn at(tempo: f64, transpose: i32) -> Target {
        Target {
            tempo,
            transpose,
            ..Target::ORIGINAL
        }
    }

    const TARGETS: [Target; 7] = [
        at(0.5, 0),
        at(0.75, 0),
        at(0.9, 0),
        at(1.1, 0),
        at(1.0, 2),
        at(1.0, -2),
        at(0.75, 3),
    ];

    #[derive(Clone, Copy, Debug)]
    enum Press {
        Rested,
        AtOnce,
        Playing,
    }

    fn stroke(place: u16) -> Vec<f32> {
        let mut samples = vec![0.0; SONG_FRAMES];
        for (frame, sample) in (0..STROKE).zip(&mut samples[usize::from(place)..]) {
            let window = libm::sinf(TAU / 2.0 * f32::from(frame) / f32::from(STROKE)).powi(2);
            *sample = window * libm::sinf(TAU * f32::from(frame) / 48.0) / 2.0;
        }
        samples
    }

    fn noise() -> Vec<f32> {
        let next = |state: &u32| Some(state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223));
        successors(Some(7), next)
            .take(SONG_FRAMES)
            .map(|state| f32::from(u16::try_from(state >> 16).unwrap()) / 65_536.0 - 0.5)
            .collect()
    }

    fn open(rate: u32, sounding: usize, samples: &[f32]) -> Renderer {
        let mut renderer = Renderer::new(rate);
        let silence = vec![0.0; SONG_FRAMES];
        for track in 0..=TAKE {
            let shape = PageShape {
                track,
                index: 0,
                frames: SONG_FRAMES,
                channels: 1,
            };
            let mixer = renderer.mixer();
            mixer.set_track(track, 96_000, &[0]).unwrap();
            let page = mixer.page_input(shape).unwrap();
            page.copy_from_slice(if track == sounding { samples } else { &silence });
        }
        let take = Piece {
            song_start: 0.0,
            tempo: 1.0,
            transpose: 0,
            octave: 0,
            gain_db: 0.0,
            correction_db: 0.0,
            take: 0,
            moved: 0.0,
            track: TAKE,
            frame_count: SONG_FRAMES,
        };
        renderer.set_takes(vec![take]).unwrap();
        renderer
    }

    fn play_on(renderer: &mut Renderer, frame: &mut i32, quanta: usize) -> Vec<f32> {
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut heard = Vec::with_capacity(quanta * QUANTUM);
        for _ in 0..quanta {
            let quantum = Quantum {
                frame: i64::from(*frame),
                take_frame: Some(f64::from(*frame)),
            };
            *frame += i32::try_from(renderer.render(quantum, &mut output)).unwrap();
            renderer.work(Queued::default());
            heard.extend_from_slice(&output[..QUANTUM]);
        }
        heard
    }

    fn play(renderer: &mut Renderer, target: Target, (press, from): (Press, u16)) -> Vec<f32> {
        renderer.set_tempo(target.tempo);
        renderer.set_transpose(target.transpose);
        if matches!(press, Press::Playing) {
            play_on(renderer, &mut 10_000, QUANTA);
        }
        renderer.reset();
        if matches!(press, Press::Rested) {
            for _ in 0..QUANTA {
                renderer.rest(i64::from(from));
            }
        }
        play_on(renderer, &mut i32::from(from), QUANTA)
    }

    fn peak(heard: &[f32]) -> f32 {
        heard
            .iter()
            .fold(0.0, |most, sample| most.max(sample.abs()))
    }

    fn middle(heard: &[f32]) -> f32 {
        let (mut energy, mut moment) = (0.0, 0.0);
        for (sample, frame) in zip(heard, 0_u16..) {
            energy += sample * sample;
            moment += sample * sample * f32::from(frame);
        }
        moment / energy
    }

    fn decibels(ratio: f32) -> f32 {
        20.0 * libm::log10f(ratio + 1e-9)
    }

    fn level(samples: &[f32]) -> f32 {
        let power = zip(samples, 1_u16..).fold(0.0, |mean, (sample, count)| {
            mean + (sample * sample - mean) / f32::from(count)
        });
        decibels(power.sqrt())
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a tempo is set to a few digits"
    )]
    fn stretched(frames: u16, target: Target) -> f32 {
        f32::from(frames) / target.tempo as f32
    }

    fn cases() -> impl Iterator<Item = (Target, Press)> {
        TARGETS
            .into_iter()
            .flat_map(|target| PRESSES.map(|press| (target, press)))
    }

    fn lost_strokes(sounding: usize) -> Vec<String> {
        let mut lost = Vec::new();
        for place in PLACES {
            let samples = stroke(place);
            let mut renderer = open(48_000, sounding, &samples);
            let heard = cases().map(|(target, press)| {
                let heard = play(&mut renderer, target, (press, place));
                let change = decibels(peak(&heard) / peak(&samples));
                let late = (middle(&heard) - stretched(STROKE / 2, target)) / 48.0;
                (change, late, format!("{press:?} at {place}, {target:?}"))
            });
            lost.extend(
                heard
                    .filter(|(change, late, _)| change.abs() > 1.0 || late.abs() > 1.0)
                    .map(|(change, late, case)| format!("{case}: {change:.1} dB, {late:.1} ms")),
            );
        }
        lost
    }

    #[test]
    fn keeps_the_first_stroke_of_the_song() {
        assert_eq!(lost_strokes(BACKING), Vec::<String>::new());
    }

    #[test]
    fn keeps_the_first_stroke_of_a_take() {
        assert_eq!(lost_strokes(TAKE), Vec::<String>::new());
    }

    fn uneven(heard: &[f32], allowed: f32) -> Vec<f32> {
        let usual = level(&heard[8_000..]);
        heard[..8_000]
            .as_chunks::<FIVE_MS>()
            .0
            .iter()
            .map(|part| level(part) - usual)
            .filter(|change| change.abs() > allowed)
            .collect()
    }

    #[test]
    fn sounds_at_its_level_from_the_first_frame() {
        let samples = noise();
        for rate in [44_100, 48_000] {
            let mut renderer = open(rate, BACKING, &samples);
            for (target, press) in cases() {
                let heard = play(&mut renderer, target, (press, MIDDLE));
                let found = uneven(&heard, 2.5);
                assert_eq!(found, Vec::<f32>::new(), "{rate}: {press:?}, {target:?}");
            }
        }
    }

    #[test]
    fn keeps_the_level_when_the_lead_goes_to_an_octave_right_after_play() {
        let samples = noise();
        for quanta in [1, 5, 9, 14, 20] {
            let mut renderer = open(48_000, LEAD, &samples);
            renderer.set_tempo(0.9);
            renderer.reset();
            let mut frame = i32::from(MIDDLE);
            let mut heard = play_on(&mut renderer, &mut frame, quanta);
            renderer.set_voice(1, true);
            heard.extend(play_on(&mut renderer, &mut frame, QUANTA));
            assert_eq!(uneven(&heard, 4.0), Vec::<f32>::new(), "after {quanta}");
        }
    }
}
