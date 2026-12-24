#[cfg(test)]
mod tests {
    use std::f64::consts::TAU;

    use musetric_dsp::{loudness::LoudnessMeter, loudness_blocks::LoudnessBlocks};

    const RATE: u32 = 44_100;
    const BLOCK_FRAMES: usize = 4_410;
    const CHUNK: usize = 1_000;

    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_precision_loss,
        reason = "a few seconds of frames"
    )]
    fn tone(levels_db: &[f64]) -> Vec<f32> {
        levels_db
            .iter()
            .enumerate()
            .flat_map(|(block, level)| {
                let peak = libm::pow(10.0, level / 20.0);
                (0..BLOCK_FRAMES).flat_map(move |frame| {
                    let index = (block * BLOCK_FRAMES + frame) as f64;
                    let value = peak * libm::sin(TAU * 1_000.0 * index / f64::from(RATE));
                    [value as f32; 2]
                })
            })
            .collect()
    }

    fn measure(samples: &[f32]) -> Vec<f64> {
        let mut blocks = LoudnessBlocks::create(RATE).expect("the rate should be taken");
        for chunk in samples.chunks(CHUNK) {
            blocks.push(chunk);
        }
        blocks.finish().expect("the blocks should be measured")
    }

    fn assert_near(value: f64, expected: f64) {
        assert!(
            (value - expected).abs() <= 0.1,
            "{value} is not near {expected}"
        );
    }

    #[test]
    fn keeps_a_step_of_the_loudness_where_it_is() {
        let measured = measure(&tone(&[[-20.0; 20], [-32.0; 20]].concat()));

        assert_eq!(measured.len(), 40);
        assert_near(measured[10] - measured[30], 12.0);
        assert_near(measured[18], measured[10]);
        assert_near(measured[21], measured[30]);
    }

    #[test]
    fn tells_each_block_as_soon_as_it_is_heard() {
        let samples = tone(&[-20.0; 3]);
        let mut blocks = LoudnessBlocks::create(RATE).expect("the rate should be taken");
        blocks.push(&samples[..BLOCK_FRAMES * 2 - 2]);
        assert_eq!(blocks.measured(), &[] as &[f64]);
        blocks.push(&samples[BLOCK_FRAMES * 2 - 2..BLOCK_FRAMES * 5]);
        let told = blocks.measured().to_vec();
        assert_eq!(told.len(), 2);
        blocks.push(&samples[BLOCK_FRAMES * 5..]);
        assert_eq!(blocks.measured()[..2], told);
        assert_eq!(blocks.measured().len(), 3);
    }

    #[test]
    fn agrees_with_the_loudness_of_the_whole() {
        let samples = tone(&[-23.0; 40]);
        let mut meter = LoudnessMeter::create(RATE).expect("the rate should be taken");
        meter.push(&samples);
        let whole = meter.finish().expect("the tone should be measured");

        for block in measure(&samples).into_iter().skip(1) {
            assert_near(block, whole.integrated_loudness_db);
        }
    }

    #[test]
    fn tells_a_block_with_a_hole_as_loud_as_what_sounds_in_it() {
        let mut samples = tone(&[-20.0; 30]);
        let whole = measure(&samples)[10];
        let block_samples = BLOCK_FRAMES * 2;
        for (hole, cycle) in samples.chunks_mut(block_samples * 5).enumerate() {
            let from = block_samples + hole * block_samples / 6;
            cycle[from..from + block_samples * 5 / 2].fill(0.0);
        }
        let measured = measure(&samples);

        let sounding = measured.iter().filter(|&&block| block > -120.0).count();
        assert_eq!(sounding, 20);
        for &block in measured.iter().filter(|&&block| block > -120.0) {
            assert!((block - whole).abs() <= 1.0, "{measured:?}");
        }
    }

    #[test]
    fn tells_silence_as_the_floor_and_drops_an_unfinished_block() {
        let measured = measure(&vec![0.0; (BLOCK_FRAMES * 5 / 2) * 2]);

        assert_eq!(measured, [-120.0, -120.0]);
    }
}
