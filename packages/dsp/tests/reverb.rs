#[cfg(test)]
mod tests {
    use std::{f32::consts::TAU, iter::zip};

    use musetric_dsp::reverb::Reverb;
    #[cfg(target_arch = "wasm32")]
    use wasm_bindgen_test::wasm_bindgen_test as test;

    const RATE: usize = 48_000;
    const CALL: usize = 192;
    const WINDOW: usize = 480;

    #[expect(
        clippy::cast_precision_loss,
        reason = "a test lasts far less than 2^24 samples"
    )]
    const fn to_f32(value: usize) -> f32 {
        value as f32
    }

    fn noise(length: usize, seed: u32, amplitude: f32) -> Vec<f32> {
        let mut state = seed;
        (0..length)
            .map(|_| {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                let unit = f32::from(u16::try_from(state >> 16).expect("16 bits")) / 32_768.0;
                (unit - 1.0) * amplitude
            })
            .collect()
    }

    fn sine(frequency: f32, length: usize, amplitude: f32) -> Vec<f32> {
        (0..length)
            .map(|index| amplitude * libm::sinf(TAU * frequency * to_f32(index) / to_f32(RATE)))
            .collect()
    }

    fn play(reverb: &mut Reverb, dry: &[f32], level: impl Fn(usize) -> f32) -> Vec<f32> {
        let mut output = dry.to_vec();
        for (call, samples) in output.chunks_mut(CALL).enumerate() {
            reverb.process(samples, level(call));
        }
        output
    }

    fn at_level(level: f32) -> Reverb {
        let mut reverb = Reverb::new();
        reverb.process(&mut [], level);
        reverb
    }

    fn wet(dry: &[f32], output: &[f32]) -> Vec<f32> {
        zip(dry, output)
            .map(|(before, after)| after - before)
            .collect()
    }

    fn energy(samples: &[f32]) -> f64 {
        samples
            .iter()
            .map(|sample| f64::from(*sample) * f64::from(*sample))
            .sum()
    }

    fn decibels(ratio: f64) -> f64 {
        10.0 * libm::log10(ratio)
    }

    fn bits(samples: &[f32]) -> Vec<u32> {
        samples.iter().map(|sample| sample.to_bits()).collect()
    }

    fn steepest(samples: &[f32]) -> f32 {
        samples
            .windows(2)
            .map(|pair| (pair[1] - pair[0]).abs())
            .fold(0.0, f32::max)
    }

    fn seconds_until(levels: &[f64], below: f64) -> f64 {
        let index = levels
            .iter()
            .position(|level| *level <= below)
            .expect("the tail falls that far");
        f64::from(to_f32(index)) / f64::from(to_f32(RATE))
    }

    #[test]
    fn leaves_the_voice_dry_at_level_zero() {
        let mut dry = noise(2 * RATE, 7, 0.3);
        dry[RATE..RATE + CALL].fill(-0.0);
        let mut reverb = Reverb::new();
        assert_eq!(bits(&play(&mut reverb, &dry, |_| 0.0)), bits(&dry));

        let mut faded = at_level(0.8);
        let output = play(&mut faded, &dry, |call| if call < 100 { 0.8 } else { 0.0 });
        assert_ne!(bits(&output[..100 * CALL]), bits(&dry[..100 * CALL]));
        assert_eq!(bits(&output[101 * CALL..]), bits(&dry[101 * CALL..]));
    }

    #[test]
    fn rings_for_about_four_tenths_of_a_second() {
        let mut dry = vec![0.0; 2 * RATE];
        dry[0] = 1.0;
        let tail = wet(&dry, &play(&mut at_level(1.0), &dry, |_| 1.0));
        let mut summed = 0.0;
        let mut remaining: Vec<f64> = tail
            .iter()
            .rev()
            .map(|sample| {
                summed += f64::from(*sample) * f64::from(*sample);
                summed
            })
            .collect();
        remaining.reverse();
        let total = remaining[0];
        let levels: Vec<f64> = remaining
            .iter()
            .map(|rest| decibels(rest / total))
            .collect();
        let ring = 3.0 * (seconds_until(&levels, -25.0) - seconds_until(&levels, -5.0));
        assert!((0.35..0.45).contains(&ring), "it rings {ring} s");
    }

    #[test]
    fn damps_the_highs_faster_than_the_lows() {
        let fall = |frequency: f32| {
            let mut dry = sine(frequency, RATE / 2, 0.5);
            dry.resize(3 * RATE / 2, 0.0);
            let tail = wet(&dry, &play(&mut at_level(1.0), &dry, |_| 1.0));
            let levels: Vec<f64> = tail
                .windows(WINDOW)
                .step_by(48)
                .map(|window| decibels(energy(window) / f64::from(to_f32(WINDOW)) + 1e-30))
                .collect();
            let end = (RATE / 2 - WINDOW) / 48;
            let quieter = levels[end] - 20.0;
            let steps = levels[end..]
                .iter()
                .position(|level| *level <= quieter)
                .expect("the tail falls 20 dB");
            f64::from(to_f32(steps * 48)) / f64::from(to_f32(RATE))
        };
        let low = fall(500.0);
        let high = fall(6_000.0);
        assert!(
            high < 0.8 * low,
            "500 Hz falls in {low} s, 6 kHz in {high} s"
        );
    }

    #[test]
    fn adds_a_light_room_six_decibels_under_the_voice() {
        let dry = noise(10 * RATE, 3, 0.3);
        let tail = wet(&dry, &play(&mut at_level(1.0), &dry, |_| 1.0));
        let under = decibels(energy(&tail[RATE..]) / energy(&dry[RATE..]));
        assert!((-7.0..-5.0).contains(&under), "the room is {under} dB");
    }

    #[test]
    fn stays_bounded_after_loud_and_broken_samples() {
        let mut dry = noise(10 * RATE, 11, 1.0);
        for (sample, tone) in zip(&mut dry[2 * RATE..], sine(2_000.0, 8 * RATE, 1.0)) {
            *sample = 0.5 * *sample + tone;
        }
        let broken = [RATE, RATE + 1, 3 * RATE];
        dry[broken[0]] = f32::NAN;
        dry[broken[1]] = f32::INFINITY;
        dry[broken[2]] = f32::NEG_INFINITY;
        let output = play(&mut at_level(1.0), &dry, |_| 1.0);
        for (index, sample) in output.iter().enumerate() {
            if !broken.contains(&index) {
                assert!(
                    sample.is_finite() && sample.abs() < 4.0,
                    "{sample} at {index}"
                );
            }
        }
    }

    #[test]
    fn glides_between_levels_without_a_step() {
        let dry = sine(220.0, 4 * RATE, 0.5);
        let steady = play(&mut at_level(1.0), &dry, |_| 1.0);
        let changing = play(&mut Reverb::new(), &dry, |call| {
            if (call / 10) % 2 == 0 { 0.0 } else { 1.0 }
        });
        assert!(steepest(&changing) < steepest(&steady) + 0.005);
    }

    #[test]
    fn holds_its_level_between_zero_and_one() {
        let dry = noise(RATE, 5, 0.3);
        let loudest = play(&mut at_level(1.0), &dry, |_| 1.0);
        assert_eq!(
            bits(&play(&mut at_level(2.0), &dry, |_| 2.0)),
            bits(&loudest)
        );
        assert_eq!(
            bits(&play(&mut at_level(f32::NAN), &dry, |_| f32::NAN)),
            bits(&dry)
        );
        assert_eq!(bits(&play(&mut at_level(-1.0), &dry, |_| -1.0)), bits(&dry));
    }
}
