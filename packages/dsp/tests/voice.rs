#[cfg(test)]
mod tests {
    use std::{f32::consts::TAU, iter::zip, ops::Range};

    use musetric_dsp::{
        page_mix::PageShape,
        render::{CHANNELS, QUANTUM, Quantum, Renderer},
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: u32 = 48_000;
    const PERIOD: u16 = 100;
    const SONG_FRAMES: usize = 72_000;
    const QUANTA: usize = 360;
    const CHANGE: usize = 170;
    const PLACES: [usize; 4] = [0, 3, 6, 9];
    const PASSAGE: usize = 100;
    const ALONE: usize = 70;
    const WINDOW: usize = 500;

    fn wave(period: u16) -> impl Iterator<Item = (f32, f32)> {
        (0..period)
            .map(move |frame| libm::sincosf(TAU * f32::from(frame) / f32::from(period)))
            .cycle()
    }

    fn open(tempo: f64, octave: i32) -> Renderer {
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
        for (sample, (sine, _)) in zip(lead, wave(PERIOD)) {
            *sample = sine / 4.0;
        }
        renderer.set_tempo(tempo);
        renderer.set_voice(octave, octave != 0);
        renderer
    }

    fn play(tempo: f64, (before, after): (i32, i32), change: usize) -> Vec<f32> {
        let mut renderer = open(tempo, before);
        let mut output = vec![0.0; CHANNELS * QUANTUM];
        let mut heard = Vec::with_capacity(QUANTA * QUANTUM);
        let mut frame = 0;
        for quantum in 0..QUANTA {
            if quantum == change {
                renderer.set_voice(after, after != 0);
                renderer.refill();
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

    fn shares(heard: &[f32], octave: i32, alone: Range<usize>) -> Vec<f32> {
        let period = if octave == 0 { PERIOD } else { PERIOD / 2 };
        let measure = |window: &[f32]| {
            let parts = zip(window, wave(period));
            let (sine, cosine) = parts.fold((0.0, 0.0), |(sine, cosine), (sample, wave)| {
                (sine + sample * wave.0, cosine + sample * wave.1)
            });
            libm::hypotf(sine, cosine)
        };
        let windows = heard.windows(WINDOW).step_by(QUANTUM);
        let levels: Vec<f32> = windows.map(measure).collect();
        let full = zip(&levels[alone], 1_u8..).fold(0.0, |mean, (level, count)| {
            mean + (level - mean) / f32::from(count)
        });
        levels.iter().map(|level| level / full).collect()
    }

    fn passes(tempo: f64, voices: (i32, i32)) {
        for change in PLACES.map(|place| CHANGE + place) {
            let heard = play(tempo, voices, change);
            let passed = change + PASSAGE;
            let before = shares(&heard, voices.0, change - ALONE..change);
            let after = shares(&heard, voices.1, passed..passed + ALONE);
            let sums = zip(&before, &after).map(|(old, new)| old + new);
            let wrong = sums
                .take(passed)
                .skip(change)
                .find(|sum| !(0.8..1.25).contains(sum));
            assert_eq!(wrong, None, "{tempo}, {voices:?}, changed at {change}");
        }
    }

    #[test]
    fn hands_the_lead_over_without_a_hole_and_without_both_voices_at_once() {
        for tempo in [0.75, 1.0] {
            passes(tempo, (0, 1));
            passes(tempo, (1, 0));
        }
    }
}
