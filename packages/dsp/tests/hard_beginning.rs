#[cfg(test)]
mod tests {
    use std::f32::consts::TAU;

    use musetric_dsp::{
        render::{Block, Pace, QUANTUM, Start, TimePitch},
        stretch::Queued,
    };
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const PERIOD: u16 = 48;
    const FRAMES_PER_MS: f64 = 48.0;
    const QUANTA: usize = 500;
    const CASES: [(f64, i32); 5] = [(0.9, 0), (0.75, 0), (0.5, 0), (0.2, 0), (0.75, 3)];
    const HEARD_AFTER_MS: [u16; 6] = [40, 57, 90, 611, 620, 629];
    const FARTHEST_MS: f64 = 1.0;

    fn tone(frame: i64) -> f32 {
        let Ok(sounding) = u16::try_from(frame.rem_euclid(i64::from(PERIOD))) else {
            return 0.0;
        };
        if frame < 0 {
            return 0.0;
        }
        libm::sinf(TAU * f32::from(sounding) / f32::from(PERIOD)) / 2.0
    }

    fn fill(first: i64, block: &mut Block<'_>) {
        let start = first + block.offset;
        for (frame, sample) in (start..).zip(&mut block.samples[..block.count]) {
            *sample = tone(frame);
        }
    }

    fn play((tempo, semitones): (f64, i32), from: i64) -> Vec<f32> {
        let mut pitch = TimePitch::new(1, 48_000);
        pitch.set_pace(Pace::steady(tempo));
        pitch.set_semitones(semitones);
        pitch.reserve(QUANTUM);
        pitch.reset(Start::AtOnce);
        let mut frame = from;
        let mut heard = vec![0.0; QUANTA * QUANTUM];
        for quantum in heard.as_chunks_mut::<QUANTUM>().0 {
            let first = frame;
            let passed = pitch.process(quantum, frame, &mut |mut block| fill(first, &mut block));
            pitch.work(Queued::default());
            frame += i64::try_from(passed).unwrap();
        }
        heard
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a place within a second is far inside the range"
    )]
    fn before_the_tone(heard_after_ms: u16, tempo: f64) -> i64 {
        -(f64::from(heard_after_ms) * FRAMES_PER_MS * tempo).round() as i64
    }

    fn late_ms(case: (f64, i32), heard_after_ms: u16) -> f64 {
        let heard = play(case, before_the_tone(heard_after_ms, case.0));
        let begins = heard.iter().position(|sample| sample.abs() > 0.05);
        let frames = u32::try_from(begins.unwrap()).unwrap();
        f64::from(frames) / FRAMES_PER_MS - f64::from(heard_after_ms)
    }

    #[test]
    fn a_tone_that_begins_hard_is_heard_at_its_place_at_a_slow_tempo() {
        let lost: Vec<_> = CASES
            .into_iter()
            .flat_map(|case| HEARD_AFTER_MS.map(|after| (case, after, late_ms(case, after))))
            .filter(|(_, _, late)| late.abs() > FARTHEST_MS)
            .collect();
        assert_eq!(lost, Vec::new());
    }
}
